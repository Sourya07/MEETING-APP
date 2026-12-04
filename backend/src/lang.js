// Languages a user can pick in the app (MVP): notes language + up to 2 others spoken in their meetings.
export const LANGS = {
  en: { name: 'English', iso3: ['eng'], whisper: 'en', prompt: "Okay, I'll send the quote by Friday." },
  hi: { name: 'Hindi', write: 'Hindi in Devanagari script', iso3: ['hin'], whisper: 'hi', prompt: 'ठीक है, मैं शुक्रवार तक कोटेशन भेज दूंगा।' },
  de: { name: 'German', iso3: ['deu'], whisper: 'de', prompt: 'Gut, ich schicke das Angebot bis Freitag.' },
  es: { name: 'Spanish', iso3: ['spa'], whisper: 'es', prompt: 'Vale, te envío la cotización el viernes.' },
  hinglish: {
    name: 'Hinglish',
    write: 'Hinglish – natural Hindi-English mix written entirely in Roman (Latin) script, the way Indians text, e.g. "Raj Thursday tak quote bhej dega, SSO date bhi confirm karega"',
    iso3: ['hin', 'eng'], whisper: 'hi', prompt: 'Main Thursday tak quote भेज दूंगा, theek hai?',
  },
};

/**
 * Validate what the app sent. Returns { notes, spoken, notesOnly? } or null.
 * Normally the notes language is also spoken and `spoken` holds up to 2 extra ones.
 * notesOnly: the notes language is NOT spoken in the meeting (e.g. speak Hindi + English, notes in German):
 * then `spoken` holds all spoken languages (up to 3) and the notes language is not used to steer transcription.
 */
export function cleanLanguages(l) {
  if (!l || !LANGS[l.notes]) return null;
  const notesOnly = !!l.notesOnly;
  const spoken = [...new Set((Array.isArray(l.spoken) ? l.spoken : []).filter((c) => LANGS[c] && c !== l.notes))].slice(0, notesOnly ? 3 : 2);
  return notesOnly && spoken.length ? { notes: l.notes, spoken, notesOnly: true } : { notes: l.notes, spoken: spoken.slice(0, 2) };
}

/** Languages actually spoken in the meeting (used to steer transcription). */
export const meetingLangs = (l) => (!l ? [] : l.notesOnly ? l.spoken : [l.notes, ...l.spoken]);

/** Same meeting, notes written in `code` instead. */
export function withNotesLanguage(l, code) {
  const spoken = meetingLangs(l);
  if (!spoken.length) return { notes: code, spoken: [] };
  return spoken.includes(code)
    ? { notes: code, spoken: spoken.filter((c) => c !== code) }
    : { notes: code, spoken, notesOnly: true };
}

/** How Claude should write in the notes language. */
export function writeIn(l) {
  const code = l?.notes || process.env.NOTES_LANGUAGE_CODE;
  const L = LANGS[code];
  return L ? L.write || L.name : process.env.NOTES_LANGUAGE || 'English';
}
export const notesLangName = (l) => LANGS[l?.notes]?.name || process.env.NOTES_LANGUAGE || 'English';

/** STT hints: a forced language only when the meeting has exactly one, plus a whisper prompt in those languages. */
export function sttHints(l) {
  const codes = meetingLangs(l);
  if (!codes.length) return {};
  const iso = [...new Set(codes.flatMap((c) => LANGS[c].iso3))];
  const wl = [...new Set(codes.map((c) => LANGS[c].whisper))];
  return {
    scribeLanguage: iso.length === 1 ? iso[0] : undefined,
    whisperLanguage: wl.length === 1 && iso.length === 1 ? wl[0] : 'auto',
    prompt: `Meeting in ${codes.map((c) => LANGS[c].name).join(', ')}. ${codes.map((c) => LANGS[c].prompt).join(' ')}`,
  };
}
