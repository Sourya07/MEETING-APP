// Speech-to-text router.
//   STT_PROVIDER=elevenlabs (default when ELEVENLABS_API_KEY is set) -> ElevenLabs Scribe v2: Hindi / English /
//       Hinglish code-switching, real voice diarization. Falls back to whisper automatically if the call fails.
//   STT_PROVIDER=whisper -> whisper.cpp on this Mac (multilingual large-v3-turbo), fully offline.
// Both return the Scribe shape: { words: [{ text, start, end, type, speaker_id }] } so segments.js works unchanged.
//
// Noise: audio is cleaned first (audio.js: RNNoise + FFT denoise + levelling). Whisper additionally uses Silero VAD,
// suppresses non-speech tokens and drops low-confidence / known-hallucination lines.
// Speakers: live chunks are matched against the session's known voiceprints (voice.js) so "Speaker 2" stays the same
// person across chunks; the final pass diarizes the whole meeting at once (Scribe, or voice clustering for whisper),
// so the speaker count (1, 2, 3…) is decided from all the evidence.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpegStatic from 'ffmpeg-static';
import { transcribeFile as scribe, elevenEnabled } from './elevenlabs.js';
import { voiceEnabled, readWav, embedLines, clusterByVoice } from './voice.js';
import { wordsToSegments } from './segments.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FFMPEG = process.env.FFMPEG_PATH || ffmpegStatic || 'ffmpeg';
const WHISPER_BIN = process.env.WHISPER_BIN || 'whisper-cli';
const WHISPER_MODEL = () => path.resolve(ROOT, process.env.WHISPER_MODEL || 'models/ggml-large-v3-turbo-q5_0.bin');
const VAD_MODEL = path.resolve(ROOT, process.env.WHISPER_VAD_MODEL || 'models/ggml-silero-v5.1.2.bin');
const THREADS = String(process.env.WHISPER_THREADS || 6);
// whisper: 'auto' detects per chunk; 'hi' or 'en' forces one. Hinglish comes out as Hindi in Devanagari + English words in Latin.
const LANGUAGE = () => process.env.STT_LANGUAGE || 'auto';
const PROMPT = () => process.env.STT_PROMPT ?? "Meeting in Hindi, English and Hinglish. नमस्ते, मैं Thursday तक quote भेज दूंगा। Great, let's book the call on Friday, ठीक है?";
const MIN_CONFIDENCE = Number(process.env.STT_MIN_CONFIDENCE || 0.35);

export const provider = () => (process.env.STT_PROVIDER || (elevenEnabled() ? 'elevenlabs' : 'whisper')).toLowerCase();
const whisperReady = () => existsSync(WHISPER_MODEL());

export function sttEnabled() {
  if (process.env.DEMO_MODE === '1') return false;
  return (provider() === 'elevenlabs' && elevenEnabled()) || whisperReady();
}

export const sttLabel = () => {
  const w = `whisper.cpp (${path.basename(WHISPER_MODEL())}, lang ${LANGUAGE()})${existsSync(VAD_MODEL) ? ' + VAD' : ''}`;
  const v = voiceEnabled() ? ' + voice speaker ID' : '';
  return provider() === 'elevenlabs' && elevenEnabled() ? `ElevenLabs Scribe${whisperReady() ? `, fallback ${w}` : ''}${v}` : w + v;
};

function run(bin, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d.toString()));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(bin)} exited ${code}: ${err.slice(-400)}`))));
  });
}

// Things whisper "hears" in silence/noise. Only dropped when they are the whole line.
const HALLUCINATION = /^(\[.*\]|\(.*\)|♪+.*|[.,!?…।\s-]*|thank you( (so much|for watching))?[.!]?|thanks for watching[.!]?|please subscribe.*|subtitles? by.*|you[.!]?|bye[.!]?|धन्यवाद[।.!]?|शुक्रिया[।.!]?|सब्सक्राइब.*)$/i;

/** Collapse repetition loops ("ok ok ok ok ok") */
const dedupeRepeats = (text) => text.replace(/((?:[\p{L}\p{M}']+\s*){1,4}?)(?:[\s,]+\1){2,}/giu, '$1');

/**
 * Transcribe a file.
 *   mode 'live'  – one line per sentence, each with a voiceprint (words[].v); the server clusters the meeting
 *   mode 'final' – diarize the whole file at once
 * Returns { words, byVoice, language, engine }.
 */
export async function transcribe(filePath, { mode = 'live', hints = {} } = {}) {
  const base = filePath.replace(/\.[^.]+$/, '') + '.stt';
  const wav = `${base}.wav`;
  try {
    // 16 kHz mono PCM: whisper needs it, and voiceprints are computed from it
    await run(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-i', filePath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);

    if (provider() === 'elevenlabs' && elevenEnabled()) {
      try {
        const out = await scribe(wav, { diarize: true, languageCode: hints.scribeLanguage });
        let words = (out.words || []).filter((w) => w.type !== 'audio_event');
        if (mode === 'live' && words.length) {
          // Scribe numbers speakers per request, so live labels come from voiceprints clustered across the meeting
          words = sentenceLines(words);
          if (voiceEnabled()) {
            try { const vecs = embedLines(words, readWav(wav)); words.forEach((w, i) => (w.v = vecs[i])); } catch (e) { console.warn('voiceprints failed:', e.message); }
          }
        }
        return { words, byVoice: true, language: out.language_code, engine: 'elevenlabs' };
      } catch (e) {
        if (!whisperReady()) throw e;
        console.warn('ElevenLabs STT failed, using whisper:', e.message);
      }
    }
    return { ...(await whisper(wav, base, mode, hints)), engine: 'whisper' };
  } finally {
    fs.rm(wav, { force: true }).catch(() => {});
  }
}

async function whisper(wav, base, mode, hints = {}) {
  const lang = process.env.STT_LANGUAGE && process.env.STT_LANGUAGE !== 'auto' ? process.env.STT_LANGUAGE : hints.whisperLanguage || LANGUAGE();
  const args = ['-m', WHISPER_MODEL(), '-f', wav, '-t', THREADS, '-l', lang, '-ojf', '-of', base, '-np', '-sns', '-nth', '0.6'];
  const prompt = hints.prompt || PROMPT();
  if (prompt) args.push('--prompt', prompt);
  if (existsSync(VAD_MODEL)) args.push('--vad', '-vm', VAD_MODEL, '-vt', '0.5', '-vspd', '250', '-vsd', '300', '-vp', '120');
  if (/tdrz/i.test(WHISPER_MODEL())) args.push('-tdrz');
  try {
    await run(WHISPER_BIN, args);
    const json = JSON.parse(await fs.readFile(`${base}.json`, 'utf8'));

    const words = [];
    for (const seg of json.transcription || []) {
      const text = dedupeRepeats(String(seg.text || '').replace(/\[SPEAKER_TURN\]|\[_[A-Z]+_?\d*\]/g, '').trim());
      if (!text || HALLUCINATION.test(text)) continue;
      // drop lines whisper itself isn't sure about (usually noise turned into words)
      const toks = (seg.tokens || []).filter((t) => !/^\[_|^<\|/.test(t.text) && typeof t.p === 'number');
      const conf = toks.length ? toks.reduce((s, t) => s + t.p, 0) / toks.length : 1;
      if (conf < MIN_CONFIDENCE) continue;

      // one line per sentence (time split by length) so a line never spans two people
      const parts = text.match(/[^.!?।]+[.!?।]+["')\]]*|[^.!?।]+$/g)?.map((t) => t.trim()).filter(Boolean) || [text];
      const from = seg.offsets.from / 1000, span = seg.offsets.to / 1000 - from;
      const total = parts.reduce((n, t) => n + t.length, 0) || 1;
      let acc = 0;
      for (const t of parts) {
        const start = from + (span * acc) / total;
        acc += t.length;
        if (!HALLUCINATION.test(t)) words.push({ text: t, start, end: from + (span * acc) / total, type: 'word', speaker_id: 'speaker_0', brk: true });
      }
    }

    let byVoice = false;
    if (voiceEnabled() && words.length) {
      try {
        const audio = readWav(wav);
        if (mode === 'final') clusterByVoice(words, audio);
        else { const vecs = embedLines(words, audio); words.forEach((w, i) => (w.v = vecs[i])); }
        byVoice = true;
      } catch (e) {
        console.warn('voice labelling failed:', e.message);
      }
    }
    return { words, byVoice, language: json.result?.language };
  } finally {
    fs.rm(`${base}.json`, { force: true }).catch(() => {});
  }
}

/** Scribe words -> one line per sentence / pause / Scribe speaker change (so a line rarely spans two people). */
function sentenceLines(words) {
  const lines = [];
  let cur = null, prevEnd = null;
  for (const w of words) {
    if (w.type === 'spacing') { if (cur) cur.text += ' '; continue; }
    const gap = prevEnd != null && w.start - prevEnd > 0.8;
    if (!cur || gap || cur.speaker_id !== (w.speaker_id || 'speaker_0') || /[.!?।]["')\]]*$/.test(cur.text.trim())) {
      if (cur?.text.trim()) lines.push(cur);
      cur = { text: '', start: w.start, end: w.end, type: 'word', speaker_id: w.speaker_id || 'speaker_0', brk: true };
    }
    cur.text += w.text;
    cur.end = w.end;
    prevEnd = w.end;
  }
  if (cur?.text.trim()) lines.push(cur);
  return lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() }));
}
