// Personal data (PII) in meeting transcripts – layer 1: deterministic detection + masking.
// Runs on every transcript line BEFORE it is stored or sent to any AI, so a full Aadhaar / card / OTP never
// reaches disk, Claude, a share link or Slack. Only masked values (last 4 digits) are kept.
//
// Speech comes out as words ("nau aath saat…", "double five") and numbers get split across lines, so text is first
// normalised: spoken digits (English, Hindi, Hinglish, Devanagari) become digits, and runs of digits are joined.
// Checksums (Verhoeff for Aadhaar, Luhn for cards) keep random numbers from being flagged.
// Layer 2 (claude.js → judgePrivacy) decides context: whose data, who asked, was it needed.

const WORD_DIGIT = {
  zero: 0, oh: 0, shunya: 0, sunya: 0, 'शून्य': 0,
  one: 1, ek: 1, 'एक': 1,
  two: 2, do: 2, 'दो': 2,
  three: 3, teen: 3, tin: 3, 'तीन': 3,
  four: 4, char: 4, chaar: 4, 'चार': 4,
  five: 5, paanch: 5, panch: 5, paach: 5, 'पांच': 5, 'पाँच': 5,
  six: 6, chhe: 6, che: 6, chhah: 6, 'छह': 6, 'छः': 6, 'छे': 6,
  seven: 7, saat: 7, sat: 7, 'सात': 7,
  eight: 8, aath: 8, ath: 8, 'आठ': 8,
  nine: 9, nau: 9, no: 9, 'नौ': 9,
};
const REPEAT = { double: 2, triple: 3, 'डबल': 2, 'ट्रिपल': 3 };
const DEVANAGARI = '०१२३४५६७८९';

/** Tokens with their character spans, digits normalised (Devanagari → ASCII). */
function tokenize(text) {
  const out = [];
  const re = /[\p{L}\p{M}]+|\d+|[^\s\p{L}\p{M}\d]/gu;
  let m;
  while ((m = re.exec(text))) {
    const raw = m[0];
    const t = raw.replace(/[०-९]/g, (d) => String(DEVANAGARI.indexOf(d)));
    out.push({ raw, t, lower: t.toLowerCase(), start: m.index, end: m.index + raw.length });
  }
  return out;
}

/**
 * Find digit runs: consecutive digit groups / spoken digits ("98765 43210", "nau aath saat…", "double five").
 * Spoken words count only inside runs of 4+ digits, so a lone "do" or "one" is never a number.
 * Returns [{ digits, start, end }] with character spans in the original text.
 */
function digitRuns(text) {
  const toks = tokenize(text);
  const runs = [];
  let cur = null;
  const close = () => { if (cur && cur.digits.length >= 3) runs.push(cur); cur = null; };
  for (let i = 0; i < toks.length; i++) {
    const k = toks[i];
    let d = null;
    if (/^\d+$/.test(k.t)) d = k.t;
    else if (k.lower in WORD_DIGIT) d = String(WORD_DIGIT[k.lower]);
    else if (k.lower in REPEAT && toks[i + 1]) {
      const n = toks[i + 1];
      const nd = /^\d$/.test(n.t) ? n.t : n.lower in WORD_DIGIT ? String(WORD_DIGIT[n.lower]) : null;
      if (nd) { d = nd.repeat(REPEAT[k.lower]); i++; k.end = n.end; }
    }
    if (d !== null) {
      const spoken = !/^\d+$/.test(k.t);
      if (!cur) cur = { digits: '', start: k.start, end: k.end, spoken: 0 };
      cur.digits += d; cur.end = k.end; cur.spoken += spoken ? 1 : 0;
    } else if (cur && (k.t === '-' || k.t === '.' || k.t === ',') && /^\d/.test(toks[i + 1]?.t || '')) {
      // "98765-43210" – keep going
    } else close();
  }
  close();
  // a run made only of spoken words needs at least 4 of them ("do teen" is just words)
  return runs.filter((r) => r.spoken === 0 || r.digits.length >= 4);
}

function verhoeff(num) {
  const d = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
  const p = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,7,6,8,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
  let c = 0;
  [...num].reverse().forEach((ch, i) => { c = d[c][p[i % 8][Number(ch)]]; });
  return c === 0;
}
function luhn(num) {
  let sum = 0;
  [...num].reverse().forEach((ch, i) => { let v = Number(ch); if (i % 2) { v *= 2; if (v > 9) v -= 9; } sum += v; });
  return sum % 10 === 0;
}

export const SEVERITY = { critical: 4, high: 3, medium: 2, low: 1 };
export const PII_LABEL = {
  aadhaar: 'Aadhaar number', card: 'Card number', cvv: 'CVV', otp: 'OTP', pin: 'PIN', password: 'Password',
  pan: 'PAN', bank_account: 'Bank account number', ifsc: 'IFSC code', passport: 'Passport number',
  phone: 'Phone number', email: 'Email address', upi: 'UPI ID', dob: 'Date of birth',
};
const SEV = { otp: 'critical', pin: 'critical', cvv: 'critical', password: 'critical', card: 'critical', aadhaar: 'high', pan: 'high', bank_account: 'high', passport: 'high', ifsc: 'medium', phone: 'medium', email: 'medium', upi: 'medium', dob: 'medium' };

const near = (text, re) => re.test(text);
const KW = {
  otp: /\b(otp|o\.t\.p|one[- ]time password|ओटीपी)\b/i,
  pin: /\b(pin|m-?pin|atm pin|पिन)\b/i,
  cvv: /\b(cvv|cvc|card verification|सीवीवी)\b/i,
  password: /\b(password|passcode|पासवर्ड)\b/i,
  account: /\b(account|a\/c|acct|khata|खाता|अकाउंट)\b/i,
  aadhaar: /\b(aadhaar|aadhar|adhar|uid|आधार)\b/i,
  card: /\b(card|कार्ड)\b/i,
  passport: /\b(passport|पासपोर्ट)\b/i,
  dob: /\b(date of birth|dob|birth ?date|janm|जन्म)\b/i,
  ask: /\b(kya hai|chahiye|batana|bata(o|iye|do|dijiye)?|bolo|boliye|share|tell|send|bhej(o|iye|do)?|de do|dijiye|read (it )?out|what is|what's|confirm|बताइए|बताओ|बता दो|भेजो|दीजिए)\b/i,
};
const mask = (digits) => `${'•'.repeat(Math.max(0, Math.min(8, digits.length - 4)))}${digits.slice(-4)}`;
const groupMask = (type, digits) => (type === 'aadhaar' ? `XXXX XXXX ${digits.slice(-4)}` : type === 'card' ? `XXXX XXXX XXXX ${digits.slice(-4)}` : type === 'otp' || type === 'pin' || type === 'cvv' ? '•'.repeat(digits.length) : mask(digits));

/**
 * Detect PII in one line. Returns { text: masked text, hits: [{ type, severity, masked, requested? }] }.
 * context: the previous line's text (an OTP is often read out right after "OTP batao").
 */
export function scanLine(text, context = '') {
  if (!text) return { text, hits: [] };
  const hits = [];
  const repl = []; // [start, end, replacement]
  const around = `${context} ${text}`;
  // a secret (OTP/PIN/CVV) keyword counts if it's in this line, or the previous line ASKED for it and this line
  // isn't about money / time ("premium 25000 per year" right after "OTP batao" is not an OTP)
  const MONEY = /\b(rs\.?|rupees?|rupaye|₹|inr|premium|lakh|crore|hazaar|thousand|per|year|years|saal|month|mahine|emi|%|percent)\b/i;
  const secret = (re) => near(text, re) || (near(context, re) && near(context, KW.ask) && !MONEY.test(text));
  for (const r of digitRuns(text)) {
    const n = r.digits;
    let type = null;
    if (n.length === 12 && /^[2-9]/.test(n) && verhoeff(n)) type = 'aadhaar';
    else if (n.length === 12 && near(around, KW.aadhaar)) type = 'aadhaar';
    else if (n.length >= 9 && n.length <= 18 && near(text, KW.account) && !near(text, KW.card)) type = 'bank_account';
    else if (n.length >= 13 && n.length <= 19 && luhn(n) && /^[3-6]/.test(n)) type = 'card';
    else if (n.length >= 4 && n.length <= 8 && secret(KW.otp)) type = 'otp';
    else if (n.length === 3 && secret(KW.cvv)) type = 'cvv';
    else if (n.length >= 4 && n.length <= 6 && secret(KW.pin)) type = 'pin';
    else if (/^(91)?[6-9]\d{9}$/.test(n)) type = 'phone';
    else if (n.length >= 9 && n.length <= 18 && near(around, KW.account)) type = 'bank_account';
    else if (n.length >= 13 && n.length <= 19 && near(around, KW.card)) type = 'card';
    if (!type) continue;
    const masked = groupMask(type, type === 'phone' ? n.slice(-10) : n);
    hits.push({ type, severity: SEV[type], masked });
    repl.push([r.start, r.end, `[${PII_LABEL[type]} ${masked}]`]);
  }
  const patterns = [
    ['pan', /\b([A-Z]{5}\s?\d{4}\s?[A-Z])\b/gi, (v) => /[A-Z]{3}[PCHFATBLJG][A-Z]\d{4}[A-Z]/i.test(v.replace(/\s/g, ''))],
    ['ifsc', /\b([A-Z]{4}0[A-Z0-9]{6})\b/gi, () => true],
    ['passport', /\b([A-PR-WY][1-9]\d\s?\d{4}[1-9])\b/gi, () => near(around, KW.passport)],
    ['email', /\b([\w.+-]+@[\w-]+\.[\w.-]+)\b/g, () => true],
    ['upi', /\b([\w.-]{2,}@(ok\w+|ybl|ibl|axl|paytm|upi|apl|ptyes|ptsbi|ptaxis|pthdfc|icici|sbi|hdfcbank|axisbank|kotak|yesbank|airtel|jio|fbl|idfcbank))\b/gi, () => true],
    ['dob', /\b(\d{1,2}[/.-]\d{1,2}[/.-](19|20)\d{2})\b/g, () => near(around, KW.dob)],
  ];
  for (const [type, re, ok] of patterns) {
    let m;
    while ((m = re.exec(text))) {
      if (!ok(m[1]) || repl.some(([s, e]) => m.index < e && m.index + m[0].length > s)) continue;
      const v = m[1].replace(/\s/g, '');
      const masked = type === 'email' || type === 'upi' ? `${v[0]}•••@${v.split('@')[1]}` : type === 'dob' ? '••/••/' + v.slice(-4) : `${'•'.repeat(Math.max(0, v.length - 4))}${v.slice(-4)}`;
      hits.push({ type, severity: SEV[type], masked });
      repl.push([m.index, m.index + m[0].length, `[${PII_LABEL[type]} ${masked}]`]);
    }
  }
  // asking for a secret, even without a number in the line – a red flag on its own
  for (const t of ['otp', 'pin', 'cvv', 'password']) {
    if (near(text, KW[t]) && near(text, KW.ask) && !hits.some((h) => h.type === t)) hits.push({ type: t, severity: 'critical', masked: '', requested: true });
  }
  let out = text;
  for (const [s, e, r] of repl.sort((a, b) => b[0] - a[0])) out = out.slice(0, s) + r + out.slice(e);
  return { text: out, hits };
}

/**
 * Mask a list of transcript lines (in order). Also catches a number split across two lines by scanning each line
 * joined with the next one. Returns { segments (masked), hits: [{ lineId, start, speaker, type, severity, masked, requested? }] }.
 */
export function maskSegments(segments = []) {
  const hits = [];
  const out = segments.map((g) => ({ ...g }));
  for (let i = 0; i < out.length; i++) {
    const g = out[i];
    const prev = out[i - 1]?.text || '';
    const r = scanLine(g.text, prev);
    g.text = r.text;
    if (g.translation) g.translation = scanLine(g.translation, prev).text;
    for (const h of r.hits) hits.push({ lineId: g.id, start: g.start, speaker: g.speaker, ...h });
    // number split across this line and the next ("…9876" / "5432 1098…")
    const next = out[i + 1];
    if (next && /[\d०-९]\s*$|\b(zero|one|two|three|four|five|six|seven|eight|nine|ek|do|teen|char|chaar|paanch|chhe|saat|aath|nau)\s*$/i.test(g.text)) {
      const joined = scanLine(`${g.text} ${next.text}`, prev);
      const fresh = joined.hits.filter((h) => !r.hits.some((x) => x.type === h.type) && h.masked);
      if (fresh.length) {
        next.text = scanLine(next.text, g.text).text;
        // mask the tail digits of this line and the head of the next: simplest safe option is to blank both number parts
        g.text = g.text.replace(/[\d०-९][\d०-९\s-]*$/, '••••');
        next.text = next.text.replace(/^[\s\d०-९-]+/, '•••• ');
        for (const h of fresh) hits.push({ lineId: next.id, start: next.start, speaker: next.speaker, ...h, split: true });
      }
    }
  }
  return { segments: out, hits };
}

export const piiMaskingOn = () => process.env.PII_MASKING !== '0';

/** Mask every string inside notes / recap objects (titles, bullets, quotes…). */
export function maskDeep(v) {
  if (typeof v === 'string') return scanLine(v).text;
  if (Array.isArray(v)) return v.map(maskDeep);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskDeep(x)]));
  return v;
}

/** Counts per verdict for the meeting list badge. */
export function privacySummary(p) {
  if (!p) return null;
  if (p.status !== 'ready') return { status: p.status };
  return { status: 'ready', violations: p.counts?.violation || 0, risky: p.counts?.risky || 0, total: p.findings?.length || 0 };
}
