import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { basename } from 'node:path';
import { HELPER_HOST, HELPER_PORT, HELPER_VERSION } from './config.js';
import { cancelJob, contentTypeFor, getJob, startExport } from './export-job.js';
import { findTools } from './tools.js';

const toolsPromise = findTools();

export function toolsReady(): Promise<boolean> {
  return toolsPromise.then(Boolean);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(payload);
}

/**
 * Only the extension (and local tools with no Origin header) may use this API.
 * Web pages always send an http(s) Origin; without this check any site could start
 * downloads through the companion and read the results.
 */
function isAllowedOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  return !origin || origin.startsWith('chrome-extension://') || origin.startsWith('extension://');
}

/** A bare file name: no folders, no characters Windows forbids. */
function safeFilename(name: string, extension: string): string {
  const cleaned = basename(name.replaceAll('\\', '/'))
    .replace(/[<>:"|?*\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 150);
  return cleaned.toLowerCase().endsWith(`.${extension}`) ? cleaned : `${cleaned || 'export'}.${extension}`;
}

function isDownloadableUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return JSON.parse(text) as T;
}

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', `http://${HELPER_HOST}:${HELPER_PORT}`);
  const path = url.pathname;

  if (!isAllowedOrigin(req)) {
    sendJson(res, 403, { ok: false, message: 'Forbidden.' });
    return;
  }

  if (req.method === 'GET' && path === '/v1/health') {
    const tools = await toolsPromise;
    sendJson(res, tools ? 200 : 503, {
      ok: Boolean(tools),
      version: HELPER_VERSION,
      tools: tools
        ? { ytdlp: tools.ytdlp, ffmpeg: tools.ffmpeg, ffprobe: tools.ffprobe }
        : null,
      message: tools
        ? 'Native helper ready.'
        : 'Install yt-dlp, ffmpeg, and ffprobe and ensure they are on PATH.',
    });
    return;
  }

  if (req.method === 'POST' && path === '/v1/export') {
    const tools = await toolsPromise;
    if (!tools) {
      sendJson(res, 503, { ok: false, message: 'yt-dlp or ffmpeg not found on PATH.' });
      return;
    }

    const body = await readJsonBody<{
      url?: string;
      semitones?: number;
      fineTuneCents?: number;
      filename?: string;
      format?: string;
    }>(req);

    const format = body.format ?? 'mp3';
    if (format !== 'mp3' && format !== 'mp4') {
      sendJson(res, 400, { ok: false, message: 'format must be "mp3" or "mp4".' });
      return;
    }

    if (!body.url || !body.filename) {
      sendJson(res, 400, { ok: false, message: 'url and filename are required.' });
      return;
    }
    if (!isDownloadableUrl(body.url)) {
      sendJson(res, 400, { ok: false, message: 'Only http(s) links can be downloaded.' });
      return;
    }

    const job = await startExport(tools, {
      url: body.url,
      format,
      semitones: body.semitones ?? 0,
      fineTuneCents: body.fineTuneCents ?? 0,
      filename: safeFilename(body.filename, format),
    });

    sendJson(res, 202, {
      ok: true,
      job: {
        id: job.id,
        status: job.status,
        message: job.message,
        progress: job.progress,
        filename: job.filename,
      },
    });
    return;
  }

  const jobMatch = path.match(/^\/v1\/jobs\/([^/]+)$/);
  if (req.method === 'GET' && jobMatch) {
    const job = getJob(jobMatch[1]!);
    if (!job) {
      sendJson(res, 404, { ok: false, message: 'Job not found.' });
      return;
    }
    sendJson(res, 200, {
      ok: true,
      job: {
        id: job.id,
        status: job.status,
        message: job.message,
        progress: job.progress,
        filename: job.filename,
        error: job.error,
      },
    });
    return;
  }

  const downloadMatch = path.match(/^\/v1\/jobs\/([^/]+)\/download$/);
  if (req.method === 'GET' && downloadMatch) {
    const job = getJob(downloadMatch[1]!);
    if (!job || job.status !== 'done' || !job.outputPath) {
      sendJson(res, 404, { ok: false, message: 'Export not ready.' });
      return;
    }

    const { size } = await stat(job.outputPath);
    res.writeHead(200, {
      'Content-Type': contentTypeFor(job.filename),
      'Content-Length': String(size),
      'Content-Disposition': `attachment; filename="${job.filename.replace(/"/g, '')}"`,
    });
    activeDownloads += 1;
    const stream = createReadStream(job.outputPath);
    let counted = true;
    const done = () => {
      if (counted) {
        counted = false;
        activeDownloads -= 1;
      }
    };
    res.on('close', done);
    stream.on('error', () => {
      done();
      res.destroy();
    });
    stream.pipe(res);
    return;
  }

  const cancelMatch = path.match(/^\/v1\/jobs\/([^/]+)$/);
  if (req.method === 'DELETE' && cancelMatch) {
    cancelJob(cancelMatch[1]!);
    sendJson(res, 200, { ok: true });
    return;
  }

  sendJson(res, 404, { ok: false, message: 'Not found.' });
}

let activeDownloads = 0;

/** Number of files currently being streamed to the browser. */
export function activeDownloadCount(): number {
  return activeDownloads;
}

/**
 * Start the HTTP API. Resolves 'already-running' when another helper instance
 * (for example `pnpm helper` in dev) already owns the port.
 */
export function startServer(log: (...args: unknown[]) => void = console.info): Promise<'started' | 'already-running'> {
  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, message });
      } else {
        res.destroy();
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') {
        resolve('already-running');
        return;
      }
      reject(error);
    });
    server.listen(HELPER_PORT, HELPER_HOST, () => {
      log(`[music-scale-changer-helper] listening on http://${HELPER_HOST}:${HELPER_PORT}`);
      void toolsPromise.then((tools) => {
        if (!tools) {
          log('[music-scale-changer-helper] yt-dlp/ffmpeg not found — install and restart.');
          return;
        }
        log('[music-scale-changer-helper] tools:', tools);
      });
      resolve('started');
    });
  });
}
