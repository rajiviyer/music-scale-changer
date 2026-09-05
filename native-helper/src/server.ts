import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { HELPER_HOST, HELPER_PORT } from './config.js';
import { cancelJob, getJob, readJobOutput, startExport } from './export-job.js';
import { findTools } from './tools.js';

const toolsPromise = findTools();

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(payload);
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

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  if (req.method === 'GET' && path === '/v1/health') {
    const tools = await toolsPromise;
    sendJson(res, tools ? 200 : 503, {
      ok: Boolean(tools),
      version: '0.1.0',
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
    }>(req);

    if (!body.url || !body.filename) {
      sendJson(res, 400, { ok: false, message: 'url and filename are required.' });
      return;
    }

    const job = await startExport(tools, {
      url: body.url,
      semitones: body.semitones ?? 0,
      fineTuneCents: body.fineTuneCents ?? 0,
      filename: body.filename,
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

    const data = await readJobOutput(job);
    res.writeHead(200, {
      'Content-Type': 'audio/mpeg',
      'Content-Disposition': `attachment; filename="${job.filename}"`,
      'Access-Control-Allow-Origin': '*',
    });
    res.end(data);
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

const server = createServer((req, res) => {
  void handleRequest(req, res).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    sendJson(res, 500, { ok: false, message });
  });
});

server.listen(HELPER_PORT, HELPER_HOST, () => {
  console.info(`[music-scale-changer-helper] listening on http://${HELPER_HOST}:${HELPER_PORT}`);
  void toolsPromise.then((tools) => {
    if (!tools) {
      console.warn('[music-scale-changer-helper] yt-dlp/ffmpeg not found — install and restart.');
      return;
    }
    console.info('[music-scale-changer-helper] tools:', tools);
  });
});
