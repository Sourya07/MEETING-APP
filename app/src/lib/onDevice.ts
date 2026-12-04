// On-device transcription ("Private mode"): whisper.cpp running on the phone through whisper.rn.
// The microphone's raw 16 kHz PCM goes straight into whisper in memory – the audio is never written to a file
// or uploaded. Only the text lines leave the phone (for speaker labels and Claude notes).
import { Directory, File, Paths } from 'expo-file-system';
import { initWhisper, type WhisperContext } from 'whisper.rn/index';
import { spokenLangs, type LanguagePrefs } from './languages';

export type ModelId = 'base' | 'small';
const HF = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main';
// Multilingual (Hindi / English / Hinglish / German), 5-bit quantized so they fit comfortably on a phone.
export const MODELS: Record<ModelId, { file: string; label: string; sizeMb: number; note: string }> = {
  base: { file: 'ggml-base-q5_1.bin', label: 'Fast', sizeMb: 60, note: 'Runs in real time on most phones' },
  small: { file: 'ggml-small-q5_1.bin', label: 'Accurate', sizeMb: 190, note: 'Better Hindi/Hinglish, needs a recent phone' },
};
export const SAMPLE_RATE = 16000; // whisper's native rate

const dir = () => {
  const d = new Directory(Paths.document, 'whisper');
  if (!d.exists) d.create();
  return d;
};
const modelFile = (id: ModelId) => new File(dir(), MODELS[id].file);

export function isModelReady(id: ModelId) {
  try {
    const f = modelFile(id);
    // a half-finished download is much smaller than the real model
    return f.exists && (f.size ?? 0) > MODELS[id].sizeMb * 0.8 * 1024 * 1024;
  } catch {
    return false;
  }
}

/** Download a model once (kept in the app's documents folder). onProgress gets 0…1. */
export async function downloadModel(id: ModelId, onProgress?: (p: number) => void) {
  const target = modelFile(id);
  if (target.exists) target.delete();
  const tmp = new File(dir(), `${MODELS[id].file}.part`);
  if (tmp.exists) tmp.delete();
  await File.downloadFileAsync(`${HF}/${MODELS[id].file}`, tmp, {
    onProgress: ({ bytesWritten, totalBytes }) => onProgress?.(totalBytes ? bytesWritten / totalBytes : 0),
  });
  await tmp.move(target);
  onProgress?.(1);
}

export function deleteModel(id: ModelId) {
  const f = modelFile(id);
  if (f.exists) f.delete();
  if (ctx?.id === id) { ctx.ctx.release().catch(() => {}); ctx = null; }
}

let ctx: { id: ModelId; ctx: WhisperContext } | null = null;
let loading: Promise<WhisperContext> | null = null;

/** Load the model into memory once and reuse it for every chunk. */
export async function getWhisper(id: ModelId): Promise<WhisperContext> {
  if (ctx?.id === id) return ctx.ctx;
  if (loading) return loading;
  if (!isModelReady(id)) throw new Error('Download the on-device model first (Me → Private mode).');
  loading = (async () => {
    if (ctx) { await ctx.ctx.release().catch(() => {}); ctx = null; }
    const c = await initWhisper({ filePath: modelFile(id).uri, useGpu: true });
    ctx = { id, ctx: c };
    return c;
  })().finally(() => (loading = null));
  return loading;
}

// ---------- language steering (same idea as the server's lang.js)
const WHISPER_LANG: Record<string, string> = { en: 'en', hi: 'hi', de: 'de', es: 'es', hinglish: 'hi' };
const PROMPTS: Record<string, string> = {
  en: "Okay, I'll send the quote by Friday.",
  hi: 'ठीक है, मैं शुक्रवार तक कोटेशन भेज दूंगा।',
  de: 'Gut, ich schicke das Angebot bis Freitag.',
  es: 'Vale, te envío la cotización el viernes.',
  hinglish: 'Main Thursday tak quote bhej dunga, theek hai?',
};
export function whisperHints(l?: LanguagePrefs) {
  const codes: string[] = spokenLangs(l);
  const langs = [...new Set(codes.map((c) => WHISPER_LANG[c]).filter(Boolean))];
  return {
    language: langs.length === 1 && !codes.includes('hinglish') ? langs[0] : 'auto',
    prompt: codes.length ? codes.map((c) => PROMPTS[c]).filter(Boolean).join(' ') : undefined,
  };
}

// Things whisper "hears" in silence or noise – dropped only when they are the whole line.
const HALLUCINATION = /^(\[.*\]|\(.*\)|♪+.*|[.,!?…।\s-]*|thank you( (so much|for watching))?[.!]?|thanks for watching[.!]?|please subscribe.*|subtitles? by.*|you[.!]?|bye[.!]?|धन्यवाद[।.!]?|शुक्रिया[।.!]?|सब्सक्राइब.*)$/i;
const dedupeRepeats = (t: string) => t.replace(/((?:[\p{L}\p{M}']+\s*){1,4}?)(?:[\s,]+\1){2,}/giu, '$1');

export type LocalLine = { start: number; end: number; text: string };

/** Transcribe 16 kHz mono int16 PCM. Returns lines with times in seconds relative to the start of this audio. */
export async function transcribePcm(id: ModelId, pcm: Int16Array, hints: { language: string; prompt?: string }): Promise<LocalLine[]> {
  const w = await getWhisper(id);
  const buf = pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) as ArrayBuffer;
  const { promise } = w.transcribeData(buf, { language: hints.language, prompt: hints.prompt, maxThreads: 4, temperature: 0 });
  const res = await promise;
  const out: LocalLine[] = [];
  for (const seg of res.segments || []) {
    const text = dedupeRepeats(String(seg.text || '').replace(/\[_[A-Z]+_?\d*\]|\[BLANK_AUDIO\]/g, '').trim());
    if (!text || HALLUCINATION.test(text)) continue;
    out.push({ start: seg.t0 / 100, end: seg.t1 / 100, text }); // whisper times are in 10 ms units
  }
  return out;
}

// ---------- PCM helpers
/** Linear resample to 16 kHz (the mic may deliver 44.1/48 kHz even when 16 kHz is requested). */
export function toWhisperRate(pcm: Int16Array, rate: number): Int16Array {
  if (rate === SAMPLE_RATE || !rate) return pcm;
  const ratio = rate / SAMPLE_RATE;
  const out = new Int16Array(Math.floor(pcm.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const x = i * ratio, i0 = Math.floor(x), f = x - i0;
    const a = pcm[i0] ?? 0, b = pcm[i0 + 1] ?? a;
    out[i] = a + (b - a) * f;
  }
  return out;
}

/** Index of the quietest 100 ms frame between from…to – a good place to cut so words aren't split. */
export function quietestCut(pcm: Int16Array, from: number, to: number, rate = SAMPLE_RATE): number {
  const frame = Math.floor(rate / 10);
  let best = to, bestE = Infinity;
  for (let s = Math.max(0, from); s + frame <= Math.min(to, pcm.length); s += Math.floor(frame / 2)) {
    let e = 0;
    for (let i = s; i < s + frame; i++) e += pcm[i] * pcm[i];
    if (e < bestE) { bestE = e; best = s + Math.floor(frame / 2); }
  }
  return best;
}

/** 0…1 loudness for the waveform, same mapping as the cloud recorder's metering. */
export function level(pcm: Int16Array): number {
  if (!pcm.length) return 0.04;
  let sum = 0;
  for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
  const rms = Math.sqrt(sum / pcm.length) / 32768;
  const db = 20 * Math.log10(rms || 1e-8);
  return Math.min(1, Math.max(0.04, (db + 55) / 50));
}

/** Loudest 100 ms of the clip in dBFS – used to skip pieces with no speech at all. */
export function peakDb(pcm: Int16Array, rate = SAMPLE_RATE): number {
  const frame = Math.floor(rate / 10);
  let best = 0;
  for (let s = 0; s < pcm.length; s += frame) {
    let e = 0;
    const end = Math.min(pcm.length, s + frame);
    for (let i = s; i < end; i++) e += pcm[i] * pcm[i];
    best = Math.max(best, e / Math.max(1, end - s));
  }
  return 20 * Math.log10(Math.sqrt(best) / 32768 || 1e-8);
}
