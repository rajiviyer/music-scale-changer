import { findTools } from './tools.js';

const tools = await findTools();
if (!tools) {
  console.error('Missing tools. Install yt-dlp, ffmpeg, and ffprobe and add them to PATH.');
  process.exit(1);
}

console.log('Tools OK:');
console.log('  yt-dlp:', tools.ytdlp);
console.log('  ffmpeg:', tools.ffmpeg);
console.log('  ffprobe:', tools.ffprobe);
