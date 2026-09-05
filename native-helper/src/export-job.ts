import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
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

export interface StartExportRequest {
  url: string;
  semitones: number;
  fineTuneCents: number;
  filename: string;
}

const jobs = new Map<string, ExportJob>();
const workDir = join(tmpdir(), 'music-scale-changer-helper');

async function findDownloadedMp3(dir: string): Promise<string> {
  const entries = await readdir(dir, { withFileTypes: true });
  const mp3 = entries.find((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.mp3'));
  if (!mp3) {
    throw new Error('yt-dlp did not produce an MP3 file.');
  }
  return join(dir, mp3.name);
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

async function runExportJob(job: ExportJob, tools: ToolPaths, request: StartExportRequest): Promise<void> {
  const jobDir = join(workDir, job.id);
  await mkdir(jobDir, { recursive: true });

  try {
    job.status = 'downloading';
    job.message = 'Downloading audio from YouTube…';
    job.progress = 5;

    const outputTemplate = join(jobDir, 'source.%(ext)s');
    const parseDownloadOutput = createLineParser((line) => {
      const downloadMatch = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
      if (downloadMatch) {
        const pct = Number.parseFloat(downloadMatch[1]!);
        job.progress = Math.min(65, Math.round(5 + pct * 0.6));
        job.message = `Downloading audio from YouTube… ${pct.toFixed(1)}%`;
        return;
      }
      if (line.includes('[ExtractAudio]') || line.includes('[ffmpeg]')) {
        job.progress = Math.max(job.progress, 66);
        job.message = 'Converting audio to MP3…';
      }
    });

    await runCommand(
      tools.ytdlp,
      [
        '--no-playlist',
        '--no-warnings',
        '--newline',
        '-x',
        '--audio-format',
        'mp3',
        '--audio-quality',
        '128K',
        '-o',
        outputTemplate,
        request.url,
      ],
      {
        onStdout: parseDownloadOutput,
        onStderr: parseDownloadOutput,
      },
    );

    const sourcePath = await findDownloadedMp3(jobDir);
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
      [
        '-y',
        '-i',
        sourcePath,
        '-af',
        filter,
        '-codec:a',
        'libmp3lame',
        '-b:a',
        '192k',
        '-progress',
        'pipe:2',
        '-nostats',
        '-loglevel',
        'error',
        outputPath,
      ],
      {
        onStderr: parsePitchOutput,
      },
    );

    job.status = 'done';
    job.message = 'Export complete.';
    job.progress = 100;
    job.outputPath = outputPath;
  } catch (error) {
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
  void runExportJob(job, tools, request);
  return job;
}

export async function readJobOutput(job: ExportJob): Promise<Buffer> {
  if (!job.outputPath) {
    throw new Error('Job output is not ready.');
  }
  return readFile(job.outputPath);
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
  return true;
}
