// Languages Vinxa supports (MVP). The user picks one for their notes ("notes") and up to two more that are
// spoken in their meetings ("spoken"). Sent with every new session so the server can steer transcription and
// write notes, recap, translations and Ask answers in the notes language.
export type LangCode = 'en' | 'hi' | 'de' | 'es' | 'hinglish';

export const LANGUAGES: { code: LangCode; label: string; native: string; flag: string; sample: string }[] = [
  { code: 'en', label: 'English', native: 'English', flag: '🇬🇧', sample: 'Send the quote by Friday.' },
  { code: 'hi', label: 'Hindi', native: 'हिन्दी', flag: '🇮🇳', sample: 'शुक्रवार तक कोटेशन भेज दीजिए।' },
  { code: 'de', label: 'German', native: 'Deutsch', flag: '🇩🇪', sample: 'Schick das Angebot bis Freitag.' },
  { code: 'es', label: 'Spanish', native: 'Español', flag: '🇪🇸', sample: 'Envía la cotización el viernes.' },
  { code: 'hinglish', label: 'Hinglish', native: 'Hinglish', flag: '🗣️', sample: 'Friday tak quote bhej dena.' },
];

/** notesOnly: the notes language isn't spoken in meetings; then `spoken` lists every spoken language (up to 3). */
export type LanguagePrefs = { notes: LangCode; spoken: LangCode[]; notesOnly?: boolean };

/** Languages actually spoken in meetings (steer transcription with these, not the notes language). */
export const spokenLangs = (l?: LanguagePrefs | null): LangCode[] => (!l ? [] : l.notesOnly ? l.spoken : [l.notes, ...l.spoken]);
export const MAX_EXTRA_LANGUAGES = 2;
export const MAX_LANGUAGES = 3;

export const langLabel = (c?: string) => LANGUAGES.find((l) => l.code === c)?.label || 'English';
