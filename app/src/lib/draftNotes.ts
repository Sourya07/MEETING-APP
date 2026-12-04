// Offline draft notes, made on the phone with no network and no AI model.
// Pulls commitments, deadlines, decisions, questions and risks out of the transcript with patterns
// (English, Hindi, Hinglish), and picks the most informative sentences. When the phone is back online
// the recording syncs and Claude's full, personal notes replace this draft automatically.
import type { ActionItem, Notes, Segment, Session, Speaker } from './types';
import { templateById } from './templates';
import { fmtTs } from './format';

const COMMIT = /\b(i'?ll|i will|we'?ll|we will|let me|i'?m going to|i am going to|going to|need to|needs to|have to|has to|must|should|will send|will share|follow(?:\s|-)?up|schedule|set up|book|send|share|prepare|confirm|check)\b|(kar dunga|kar dungi|kar denge|bhej dunga|bhej dungi|bhej denge|karenge|dekh lenge|dekh leta|karna hai|bhejna hai|bata dunga|confirm kar|करूंगा|करूँगा|करेंगे|भेज दूंगा|भेजूंगा|भेज देंगे|करना है|बता दूंगा)/i;
const DECIDE = /\b(let'?s go with|let'?s do (?:it|that|this)|we agreed|agreed (?:on|to|that)|we decided|decided to|we'?ll go with|go ahead with|that'?s final|it'?s a deal|deal done|confirmed that)\b|(tay hua|tay raha|final hai|pakka hai|done hai|तय हुआ|पक्का)/i;
const NEGATED = /\b(not|n't|never|only if|unless|if)\b|(nahi|नहीं)/i;
const MINE = /(^|[.!?,]\s*)(i'?ll|i will|let me|i'?m going to|i am going to)\b|\b(main|mai)\b.*\b(dunga|dungi|karunga|karungi|bhejunga|bhejungi)\b|मैं/i;
const INTERJECTION = /^\s*((perfect|great|sure|okay|ok|yes|yeah|right|cool|fine|theek hai|thik hai|accha|achha|haan|ji)[.,!]?\s+)+/i;
const DAY_EN: Record<string, string> = { aaj: 'Today', 'आज': 'Today', kal: 'Tomorrow', 'कल': 'Tomorrow', parso: 'Day after tomorrow', 'परसों': 'Day after tomorrow', 'agle hafte': 'Next week', 'अगले हफ्ते': 'Next week', somvaar: 'Monday', 'सोमवार': 'Monday', mangalvaar: 'Tuesday', 'मंगलवार': 'Tuesday', budhvaar: 'Wednesday', 'बुधवार': 'Wednesday', guruvaar: 'Thursday', 'गुरुवार': 'Thursday', shukravaar: 'Friday', 'शुक्रवार': 'Friday', shanivaar: 'Saturday', 'शनिवार': 'Saturday', ravivaar: 'Sunday', 'रविवार': 'Sunday' };
const RISK = /\b(risk|concern|worried|issue|problem|blocker|blocked|delay|delayed|budget|expensive|can'?t|cannot|won'?t|not sure|unclear|depends)\b|(dikkat|problem hai|mushkil|tension|दिक्कत|समस्या|मुश्किल)/i;
const DUE = /\b(today|tonight|tomorrow|eod|end of (?:the )?(?:day|week|month)|this week|next week|next month|monday|tuesday|wednesday|thursday|friday|saturday|sunday|by \d{1,2}(?:st|nd|rd|th)?(?: \w+)?|in \d+ (?:days?|weeks?))\b|(aaj|kal|parso|agle hafte|somvaar|mangalvaar|budhvaar|guruvaar|shukravaar|shanivaar|ravivaar|आज|कल|परसों|अगले हफ्ते|सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|रविवार)/i;
const URGENT = /\b(today|tonight|tomorrow|eod|asap|urgent|right away)\b|(aaj|kal|turant|आज|कल|तुरंत)/i;
const NUMBERISH = /(\d|₹|\$|€|%|lakh|crore|percent|hazaar|लाख|करोड़)/i;

const STOP = new Set(('a an the and or but if so to of in on at for with from by as is are was were be been being it its this that these those i you he she we they me my your our their them us do does did have has had will would can could should not no yes ok okay yeah just like really very also then than there here what which who how when where why all any some more most about into over after before up down out off again only own same too s t don now get got go going one two let well know think right sure thing things time want need make lot kind sort mean say said see look '
  + 'hai hain tha thi the ho hum main mai aap tum ye yeh wo woh ki ka ke ko se par mein me bhi to na nahi haan ji kya kaise kab kyun aur ya bas abhi phir toh wala wali karo kar raha rahi rahe hoga hogi').split(' '));

const words = (t: string) => (t.toLowerCase().match(/[\p{L}\p{M}][\p{L}\p{M}'’-]*/gu) || []).filter((w) => w.length > 2 && !STOP.has(w));
const clean = (t: string) => t.replace(INTERJECTION, '').replace(/^\s*(so|and|but|um|uh|well|toh)[,\s]+/i, '').trim() || t.trim();
const cap = (t: string) => (t ? t[0].toUpperCase() + t.slice(1) : t);
const short = (t: string, n = 160) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);

export function buildDraftNotes(segs: Segment[], speakers: Speaker[], o: { template?: string; createdAt: string; durationMs: number; untranscribedMs?: number; myName?: string }): Notes {
  const name = (id: string) => speakers.find((s) => s.id === id)?.name || 'Speaker';
  const lines = segs.filter((s) => s.text.trim().length > 1);

  // most informative sentences: frequent meaningful words across the meeting, boosted for numbers/dates/decisions
  const freq = new Map<string, number>();
  for (const l of lines) for (const w of new Set(words(l.text))) freq.set(w, (freq.get(w) || 0) + 1);
  const score = (t: string) => {
    const ws = words(t);
    if (ws.length < 4) return 0;
    let s = ws.reduce((a, w) => a + Math.log(1 + (freq.get(w) || 0)), 0) / Math.sqrt(ws.length);
    if (NUMBERISH.test(t)) s *= 1.4;
    if (DECIDE.test(t) || COMMIT.test(t)) s *= 1.3;
    return s;
  };
  const ranked = [...lines].map((l) => ({ l, s: score(l.text) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);

  const actionItems: ActionItem[] = [];
  const seen = new Set<string>();
  for (const l of lines) {
    if (!COMMIT.test(l.text) || l.text.trim().endsWith('?') || words(l.text).length < 3) continue;
    const key = words(l.text).slice(0, 6).join(' ');
    if (seen.has(key)) continue;
    seen.add(key);
    const raw = l.text.match(DUE)?.[0] || '';
    const due = DAY_EN[raw.toLowerCase()] || raw;
    const mine = MINE.test(l.text);
    actionItems.push({
      id: `ai_${actionItems.length}`,
      task: short(cap(clean(l.text)), 140),
      owner: mine ? name(l.speaker) : 'Unassigned',
      due: due ? cap(due) : '',
      priority: URGENT.test(l.text) ? 'high' : due ? 'medium' : 'low',
      done: false,
    });
    if (actionItems.length >= 8) break;
  }

  const decisions = lines.filter((l) => DECIDE.test(l.text) && !l.text.trim().endsWith('?') && !(NEGATED.test(l.text) && !/let'?s go with|we agreed|tay hua/i.test(l.text))).slice(0, 5).map((l) => ({ text: short(cap(clean(l.text))), decidedBy: name(l.speaker) }));

  const qa = lines
    .map((l, i) => ({ l, i }))
    .filter(({ l }) => /\?\s*$/.test(l.text) && words(l.text).length >= 2)
    .slice(0, 6)
    .map(({ l, i }) => {
      const next = lines.slice(i + 1, i + 3).find((x) => !/\?\s*$/.test(x.text));
      return { question: short(l.text.trim()), askedBy: name(l.speaker), answer: next ? short(next.text.trim()) : 'Not answered yet', answeredBy: next ? name(next.speaker) : '', time: l.start };
    });

  const risks = lines.filter((l) => RISK.test(l.text)).slice(0, 4).map((l) => short(cap(clean(l.text))));
  const unanswered = qa.filter((q) => q.answer === 'Not answered yet').map((q) => q.question);

  const highlights = ranked.slice(0, 3).sort((a, b) => a.l.start - b.l.start).map(({ l }) => ({
    text: short(cap(clean(l.text))), time: l.start, importance: (DECIDE.test(l.text) || NUMBERISH.test(l.text) ? 'high' : 'normal') as 'high' | 'normal',
  }));
  const keyPoints = ranked.slice(3, 8).sort((a, b) => a.l.start - b.l.start).map(({ l }) => `${short(cap(clean(l.text)))} (${fmtTs(l.start)})`);

  // topics: acronyms people use (SSO, CRM, API) first, then words that keep coming back
  const acronyms = new Map<string, number>();
  for (const l of lines) for (const a of l.text.match(/\b[A-Z][A-Z0-9]{1,5}\b/g) || []) if (!['I', 'IT', 'OK', 'AM', 'PM'].includes(a)) acronyms.set(a, (acronyms.get(a) || 0) + 1);
  const topics = [
    ...[...acronyms.entries()].sort((a, b) => b[1] - a[1]).map(([a]) => a),
    ...[...freq.entries()].filter(([w, n]) => n >= 2 && w.length >= 4 && !/['’]/.test(w)).sort((a, b) => b[1] - a[1]).map(([w]) => cap(w)),
  ].filter((t, i, arr) => arr.findIndex((x) => x.toLowerCase() === t.toLowerCase()) === i).slice(0, 4);
  const tpl = templateById(o.template);
  const day = new Date(o.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const mins = Math.max(1, Math.round(o.durationMs / 60000));
  const gap = o.untranscribedMs && o.untranscribedMs > 3000 ? ` About ${Math.ceil(o.untranscribedMs / 60000)} min of audio is still waiting to be transcribed.` : '';
  const title = `${tpl.label} · ${day}${topics[0] ? ` – ${topics[0]}` : ''}`;
  const tldr = lines.length
    ? `Offline draft of a ${mins}-min ${tpl.label.toLowerCase()}: ${actionItems.length} possible action item${actionItems.length === 1 ? '' : 's'}, ${decisions.length} decision${decisions.length === 1 ? '' : 's'}, ${qa.length} question${qa.length === 1 ? '' : 's'}.${gap} Full notes arrive when you're back online.`
    : `Recorded ${mins} min offline.${gap || ' The transcript will be made when you are back online.'}`;

  return {
    title,
    tldr,
    spokenRecap: '',
    highlights,
    keyPoints,
    decisions,
    actionItems,
    qa,
    openQuestions: [...risks, ...unanswered].slice(0, 6),
    topics,
    sentiment: { label: 'neutral', score: 50, note: 'Sentiment comes with the full notes.' },
    speakers,
    followUpEmail: {
      subject: `Follow-up: ${title}`,
      body: `Hi,\n\nThanks for the time today. Quick recap of next steps:\n${actionItems.map((a) => `• ${a.task}${a.due ? ` (${a.due})` : ''}`).join('\n') || '• (to follow)'}\n\nBest,\n${o.myName || ''}`.trimEnd(),
    },
  };
}

/** A local Session holding the draft, so the normal meeting screen can open it offline. */
export function draftSession(localId: string, segs: Segment[], o: { template: string; title?: string; createdAt: string; durationMs: number; untranscribedMs?: number; myName?: string; isPrivate?: boolean }): Session {
  const order = [...new Set(segs.map((s) => s.speaker))];
  const speakers: Speaker[] = order.map((_, i) => ({ id: `S${i + 1}`, name: `Speaker ${i + 1}` }));
  const map = Object.fromEntries(order.map((sp, i) => [sp, `S${i + 1}`]));
  const transcript = segs.map((s, i) => ({ ...s, id: `seg_${i}`, speaker: map[s.speaker] }));
  const notes = buildDraftNotes(transcript, speakers, o);
  return {
    id: localId, title: notes.title, template: o.template, status: 'ready', createdAt: o.createdAt, durationMs: o.durationMs,
    liveTranscript: [], transcript, speakers, notes, shareUrl: '', draft: true, private: o.isPrivate,
  };
}
