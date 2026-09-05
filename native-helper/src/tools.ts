import { spawn } from 'node:child_process';

export interface ToolPaths {
  ytdlp: string;
  ffmpeg: string;
  ffprobe: string;
}

async function resolveExecutable(command: string, versionArgs: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(command, versionArgs, {
      stdio: 'ignore',
      shell: process.platform === 'win32',
      windowsHide: true,
    });
    child.on('error', () => resolve(null));
    child.on('close', (code) => resolve(code === 0 ? command : null));
  });
}

export async function findTools(): Promise<ToolPaths | null> {
  const [ytdlp, ffmpeg, ffprobe] = await Promise.all([
    resolveExecutable(process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp', ['--version']),
    resolveExecutable(process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg', ['-version']),
    resolveExecutable(process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe', ['-version']),
  ]);

  if (!ytdlp || !ffmpeg || !ffprobe) {
    return null;
  }

  return { ytdlp, ffmpeg, ffprobe };
}

export function runCommand(
  command: string,
  args: string[],
  options: { cwd?: string; onStdout?: (chunk: string) => void; onStderr?: (chunk: string) => void } = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      shell: process.platform === 'win32',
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
    const child = spawn(command, args, {
      shell: process.platform === 'win32',
      windowsHide: true,
    });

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
