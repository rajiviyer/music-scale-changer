/**
 * One-time: create the signing key that pins the extension's ID.
 *
 * Chrome only lets the companion app talk to extension IDs listed in its manifest, and an
 * unpacked extension's ID otherwise depends on its folder path. Putting the public key in
 * manifest.json (`key`) makes the ID the same on every machine.
 *
 * Writes:
 *   extension-identity.json  public key + ID (committed)
 *   keys/extension.pem       private key (gitignored; keep it safe, needed to publish/pack with this ID)
 */
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const identityPath = resolve(root, 'extension-identity.json');
const pemPath = resolve(root, 'keys/extension.pem');

if (existsSync(identityPath) && !process.argv.includes('--force')) {
  console.error('extension-identity.json already exists. Pass --force to replace it (changes the extension ID).');
  process.exit(1);
}

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const der = publicKey.export({ type: 'spki', format: 'der' });
const id = [...createHash('sha256').update(der).digest('hex').slice(0, 32)]
  .map((hex) => String.fromCharCode('a'.charCodeAt(0) + Number.parseInt(hex, 16)))
  .join('');

mkdirSync(dirname(pemPath), { recursive: true });
writeFileSync(pemPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
writeFileSync(identityPath, `${JSON.stringify({ id, key: der.toString('base64') }, null, 2)}\n`);
console.log(`Extension ID: ${id}`);
