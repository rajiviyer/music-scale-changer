/**
 * Build everything a user needs into release/:
 *   MusicScaleChanger-Extension.zip  the Chrome extension (Load unpacked)
 *   MusicScaleChanger-Companion.zip  optional fast-mode app for Windows (double-click Install.cmd)
 *
 * Usage: pnpm package   (runs the extension build first)
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const release = resolve(root, 'release');
const helper = resolve(root, 'native-helper');
const { id: extensionId } = JSON.parse(readFileSync(resolve(root, 'extension-identity.json'), 'utf8'));
const hostName = /NATIVE_HOST_NAME = '([^']+)'/.exec(readFileSync(resolve(helper, 'src/config.ts'), 'utf8'))[1];

function zip(folder) {
  execFileSync('powershell', [
    '-NoProfile',
    '-Command',
    `Compress-Archive -Path '${folder}\*' -DestinationPath '${folder}.zip' -Force`,
  ], { stdio: 'inherit' });
}

rmSync(release, { recursive: true, force: true });

// Extension
const extDir = resolve(release, 'MusicScaleChanger-Extension');
cpSync(resolve(root, 'dist'), extDir, { recursive: true });
writeFileSync(resolve(extDir, 'HOW-TO-INSTALL.txt'), [
  'Music Scale Changer - install the Chrome extension',
  '',
  '1. Unzip this folder somewhere permanent (for example Documents\MusicScaleChanger).',
  '2. Open chrome://extensions and switch on "Developer mode" (top right).',
  '3. Click "Load unpacked" and choose this folder.',
  '4. Pin the extension, open a YouTube video, and click its icon.',
  '',
  'Optional: for fast downloads, also install MusicScaleChanger-Companion.zip (double-click Install.cmd).',
  '',
].join('\r\n'));
zip(extDir);

// Companion
execFileSync(process.execPath, [resolve(helper, 'scripts/build-exe.mjs')], { stdio: 'inherit' });
const compDir = resolve(release, 'MusicScaleChanger-Companion');
mkdirSync(compDir, { recursive: true });
cpSync(resolve(helper, 'build/msc-helper.exe'), resolve(compDir, 'msc-helper.exe'));
for (const file of ['Install.cmd', 'Uninstall.cmd', 'README.txt']) {
  cpSync(resolve(helper, 'installer', file), resolve(compDir, file));
}
for (const file of ['install.ps1', 'uninstall.ps1']) {
  const text = readFileSync(resolve(helper, 'installer', file), 'utf8')
    .replaceAll('__HOST_NAME__', hostName)
    .replaceAll('__EXTENSION_ID__', extensionId);
  writeFileSync(resolve(compDir, file), text);
}
zip(compDir);

console.log(`\nRelease ready in ${release}`);
console.log(`  Extension ID: ${extensionId}`);
