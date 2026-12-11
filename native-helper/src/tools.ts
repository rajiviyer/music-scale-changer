import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export interface ToolPaths {
  ytdlp: string;
  ffmpeg: string;
  ffprobe: string;
}

const EXE = process.platform === 'win32' ? '.exe' : '';

/**
 * Folder holding the companion's own copies of yt-dlp/ffmpeg.
 * Installed companion: `<install dir>/bin` next to the executable. Override with MSC_TOOLS_DIR.
 */
export function bundledToolsDir(): string {
  return process.env.MSC_TOOLS_DIR ?? join(dirname(process.execPath), 'bin');
}

async function resolveExecutable(name: string, versionArgs: string[]): Promise<string | null> {
  const bundled = join(bundledToolsDir(), `${name}${EXE}`);
  const candidates = existsSync(bundled) ? [bundled, `${name}${EXE}`] : [`${name}${EXE}`];
  for (const candidate of candidates) {
    const ok = await new Promise<boolean>((resolve) => {
      const child = spawn(candidate, versionArgs, { stdio: 'ignore', windowsHide: true });
      child.on('error', () => resolve(false));
      child.on('close', (code) => resolve(code === 0));
    });
    if (ok) {
      return candidate;
    }
  }
  return null;
}

export async function findTools(): Promise<ToolPaths | null> {
  const [ytdlp, ffmpeg, ffprobe] = await Promise.all([
    resolveExecutable('yt-dlp', ['--version']),
    resolveExecutable('ffmpeg', ['-version']),
    resolveExecutable('ffprobe', ['-version']),
  ]);

  if (!ytdlp || !ffmpeg || !ffprobe) {
    return null;
  }

  return { ytdlp, ffmpeg, ffprobe };
}

const UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * YouTube changes often and old yt-dlp versions stop working. When the companion
 * owns its yt-dlp copy, self-update it at most once a day (best effort, in the background).
 */
export async function updateBundledYtdlp(log: (...args: unknown[]) => void): Promise<void> {
  const ytdlp = join(bundledToolsDir(), `yt-dlp${EXE}`);
  if (!existsSync(ytdlp)) {
    return;
  }
  const stampFile = join(bundledToolsDir(), '.yt-dlp-last-update');
  const last = Number.parseInt(await readFile(stampFile, 'utf8').catch(() => '0'), 10) || 0;
  if (Date.now() - last < UPDATE_INTERVAL_MS) {
    return;
  }
  try {
    await runCommand(ytdlp, ['-U']);
    await writeFile(stampFile, String(Date.now()));
    log('[music-scale-changer-helper] yt-dlp update check done.');
  } catch (error) {
    log('[music-scale-changer-helper] yt-dlp update failed:', error instanceof Error ? error.message : error);
  }
}

export function runCommand(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    signal?: AbortSignal;
    onStdout?: (chunk: string) => void;
    onStderr?: (chunk: string) => void;
  } = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    // No shell: paths with spaces and URLs with '&' are passed through untouched.
    const child = spawn(command, args, {
      cwd: options.cwd,
      signal: options.signal,
      windowsHide: true,
    });

    child.stdout?.on('data', (data: Buffer) => {
      options.onStdout?.(data.toString());
    });
    child.stderr?.on('data', (data: Buffer) => {
      options.onStderr?.(data.toString());
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`${command} exited with code ${code ?? 'unknown'}`));
    });
  });
}

export async function runCommandOutput(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });

    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (data: Buffer) => {
      stdout += data.toString();
    });
    child.stderr?.on('data', (data: Buffer) => {
      stderr += data.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve(stdout.trim());
        return;
      }
      reject(new Error(stderr.trim() || `${command} failed with code ${code ?? 'unknown'}`));
    });
  });
}
