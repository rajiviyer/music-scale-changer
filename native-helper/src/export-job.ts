import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { buildPitchFilter, pitchFactor } from './pitch.js';
import { runCommand, runCommandOutput, type ToolPaths } from './tools.js';

export type JobStatus = 'queued' | 'downloading' | 'pitching' | 'done' | 'error';

export interface ExportJob {
  id: string;
  status: JobStatus;
  message: string;
  progress: number;
  filename: string;
  outputPath?: string;
  error?: string;
  createdAt: number;
}

export type ExportFormat = 'mp3' | 'mp4';

export interface StartExportRequest {
  url: string;
  format: ExportFormat;
  semitones: number;
  fineTuneCents: number;
  filename: string;
}

const jobs = new Map<string, ExportJob>();
const jobAborts = new Map<string, AbortController>();
let toolsGate: Promise<unknown> = Promise.resolve();

/** Jobs wait for this first (e.g. a yt-dlp self-update in progress). */
export function setToolsGate(gate: Promise<unknown>): void {
  toolsGate = gate.catch(() => undefined);
}
const workDir = join(tmpdir(), 'music-scale-changer-helper');

async function findDownloadedSource(dir: string, extension: string): Promise<string> {
  const entries = await readdir(dir, { withFileTypes: true });
  const match = entries.find(
    (entry) => entry.isFile() && entry.name.toLowerCase() === `source.${extension}`,
  );
  if (!match) {
    throw new Error(`yt-dlp did not produce a .${extension} file.`);
  }
  return join(dir, match.name);
}

/** Prefer H.264 + AAC so the result plays everywhere; fall back to any MP4-compatible streams. */
const MP4_FORMAT_SELECTOR =
  'bv*[vcodec^=avc1]+ba[ext=m4a]/bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b';

function ytdlpArgs(format: ExportFormat, outputTemplate: string, url: string): string[] {
  const common = ['--no-playlist', '--no-warnings', '--newline', '-o', outputTemplate];
  if (format === 'mp4') {
    return [...common, '-f', MP4_FORMAT_SELECTOR, '--merge-output-format', 'mp4', url];
  }
  return [...common, '-x', '--audio-format', 'mp3', '--audio-quality', '0', url];
}

function ffmpegPitchArgs(format: ExportFormat, sourcePath: string, filter: string, outputPath: string): string[] {
  const progress = ['-progress', 'pipe:2', '-nostats', '-loglevel', 'error'];
  if (format === 'mp4') {
    return [
      '-y',
      '-i',
      sourcePath,
      '-map',
      '0:v:0',
      '-map',
      '0:a:0',
      '-c:v',
      'copy',
      '-af',
      filter,
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      ...progress,
      outputPath,
    ];
  }
  return ['-y', '-i', sourcePath, '-af', filter, '-codec:a', 'libmp3lame', '-b:a', '192k', ...progress, outputPath];
}

async function probeSampleRate(ffprobe: string, filePath: string): Promise<number> {
  const output = await runCommandOutput(ffprobe, [
    '-v',
    'error',
    '-select_streams',
    'a:0',
    '-show_entries',
    'stream=sample_rate',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    filePath,
  ]);
  const rate = Number.parseInt(output, 10);
  if (!Number.isFinite(rate) || rate <= 0) {
    return 44100;
  }
  return rate;
}

async function probeDuration(ffprobe: string, filePath: string): Promise<number> {
  const output = await runCommandOutput(ffprobe, [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    filePath,
  ]);
  const duration = Number.parseFloat(output);
  return Number.isFinite(duration) && duration > 0 ? duration : 0;
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function createLineParser(onLine: (line: string) => void): (chunk: string) => void {
  let buffer = '';
  return (chunk: string) => {
    buffer += chunk.replace(/\r/g, '\n');
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed) {
        onLine(trimmed);
      }
    }
  };
}

async function runExportJob(
  job: ExportJob,
  tools: ToolPaths,
  request: StartExportRequest,
  signal: AbortSignal,
): Promise<void> {
  const jobDir = join(workDir, job.id);
  await mkdir(jobDir, { recursive: true });

  try {
    job.message = 'Getting ready…';
    await toolsGate;
    if (signal.aborted) {
      return;
    }
    job.status = 'downloading';
    const what = request.format === 'mp4' ? 'video' : 'audio';
    const site = new URL(request.url).hostname.replace(/^www\./, '');
    job.message = `Downloading ${what} from ${site}…`;
    job.progress = 5;

    const outputTemplate = join(jobDir, 'source.%(ext)s');
    const parseDownloadOutput = createLineParser((line) => {
      const downloadMatch = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
      if (downloadMatch) {
        const pct = Number.parseFloat(downloadMatch[1]!);
        job.progress = Math.min(65, Math.round(5 + pct * 0.6));
        job.message = `Downloading ${what} from ${site}… ${pct.toFixed(1)}%`;
        return;
      }
      if (line.includes('[ExtractAudio]')) {
        job.progress = Math.max(job.progress, 66);
        job.message = 'Converting audio to MP3…';
      } else if (line.includes('[Merger]') || line.includes('[ffmpeg]')) {
        job.progress = Math.max(job.progress, 66);
        job.message = 'Merging video and audio…';
      }
    });

    await runCommand(
      tools.ytdlp,
      ytdlpArgs(request.format, outputTemplate, request.url),
      {
        signal,
        onStdout: parseDownloadOutput,
        onStderr: parseDownloadOutput,
      },
    );

    const sourcePath = await findDownloadedSource(jobDir, request.format);
    const factor = pitchFactor(request.semitones, request.fineTuneCents);
    const outputPath = join(jobDir, request.filename);

    if (Math.abs(factor - 1) < 0.0001) {
      job.status = 'done';
      job.message = 'Download complete.';
      job.progress = 100;
      job.outputPath = sourcePath;
      return;
    }

    job.status = 'pitching';
    job.message = 'Applying pitch shift…';
    job.progress = 70;

    const sampleRate = await probeSampleRate(tools.ffprobe, sourcePath);
    const durationSec = await probeDuration(tools.ffprobe, sourcePath);
    const filter = buildPitchFilter(sampleRate, request.semitones, request.fineTuneCents);
    const parsePitchOutput = createLineParser((line) => {
      const outTimeMatch = line.match(/^out_time=(\d+):(\d+):(\d+(?:\.\d+)?)$/);
      if (outTimeMatch && durationSec > 0) {
        const outSec =
          Number(outTimeMatch[1]) * 3600 +
          Number(outTimeMatch[2]) * 60 +
          Number.parseFloat(outTimeMatch[3]!);
        const pct = Math.min(1, outSec / durationSec);
        job.progress = Math.min(95, Math.round(70 + pct * 25));
        job.message = `Applying pitch shift… ${formatDuration(outSec)} / ${formatDuration(durationSec)}`;
        return;
      }
      const progressMatch = line.match(/^out_time_ms=(\d+)$/);
      if (progressMatch && durationSec > 0) {
        const outSec = Number.parseInt(progressMatch[1]!, 10) / 1_000_000;
        const pct = Math.min(1, outSec / durationSec);
        job.progress = Math.min(95, Math.round(70 + pct * 25));
        job.message = `Applying pitch shift… ${formatDuration(outSec)} / ${formatDuration(durationSec)}`;
        return;
      }
      const timeMatch = line.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
      if (timeMatch && durationSec > 0) {
        const outSec =
          Number(timeMatch[1]) * 3600 + Number(timeMatch[2]) * 60 + Number.parseFloat(timeMatch[3]!);
        const pct = Math.min(1, outSec / durationSec);
        job.progress = Math.min(95, Math.round(70 + pct * 25));
        job.message = `Applying pitch shift… ${formatDuration(outSec)} / ${formatDuration(durationSec)}`;
      }
    });

    await runCommand(
      tools.ffmpeg,
      ffmpegPitchArgs(request.format, sourcePath, filter, outputPath),
      {
        signal,
        onStderr: parsePitchOutput,
      },
    );

    job.status = 'done';
    job.message = 'Export complete.';
    job.progress = 100;
    job.outputPath = outputPath;
  } catch (error) {
    if (signal.aborted) {
      return;
    }
    job.status = 'error';
    job.error = error instanceof Error ? error.message : String(error);
    job.message = job.error;
    job.progress = 0;
  }
}

export function getJob(jobId: string): ExportJob | undefined {
  return jobs.get(jobId);
}

export function listJobs(): ExportJob[] {
  return [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
}

export async function startExport(tools: ToolPaths, request: StartExportRequest): Promise<ExportJob> {
  await mkdir(workDir, { recursive: true });

  const job: ExportJob = {
    id: randomUUID(),
    status: 'queued',
    message: 'Queued…',
    progress: 0,
    filename: request.filename,
    createdAt: Date.now(),
  };

  jobs.set(job.id, job);
  const abort = new AbortController();
  jobAborts.set(job.id, abort);
  void runExportJob(job, tools, request, abort.signal).finally(() => jobAborts.delete(job.id));
  return job;
}

export function contentTypeFor(filename: string): string {
  return filename.toLowerCase().endsWith('.mp4') ? 'video/mp4' : 'audio/mpeg';
}

export async function deleteJob(jobId: string): Promise<void> {
  jobs.delete(jobId);
  await rm(join(workDir, jobId), { recursive: true, force: true }).catch(() => undefined);
}

export function cancelJob(jobId: string): boolean {
  const job = jobs.get(jobId);
  if (!job || job.status === 'done' || job.status === 'error') {
    return false;
  }
  job.status = 'error';
  job.error = 'Cancelled.';
  job.message = 'Cancelled.';
  jobAborts.get(jobId)?.abort();
  return true;
}

/** True while any job is still downloading or converting. */
export function hasActiveJobs(): boolean {
  return [...jobs.values()].some(
    (job) => job.status === 'queued' || job.status === 'downloading' || job.status === 'pitching',
  );
}
