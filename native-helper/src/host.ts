/**
 * Native messaging entry point. Chrome launches this executable automatically when
 * the extension calls chrome.runtime.connectNative() — the user never starts it by hand.
 *
 * It starts the same local HTTP API used in dev (`pnpm helper`), reports "ready" over
 * the native port, and exits once Chrome closes the port and no work is left.
 *
 * Protocol: each message is a 32-bit little-endian length followed by UTF-8 JSON.
 * stdout is reserved for that protocol, so every log line goes to stderr.
 */
import { HELPER_VERSION } from './config.js';
import { setToolsGate, hasActiveJobs } from './export-job.js';
import { activeDownloadCount, startServer, toolsReady } from './http-server.js';
import { updateBundledYtdlp } from './tools.js';

const log = (...args: unknown[]): void => {
  process.stderr.write(`${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`);
};
console.log = log;
console.info = log;
console.warn = log;

function send(message: unknown): void {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([header, body]));
}

function readMessages(onMessage: (message: { type?: string }) => void): void {
  let buffer = Buffer.alloc(0);
  process.stdin.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
      if (buffer.length < 4 + length) {
        return;
      }
      const body = buffer.subarray(4, 4 + length).toString('utf8');
      buffer = buffer.subarray(4 + length);
      try {
        onMessage(JSON.parse(body) as { type?: string });
      } catch {
        log('[host] ignoring malformed message');
      }
    }
  });
}

async function status(): Promise<Record<string, unknown>> {
  return { version: HELPER_VERSION, toolsOk: await toolsReady() };
}

/** Chrome closed the port: finish running exports and downloads, then exit. */
let updating = false;

function exitWhenIdle(): void {
  const check = (): void => {
    if (!updating && !hasActiveJobs() && activeDownloadCount() === 0) {
      process.exit(0);
    }
  };
  check();
  setInterval(check, 2000);
}

async function main(): Promise<void> {
  const serverResult = await startServer(log);
  if (serverResult === 'started') {
    updating = true;
    setToolsGate(updateBundledYtdlp(log).finally(() => (updating = false)));
  }

  readMessages((message) => {
    if (message.type === 'ping') {
      void status().then((payload) => send({ type: 'pong', ...payload }));
    }
  });
  process.stdin.on('end', () => {
    if (serverResult === 'already-running') {
      process.exit(0);
    }
    exitWhenIdle();
  });

  send({ type: 'ready', server: serverResult, ...(await status()) });
}

main().catch((error: unknown) => {
  log('[host] fatal:', error instanceof Error ? error.message : String(error));
  send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
