// Stitch the phone's audio chunks into one file so Scribe can diarize the whole meeting
// (speaker labels stay consistent from the first minute to the last).
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ffmpegStatic from 'ffmpeg-static';

const FFMPEG = process.env.FFMPEG_PATH || ffmpegStatic || 'ffmpeg';

function run(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d.toString()));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${err.slice(-400)}`))));
  });
}

// Speech clean-up chain applied before transcription:
//   highpass  – removes AC hum, table knocks, handling rumble (<80 Hz)
//   lowpass   – drops hiss above the speech band
//   afftdn    – FFT noise reduction (fans, air-con, room tone)
//   dynaudnorm– evens out loud/quiet speakers so the person far from the phone is still heard
// arnndn – RNNoise neural speech denoiser (keyboard, traffic, chatter, fans); runs first when the model is present
const RNN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', process.env.RNNOISE_MODEL || 'models/rnnoise-sh.rnnn');
const CLEAN = process.env.AUDIO_CLEANUP === '0'
  ? null
  : ['highpass=f=80', existsSync(RNN) ? `arnndn=m='${RNN.replace(/'/g, '')}':mix=0.9` : null, 'lowpass=f=8000', 'afftdn=nf=-25:tn=1', 'dynaudnorm=f=150:g=15:p=0.9'].filter(Boolean).join(',');
const OUT_ARGS = ['-vn', '-ac', '1', '-ar', '16000'];

/** Clean a single file for speech-to-text (16 kHz mono). Returns output path. */
export async function cleanForSpeech(inPath, outPath) {
  await run(['-y', '-hide_banner', '-loglevel', 'error', '-i', inPath, ...(CLEAN ? ['-af', CLEAN] : []), ...OUT_ARGS, '-b:a', '96k', outPath]);
  return outPath;
}

/** Concatenate chunk files (in order) into one cleaned mono 16 kHz mp3. Returns output path. */
export async function concatChunks(chunkPaths, outPath) {
  if (!chunkPaths.length) throw new Error('No audio chunks to stitch');
  const listFile = path.join(path.dirname(outPath), 'concat.txt');
  await fs.writeFile(listFile, chunkPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'));
  await run(['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile, ...(CLEAN ? ['-af', CLEAN] : []), ...OUT_ARGS, '-b:a', '96k', outPath]);
  return outPath;
}
