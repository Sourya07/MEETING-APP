// ElevenLabs: Scribe speech-to-text + text-to-speech (plain fetch, no SDK needed)
import fs from 'node:fs/promises';
import path from 'node:path';

const API = 'https://api.elevenlabs.io/v1';
const key = () => process.env.ELEVENLABS_API_KEY;

export const elevenEnabled = () => Boolean(key()) && !key().startsWith('xi-...') && process.env.DEMO_MODE !== '1';

/**
 * Transcribe an audio file with Scribe.
 * Returns the raw Scribe response: { text, language_code, words: [{ text, start, end, type, speaker_id }] }
 */
export async function transcribeFile(filePath, { diarize = true, numSpeakers, languageCode } = {}) {
  const buf = await fs.readFile(filePath);
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const mime = { m4a: 'audio/mp4', mp4: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', webm: 'audio/webm', '3gp': 'audio/3gpp', aac: 'audio/aac' }[ext] || 'application/octet-stream';

  const form = new FormData();
  form.append('file', new Blob([buf], { type: mime }), path.basename(filePath));
  form.append('model_id', process.env.ELEVENLABS_STT_MODEL || 'scribe_v2');
  form.append('diarize', String(diarize));
  form.append('timestamps_granularity', 'word');
  form.append('tag_audio_events', 'false');
  if (numSpeakers) form.append('num_speakers', String(numSpeakers));
  if (languageCode) form.append('language_code', languageCode);

  const res = await fetch(`${API}/speech-to-text`, {
    method: 'POST',
    headers: { 'xi-api-key': key() },
    body: form,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`ElevenLabs STT ${res.status}: ${body.slice(0, 300)}`);
  }
  return res.json();
}

/** Text -> mp3 file on disk. Returns the path written. */
export async function synthesize(text, outPath, { voiceId } = {}) {
  const voice = voiceId || process.env.ELEVENLABS_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb';
  const res = await fetch(`${API}/text-to-speech/${voice}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': key(), 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({
      text: text.slice(0, 4500),
      model_id: process.env.ELEVENLABS_TTS_MODEL || 'eleven_flash_v2_5',
      voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.15, use_speaker_boost: true },
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`ElevenLabs TTS ${res.status}: ${body.slice(0, 300)}`);
  }
  await fs.writeFile(outPath, Buffer.from(await res.arrayBuffer()));
  return outPath;
}
