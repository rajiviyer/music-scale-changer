/** Dev entry: `pnpm helper` runs the HTTP API in a terminal. */
import { startServer } from './http-server.js';

const result = await startServer();
if (result === 'already-running') {
  console.info('[music-scale-changer-helper] another helper is already running on this port.');
}
