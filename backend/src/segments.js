// Turn ElevenLabs Scribe word-level output into transcript lines:
//   { id, speaker, start, end, text }   (start/end in seconds, from meeting start)

const SENTENCE_END = /[.!?]["')\]]?$/;

export function wordsToSegments(words = [], offsetSec = 0, { maxWords = 40, gapSec = 1.4 } = {}) {
  const segments = [];
  let cur = null;
  let prevEnd = null;

  const flush = () => {
    if (cur && cur.text.trim()) {
      cur.text = cur.text.replace(/\s+/g, ' ').trim();
      segments.push(cur);
    }
    cur = null;
  };

  for (const w of words) {
    if (w.type === 'spacing') {
      if (cur) cur.text += ' ';
      continue;
    }
    const isEvent = w.type === 'audio_event';
    const text = isEvent ? `(${String(w.text).replace(/[()]/g, '')})` : w.text;
    const speaker = w.speaker_id || 'speaker_0';
    const start = (w.start ?? prevEnd ?? 0) + offsetSec;
    const end = (w.end ?? w.start ?? 0) + offsetSec;

    const longPause = prevEnd != null && start - prevEnd > gapSec;
    const speakerChange = cur && cur.speaker !== speaker && !isEvent;
    const tooLong = cur && cur.wordCount >= maxWords && SENTENCE_END.test(cur.text.trim());

    if (!cur || speakerChange || longPause || tooLong || w.brk) {
      flush();
      cur = { speaker, start, end, text: '', wordCount: 0 };
    }
    cur.text += (cur.text && !cur.text.endsWith(' ') ? ' ' : '') + text;
    cur.end = end;
    cur.wordCount += 1;
    prevEnd = end;
  }
  flush();
  return segments.map(({ wordCount, ...s }) => s);
}

// "speaker_0" -> "S1"; keeps a stable order of first appearance
export function normalizeSpeakers(segments) {
  const order = [];
  for (const s of segments) if (!order.includes(s.speaker)) order.push(s.speaker);
  const map = Object.fromEntries(order.map((sp, i) => [sp, `S${i + 1}`]));
  return {
    segments: segments.map((s, i) => ({ ...s, id: `seg_${i}`, speaker: map[s.speaker] })),
    speakers: order.map((_, i) => ({ id: `S${i + 1}`, name: `Speaker ${i + 1}` })),
  };
}

export function fmtTime(sec = 0) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export function transcriptToText(segments = [], speakers = []) {
  const name = (id) => speakers.find((s) => s.id === id)?.name || id;
  return segments.map((s) => `[${fmtTime(s.start)}] ${name(s.speaker)}: ${s.text}`).join('\n');
}

// Join consecutive lines from the same speaker (after speakers were assigned per sentence)
export function mergeAdjacent(segments = [], { gapSec = 2, maxChars = 320 } = {}) {
  const out = [];
  for (const seg of segments) {
    const last = out[out.length - 1];
    if (last && last.speaker === seg.speaker && seg.start - last.end <= gapSec && last.text.length + seg.text.length <= maxChars) {
      last.text = `${last.text} ${seg.text}`;
      last.end = seg.end;
    } else out.push({ ...seg });
  }
  return out;
}
