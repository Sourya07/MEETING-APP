// Claude (Opus 5.5 by default): meeting notes via structured outputs (JSON schema) + "Ask Vinxa" Q&A
import Anthropic from '@anthropic-ai/sdk';
import { transcriptToText } from './segments.js';
import { writeIn, notesLangName } from './lang.js';

export const model = () => process.env.ANTHROPIC_MODEL || 'claude-opus-5-5';
// Opus 5.x always thinks (adaptive); `effort` sets how hard. Notes = quality, Ask = snappy.
const supportsEffort = () => !/haiku-4|sonnet-4|opus-4-[0-4]|claude-3/.test(model());
const effort = (kind) => (kind === 'notes' ? process.env.ANTHROPIC_EFFORT_NOTES || 'medium' : process.env.ANTHROPIC_EFFORT_ASK || 'low');
let client;
const anthropic = () => (client ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY }));
export const claudeEnabled = () => Boolean(process.env.ANTHROPIC_API_KEY) && process.env.DEMO_MODE !== '1';

const str = { type: 'string' };
// Structured outputs need additionalProperties:false on every object
function strict(schema) {
  if (Array.isArray(schema)) return schema.map(strict);
  if (!schema || typeof schema !== 'object') return schema;
  const out = Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, strict(v)]));
  if (out.type === 'object') out.additionalProperties = false;
  return out;
}
const NOTES_SCHEMA = {
  schema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Short, specific meeting title (max 7 words), e.g. "Acme renewal – pricing & rollout".' },
      tldr: { type: 'string', description: 'One or two sentence summary a busy sales lead can read in 5 seconds.' },
      spokenRecap: { type: 'string', description: 'A natural 60–100 word recap meant to be read aloud by a text-to-speech voice. No bullet points, no markdown, no timestamps.' },
      highlights: {
        type: 'array', description: 'The 3–6 most important moments, ranked by importance.',
        items: { type: 'object', properties: { text: str, time: { type: 'number', description: 'Seconds from start when it happened, if known' }, importance: { type: 'string', enum: ['critical', 'high', 'normal'] } }, required: ['text', 'importance'] },
      },
      keyPoints: { type: 'array', items: str, description: 'Supporting discussion points, concise.' },
      decisions: { type: 'array', items: { type: 'object', properties: { text: str, decidedBy: str }, required: ['text'] } },
      actionItems: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            task: { type: 'string', description: 'Starts with a verb.' },
            owner: { type: 'string', description: 'Person or speaker name responsible, or "Unassigned".' },
            due: { type: 'string', description: 'Due date/time as said in the meeting, e.g. "Friday", or empty string.' },
            priority: { type: 'string', enum: ['high', 'medium', 'low'] },
          },
          required: ['task', 'owner', 'priority'],
        },
      },
      qa: {
        type: 'array', description: 'Important questions asked in the meeting and how they were answered.',
        items: { type: 'object', properties: { question: str, askedBy: str, answer: { type: 'string', description: 'The answer given, or "Not answered yet".' }, answeredBy: str, time: { type: 'number' } }, required: ['question', 'answer'] },
      },
      openQuestions: { type: 'array', items: str, description: 'Risks, objections, blockers or unresolved questions.' },
      topics: { type: 'array', items: str, description: '2–5 short topic tags.' },
      sentiment: {
        type: 'object',
        properties: { label: { type: 'string', enum: ['positive', 'neutral', 'mixed', 'negative'] }, score: { type: 'number', description: '0–100, how well it went' }, note: str },
        required: ['label', 'score', 'note'],
      },
      speakers: {
        type: 'array', description: 'One entry per speaker id in the transcript. Use real names if they were mentioned, otherwise keep "Speaker N".',
        items: { type: 'object', properties: { id: str, name: str, role: { type: 'string', description: 'e.g. "Customer – VP Ops", "Sales lead"' } }, required: ['id', 'name'] },
      },
      followUpEmail: { type: 'object', properties: { subject: str, body: str }, required: ['subject', 'body'] },
      forYou: {
        type: 'object',
        description: 'Written for the person who recorded the meeting (see <me>), in second person ("you").',
        properties: {
          youAre: { type: 'string', description: 'Speaker id of the person recording, if you can tell (they introduce themselves, are addressed by their name, or their role matches who is speaking). Otherwise an empty string.' },
          myActionItems: {
            type: 'array', description: 'Only the tasks the person recording owns, or must chase. Empty if none.',
            items: { type: 'object', properties: { task: { type: 'string', description: 'Starts with a verb.' }, due: str, priority: { type: 'string', enum: ['high', 'medium', 'low'] } }, required: ['task', 'due', 'priority'] },
          },
          sinceLastTime: { type: 'string', description: 'If an <earlier> meeting is clearly about the same customer, deal or topic: 1-2 sentences on what changed since then. Otherwise an empty string.' },
          earlierFollowUps: {
            type: 'array', description: 'Action items from related <earlier> meetings, and whether this meeting shows them done, still open or changed. Empty if no related earlier meeting.',
            items: { type: 'object', properties: { task: str, status: { type: 'string', enum: ['done', 'still_open', 'changed'] }, note: str }, required: ['task', 'status', 'note'] },
          },
          prepForNext: { type: 'array', items: str, description: '2-4 concrete things the person recording should prepare before the next conversation.' },
          tip: { type: 'string', description: 'One short, practical, kind tip for the person recording based on how this meeting went (e.g. a question worth asking next time). Empty string if nothing useful.' },
        },
        required: ['youAre', 'myActionItems', 'sinceLastTime', 'earlierFollowUps', 'prepForNext', 'tip'],
      },
    },
    required: ['title', 'tldr', 'spokenRecap', 'highlights', 'keyPoints', 'decisions', 'actionItems', 'qa', 'openQuestions', 'topics', 'sentiment', 'speakers', 'followUpEmail', 'forYou'],
  },
};
const NOTES_FORMAT = { type: 'json_schema', schema: strict(NOTES_SCHEMA.schema) };

const SYSTEM = (languages) => `You are Vinxa, an elite meeting-notes assistant for sales and customer teams.
You receive a diarized transcript ("[m:ss] Speaker: text"). Produce crisp, factual notes.
Rules:
- Only use facts from the transcript. Never invent names, numbers or dates.
- Prefer specifics (numbers, dates, product names) over vague summaries.
- Action items must be concrete and start with a verb. Infer the owner from context ("I'll send…" => that speaker).
- If a speaker introduces themselves or is addressed by name, use that name in speakers[].
- Keep everything skimmable. No filler.
- The transcript may be in Hindi (Devanagari), English, German or Hinglish (mixed). Understand all of it.
- Write EVERY text field (title, tldr, spokenRecap, highlights, points, decisions, action items, Q&A, email…) in ${writeIn(languages)}. Keep names, product names and numbers as they are. Enum fields (importance, priority, sentiment label) stay in English.
- spokenRecap will be read aloud by a voice, so write it naturally in that language.
- forYou is personal: written to the person who recorded (given in <me>). Sign the follow-up email with their name if known.
- Only link to an <earlier> meeting when it is clearly the same customer, deal or topic; otherwise leave sinceLastTime empty and earlierFollowUps empty. Never invent progress.`;

/** The person recording + their related earlier meetings, as prompt blocks. */
function personalBlock(me, earlier = []) {
  const who = me?.name || me?.role ? `<me>\nName: ${me.name || 'unknown'}${me.role ? `\nRole: ${me.role}` : ''}\n</me>\n\n` : '';
  const past = earlier.length
    ? `<earlier>\n${earlier.map((x) => `<meeting date="${x.date}" title="${String(x.title).replace(/"/g, "'")}">\nSummary: ${x.tldr}\nAction items: ${x.actionItems.map((a) => `${a.done ? '[DONE] ' : ''}${a.task} (owner: ${a.owner}${a.due ? `, due ${a.due}` : ''})`).join(' | ') || 'none'}\n</meeting>`).join('\n')}\n</earlier>\n\n`
    : '';
  return who + past;
}

export async function generateNotes({ segments, speakers, context = '', languages, me, earlier }) {
  const transcript = transcriptToText(segments, speakers);
  if (!transcript.trim()) return emptyNotes(speakers);

  const msg = await anthropic().messages.create({
    model: model(),
    max_tokens: 16000, // room for adaptive thinking + the JSON
    system: SYSTEM(languages),
    output_config: { format: NOTES_FORMAT, ...(supportsEffort() ? { effort: effort('notes') } : {}) },
    messages: [{
      role: 'user',
      content: `${personalBlock(me, earlier)}${context ? `Meeting context: ${context}\n\n` : ''}Speaker ids: ${speakers.map((s) => s.id).join(', ')}\n\n<transcript>\n${transcript}\n</transcript>`,
    }],
  });
  if (msg.stop_reason === 'refusal') throw new Error('Claude declined to summarise this recording');
  if (msg.stop_reason === 'max_tokens') throw new Error('Notes were cut off (max_tokens) – try a higher ANTHROPIC_EFFORT or shorter meeting');
  const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Claude returned notes that were not valid JSON'); }
  const notes = normalizeNotes(data, speakers);
  // the person recording gets their own name on their transcript lines (if Claude could tell which speaker they are)
  const mine = notes.forYou.youAre && notes.speakers.find((s) => s.id === notes.forYou.youAre);
  if (mine && me?.name && /^Speaker \d+$/.test(mine.name)) mine.name = me.name;
  return notes;
}

// whisper.cpp gives words but no reliable speakers: Claude labels each line from the conversation itself
// (questions vs answers, "I'll…", introductions, being addressed by name). Returns segments with speaker_N ids.
const LABELS_FORMAT = { type: 'json_schema', schema: strict({
  type: 'object',
  properties: {
    speakerCount: { type: 'integer', description: 'How many distinct people speak.' },
    labels: { type: 'array', items: { type: 'integer' }, description: 'Exactly one speaker number (1-based) per input line, in order.' },
  },
  required: ['speakerCount', 'labels'],
}) };

export async function assignSpeakers(segments, context = '') {
  if (segments.length < 2) return segments.map((x) => ({ ...x, speaker: 'speaker_0' }));
  const lines = segments.map((x, i) => `${i + 1}. ${x.text}`).join('\n');
  const msg = await anthropic().messages.create({
    model: model(),
    max_tokens: 8000 + segments.length * 8,
    system: `You split a meeting transcript into speakers. The lines come from speech-to-text with no speaker information.
Work out who says each line from the conversation: questions and their answers usually come from different people; replies, agreement ("Sure", "That works") and "I'll…" commitments follow the flow; introductions and names show who is talking.
The lines may be Hindi, English or Hinglish.
Number speakers 1, 2, 3… in order of first appearance. Keep the same number for the same person throughout. Return exactly one number per line.`,
    output_config: { format: LABELS_FORMAT, ...(supportsEffort() ? { effort: 'low' } : {}) },
    messages: [{ role: 'user', content: `${context ? `Meeting context: ${context}\n\n` : ''}${segments.length} lines:\n<lines>\n${lines}\n</lines>` }],
  });
  const data = JSON.parse(msg.content.filter((b) => b.type === 'text').map((b) => b.text).join(''));
  if (!Array.isArray(data.labels) || data.labels.length !== segments.length) throw new Error(`speaker labels: got ${data.labels?.length} for ${segments.length} lines`);
  return segments.map((x, i) => ({ ...x, speaker: `speaker_${Math.max(0, (Number(data.labels[i]) || 1) - 1)}` }));
}

// Translate transcript lines into the user's notes language (lines already in it come back unchanged).
const TRANSLATE_FORMAT = { type: 'json_schema', schema: strict({
  type: 'object',
  properties: { lines: { type: 'array', items: { type: 'string' }, description: 'Exactly one translated line per input line, same order.' } },
  required: ['lines'],
}) };

export async function translateSegments(segments, languages) {
  const out = [];
  for (let i = 0; i < segments.length; i += 120) {
    const batch = segments.slice(i, i + 120);
    const msg = await anthropic().messages.create({
      model: model(),
      max_tokens: 4000 + batch.length * 120,
      system: `You translate meeting transcript lines into ${writeIn(languages)}.
Lines may be in English, Hindi, German, Spanish or Hinglish. Translate each line faithfully and naturally, as a fluent speaker would say it; keep names, product names, numbers and dates exact.
If a line is already in the target language, copy it unchanged. Return exactly one output line per input line, in order.`,
      output_config: { format: TRANSLATE_FORMAT, ...(supportsEffort() ? { effort: 'low' } : {}) },
      messages: [{ role: 'user', content: `${batch.length} lines:\n<lines>\n${batch.map((x, k) => `${k + 1}. ${x.text}`).join('\n')}\n</lines>` }],
    });
    const data = JSON.parse(msg.content.filter((b) => b.type === 'text').map((b) => b.text).join(''));
    if (!Array.isArray(data.lines) || data.lines.length !== batch.length) throw new Error(`translation: got ${data.lines?.length} for ${batch.length} lines`);
    out.push(...data.lines.map((t) => String(t).replace(/^\d+\.\s*/, '')));
  }
  return out;
}
export { notesLangName };

// ---------- Project summary: one roll-up across all meetings in a project
const PROJECT_FORMAT = { type: 'json_schema', schema: strict({
  type: 'object',
  properties: {
    overview: { type: 'string', description: '3-5 sentences: what this project is, where it stands now, what changed across the meetings.' },
    status: { type: 'string', enum: ['on_track', 'at_risk', 'blocked', 'done'] },
    statusNote: { type: 'string', description: 'One sentence explaining the status.' },
    timeline: {
      type: 'array', description: 'One entry per meeting, oldest first.',
      items: { type: 'object', properties: { meetingId: str, date: str, title: str, summary: { type: 'string', description: '1-2 sentences: what happened / changed in this meeting.' } }, required: ['meetingId', 'date', 'title', 'summary'] },
    },
    keyDecisions: { type: 'array', items: { type: 'object', properties: { text: str, meeting: { type: 'string', description: 'Meeting title it was decided in' } }, required: ['text', 'meeting'] } },
    openActionItems: {
      type: 'array', description: 'Still-open work across all meetings, de-duplicated; drop items marked done or clearly superseded by a later meeting.',
      items: { type: 'object', properties: { task: str, owner: str, due: str, priority: { type: 'string', enum: ['high', 'medium', 'low'] }, meeting: str }, required: ['task', 'owner', 'priority', 'meeting'] },
    },
    progress: { type: 'array', items: str, description: 'What got done or resolved between meetings (e.g. an action from meeting 1 confirmed done in meeting 2).' },
    risks: { type: 'array', items: str },
    openQuestions: { type: 'array', items: str },
    nextSteps: { type: 'array', items: str, description: '3-5 recommended next steps.' },
    spokenRecap: { type: 'string', description: '60-100 words to be read aloud. No lists, no markdown.' },
  },
  required: ['overview', 'status', 'statusNote', 'timeline', 'keyDecisions', 'openActionItems', 'progress', 'risks', 'openQuestions', 'nextSteps', 'spokenRecap'],
}) };

export async function generateProjectSummary(project, sessions, languages) {
  const meetings = sessions
    .filter((x) => x.notes)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((x, i) => {
      const n = x.notes;
      return `<meeting index="${i + 1}" id="${x.id}" date="${x.createdAt.slice(0, 10)}" title="${(n.title || x.title).replace(/"/g, "'")}">
Summary: ${n.tldr}
Key points: ${(n.keyPoints || []).join(' | ')}
Decisions: ${(n.decisions || []).map((d) => d.text).join(' | ') || 'none'}
Action items: ${(n.actionItems || []).map((a) => `${a.done ? '[DONE] ' : ''}${a.task} (owner: ${a.owner}${a.due ? `, due ${a.due}` : ''}, ${a.priority})`).join(' | ') || 'none'}
Open questions / risks: ${(n.openQuestions || []).join(' | ') || 'none'}
Sentiment: ${n.sentiment?.label} – ${n.sentiment?.note || ''}
</meeting>`;
    });
  if (!meetings.length) throw new Error('No finished meetings in this project yet');
  const msg = await anthropic().messages.create({
    model: model(),
    max_tokens: 16000,
    system: `You are Vinxa. You write a project roll-up across several related meetings for a busy team lead.
Connect the meetings: show how things evolved, which earlier action items were completed or changed later, what is still open and what is at risk.
Only use facts from the meeting notes. Never invent names, dates or numbers.
Write every text field in ${writeIn(languages)}; enum fields stay in English.`,
    output_config: { format: PROJECT_FORMAT, ...(supportsEffort() ? { effort: 'medium' } : {}) },
    messages: [{ role: 'user', content: `Project: ${project.name}${project.description ? `\nAbout: ${project.description}` : ''}\n\n${meetings.join('\n\n')}` }],
  });
  if (msg.stop_reason === 'refusal') throw new Error('Claude declined to summarise this project');
  if (msg.stop_reason === 'max_tokens') throw new Error('Project summary was cut off');
  return JSON.parse(msg.content.filter((b) => b.type === 'text').map((b) => b.text).join(''));
}

// ---------- Meeting news: live web search for the latest on what the meeting discussed
export async function findMeetingNews(session) {
  const n = session.notes || {};
  const brief = [
    `Title: ${n.title || session.title}`,
    n.tldr && `Summary: ${n.tldr}`,
    n.topics?.length && `Topics: ${n.topics.join(', ')}`,
    n.keyPoints?.length && `Key points:\n- ${n.keyPoints.slice(0, 8).join('\n- ')}`,
    n.decisions?.length && `Decisions:\n- ${n.decisions.map((d) => d.text).slice(0, 5).join('\n- ')}`,
    session.context && `Context: ${session.context}`,
  ].filter(Boolean).join('\n');
  const today = new Date().toISOString().slice(0, 10);

  const messages = [{ role: 'user', content: `Today is ${today}. Meeting brief:\n<meeting>\n${brief}\n</meeting>` }];
  const params = {
    model: model(),
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    ...(supportsEffort() ? { output_config: { effort: 'medium' } } : {}),
    tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: 6 }],
    system: `You are Vinxa's news scout. After a business meeting, find the LATEST real news (prefer the last 30 days) that matters for what was discussed: the companies, customers, competitors, products, markets, technologies, regulations or events named in the meeting.
Search the web, then pick the 3-6 most useful, relevant, recent items. Skip anything generic or unrelated; if the meeting has no newsworthy subject (e.g. small talk, internal chores), return an empty list – never pad.
Write headline, summary and whyItMatters in ${writeIn(session.languages)}. Use only facts from the pages you found.
Reply with ONLY a JSON object, no prose, no code fences:
{"items":[{"headline":"...","summary":"1-2 sentences","whyItMatters":"one sentence linking it to this meeting","url":"https://…","source":"Publisher","date":"YYYY-MM-DD or empty"}]}`,
  };

  let msg;
  for (let turn = 0; turn < 4; turn++) {
    msg = await anthropic().beta.messages.create({ ...params, messages });
    if (msg.stop_reason !== 'pause_turn') break; // long searches pause; resume by sending the turn back
    messages.push({ role: 'assistant', content: msg.content });
  }
  if (msg.stop_reason === 'refusal') throw new Error('News search was declined');

  // sources the search actually returned (to keep only real links)
  const seen = new Map();
  for (const b of msg.content) {
    if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) {
      for (const r of b.content) if (r.type === 'web_search_result') seen.set(r.url, { title: r.title, age: r.page_age });
    }
  }
  const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  let items = [];
  try { items = JSON.parse(json).items || []; } catch { throw new Error('News search returned an unreadable answer'); }
  return items
    .filter((it) => it && it.headline && /^https?:\/\//.test(it.url || ''))
    .filter((it) => !seen.size || seen.has(it.url) || [...seen.keys()].some((u) => u.split('?')[0] === it.url.split('?')[0]))
    .slice(0, 6)
    .map((it) => ({
      headline: String(it.headline), summary: String(it.summary || ''), whyItMatters: String(it.whyItMatters || ''),
      url: it.url, source: String(it.source || new URL(it.url).hostname.replace(/^www\./, '')),
      date: String(it.date || seen.get(it.url)?.age || ''),
    }));
}

export async function askMeeting({ session, question, history = [] }) {
  const transcript = transcriptToText(session.transcript || [], session.speakers || []);
  const notes = session.notes ? JSON.stringify({ tldr: session.notes.tldr, decisions: session.notes.decisions, actionItems: session.notes.actionItems }) : '';
  const msgs = [
    ...history.slice(-8).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content).slice(0, 2000) })),
    { role: 'user', content: question },
  ];
  // Anthropic requires the first message to be from the user
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();

  const msg = await anthropic().messages.create({
    model: model(),
    max_tokens: 4000,
    ...(supportsEffort() ? { output_config: { effort: effort('ask') } } : {}),
    system: `You are Vinxa, answering questions about one meeting. Always answer in ${writeIn(session.languages)}, whatever language the question or transcript is in. Answer in 1–4 short sentences (or a tight bullet list if asked for a list), plain text, no markdown headers.
Cite the moment with a timestamp like [12:04] when useful. If the transcript doesn't contain the answer, say so plainly.
Meeting: "${session.notes?.title || session.title}" recorded ${session.createdAt}.
Notes: ${notes}
<transcript>
${transcript.slice(0, 150_000)}
</transcript>`,
    messages: msgs,
  });
  return msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
}

function normalizeNotes(n, speakers) {
  const arr = (x) => (Array.isArray(x) ? x : []);
  const known = new Map(arr(n.speakers).map((s) => [s.id, s]));
  const lc = (v, ok, dflt) => (ok.includes(String(v || '').toLowerCase()) ? String(v).toLowerCase() : dflt); // enums can come back re-cased
  return {
    title: n.title || 'Untitled meeting',
    tldr: n.tldr || '',
    spokenRecap: n.spokenRecap || n.tldr || '',
    highlights: arr(n.highlights).map((h) => ({ ...h, importance: lc(h.importance, ['critical', 'high', 'normal'], 'normal') })),
    keyPoints: arr(n.keyPoints),
    decisions: arr(n.decisions),
    actionItems: arr(n.actionItems).map((a, i) => ({ id: `ai_${i}`, done: false, due: '', ...a, priority: lc(a.priority, ['high', 'medium', 'low'], 'medium') })),
    qa: arr(n.qa),
    openQuestions: arr(n.openQuestions),
    topics: arr(n.topics),
    sentiment: n.sentiment ? { ...n.sentiment, label: lc(n.sentiment.label, ['positive', 'neutral', 'mixed', 'negative'], 'neutral') } : { label: 'neutral', score: 50, note: '' },
    speakers: speakers.map((s) => ({ ...s, ...(known.get(s.id) || {}), id: s.id })),
    followUpEmail: n.followUpEmail || { subject: '', body: '' },
    forYou: {
      youAre: n.forYou?.youAre && speakers.some((s) => s.id === n.forYou.youAre) ? n.forYou.youAre : '',
      myActionItems: arr(n.forYou?.myActionItems).map((a) => ({ ...a, priority: lc(a.priority, ['high', 'medium', 'low'], 'medium') })),
      sinceLastTime: n.forYou?.sinceLastTime || '',
      earlierFollowUps: arr(n.forYou?.earlierFollowUps).map((e) => ({ ...e, status: lc(e.status, ['done', 'still_open', 'changed'], 'still_open') })),
      prepForNext: arr(n.forYou?.prepForNext),
      tip: n.forYou?.tip || '',
    },
  };
}

function emptyNotes(speakers) {
  return normalizeNotes({
    title: 'Empty recording',
    tldr: 'No speech was detected in this recording.',
    spokenRecap: 'No speech was detected in this recording.',
    sentiment: { label: 'neutral', score: 50, note: 'Nothing to analyse.' },
  }, speakers);
}

// ---------- Demo mode (no API keys) ----------
export function demoNotes(speakers) {
  return normalizeNotes({
    title: 'Acme renewal – pricing & rollout',
    tldr: 'Acme will renew for 120 seats if we deliver SSO by March 1 and hold the 12% discount. Priya sends the revised quote by Friday.',
    spokenRecap: 'Quick recap of the Acme meeting. Dana confirmed they want to renew and expand to one hundred and twenty seats, but only if single sign-on ships by March first. We agreed to hold the twelve percent discount for a two-year term. Priya will send the revised quote by Friday, and Dana will loop in their IT lead for a security review next week.',
    highlights: [
      { text: 'Acme commits to renew and expand to 120 seats (from 80).', time: 8, importance: 'critical' },
      { text: 'Hard requirement: SSO live by March 1 or renewal stalls.', time: 21, importance: 'critical' },
      { text: '12% discount held in exchange for a 2-year term.', time: 34, importance: 'high' },
    ],
    keyPoints: ['Usage up 40% in Q3, driven by the ops team', 'IT lead (Marcus) needs to approve SSO setup', 'Budget is approved for this fiscal year only'],
    decisions: [{ text: 'Offer 2-year term at 12% discount', decidedBy: 'Priya' }],
    actionItems: [
      { task: 'Send revised 120-seat quote with 2-year term', owner: 'Priya', due: 'Friday', priority: 'high' },
      { task: 'Schedule security review with Marcus (Acme IT)', owner: 'Dana', due: 'Next week', priority: 'medium' },
      { task: 'Confirm SSO delivery date with product', owner: 'Priya', due: 'Wednesday', priority: 'high' },
    ],
    qa: [
      { question: 'Can SSO be live before March 1?', askedBy: 'Dana', answer: 'Yes – it is on the roadmap for February; Priya will confirm the exact date.', answeredBy: 'Priya', time: 21 },
      { question: 'Does the discount apply to the new seats too?', askedBy: 'Dana', answer: 'Yes, all 120 seats on a 2-year term.', answeredBy: 'Priya', time: 34 },
    ],
    openQuestions: ['SSO date not yet confirmed by product', 'Budget only approved for this fiscal year'],
    topics: ['Renewal', 'Pricing', 'SSO', 'Security'],
    sentiment: { label: 'positive', score: 82, note: 'Customer is keen; one hard dependency on SSO.' },
    speakers: [{ id: 'S1', name: 'Priya', role: 'Sales lead' }, { id: 'S2', name: 'Dana', role: 'Customer – VP Operations' }],
    forYou: {
      youAre: 'S1',
      myActionItems: [
        { task: 'Confirm the SSO delivery date with product', due: 'Wednesday', priority: 'high' },
        { task: 'Send the revised 120-seat quote with the 2-year term', due: 'Friday', priority: 'high' },
      ],
      sinceLastTime: 'Last time Acme was only discussing renewal at 80 seats; now they want 120, conditional on SSO by March 1.',
      earlierFollowUps: [{ task: 'Share Q3 usage report with Dana', status: 'done', note: 'Dana quoted the 40% usage growth from it.' }],
      prepForNext: ['An SSO timeline Marcus (IT) can sign off', 'A 2-year pricing sheet for 120 seats', 'Answers on data residency for the security review'],
      tip: "Dana raised budget only being approved for this fiscal year – ask early next time whether a 2-year term needs a separate approval.",
    },
    followUpEmail: { subject: 'Acme renewal – next steps', body: 'Hi Dana,\n\nThanks for the time today. Quick recap:\n• Renewal + expansion to 120 seats on a 2-year term at 12% off\n• SSO targeted before March 1 – I\'ll confirm the date by Wednesday\n• Revised quote coming Friday\n\nCould you loop in Marcus for the security review next week?\n\nBest,\nPriya' },
  }, speakers);
}

const DEMO_LINES = [
  ['S1', "Thanks for making time, Dana. Let's go over the renewal."],
  ['S2', "Sure. Short version – we want to renew and go from 80 to 120 seats."],
  ['S1', 'That is great news. Anything blocking that?'],
  ['S2', 'Single sign-on. If SSO is not live by March first, IT will not sign off.'],
  ['S1', 'SSO is on the roadmap for February. I will confirm the exact date by Wednesday.'],
  ['S2', 'And can you hold the twelve percent discount?'],
  ['S1', 'If you go with a two-year term, yes – across all 120 seats.'],
  ['S2', 'That works. I will loop in Marcus from IT for a security review next week.'],
  ['S1', 'Perfect. I will send the revised quote by Friday.'],
];
export function demoSegments(chunkIndex, offsetSec) {
  const line = DEMO_LINES[chunkIndex % DEMO_LINES.length];
  return [{ speaker: line[0], start: offsetSec + 0.3, end: offsetSec + 4.5, text: line[1] }];
}

/**
 * A short team update with only what matters, for Slack/Discord/webhooks. Tasks are listed separately (with @mentions),
 * so the update leaves them out. With `instruction`, revise `draft` the way the person asked ("shorter", "add pricing").
 */
export async function draftTeamUpdate({ session, draft = '', instruction = '' }) {
  const n = session.notes || {};
  const transcript = transcriptToText(session.transcript?.length ? session.transcript : session.liveTranscript || [], session.speakers || []);
  const notes = JSON.stringify({ title: n.title, tldr: n.tldr, highlights: n.highlights, keyPoints: n.keyPoints, decisions: n.decisions, openQuestions: n.openQuestions });
  const ask = draft && instruction
    ? `Here is the current update:\n<draft>\n${draft.slice(0, 6000)}\n</draft>\nRevise it: ${instruction.slice(0, 500)}`
    : `Write the team update.${instruction ? ` Also: ${instruction.slice(0, 500)}` : ''}`;
  const msg = await anthropic().messages.create({
    model: model(),
    max_tokens: 3000,
    ...(supportsEffort() ? { output_config: { effort: 'low' } } : {}),
    system: `You write short team updates from a meeting, to post in a Slack or Discord channel. Write in ${writeIn(session.languages)}.
Only what the team must know: the outcome, the important points, decisions, and blockers. Skip small talk and minor details.
Format for Slack: one opening sentence, then sections like "*Key points*" with "• " bullets. Plain text otherwise: no "#" headings, no tables, no emojis unless they add meaning. Keep it under 130 words.
Do NOT list action items or owners: they are posted underneath as a separate list that @mentions each person.
Use only facts from the notes and transcript. Reply with the update text only, nothing before or after it.
Meeting: "${n.title || session.title}" recorded ${session.createdAt}.
Notes: ${notes}
<transcript>
${transcript.slice(0, 80_000)}
</transcript>`,
    messages: [{ role: 'user', content: ask }],
  });
  return msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
}

/**
 * Compliance check: for each checklist item, was it said (with the transcript lines as proof)?
 * items: [{ id, text, hint, kind: 'must' | 'must_not' }]. Returns { summary, items: [{ id, status, lineIds, note }] }.
 * The server swaps lineIds for the exact transcript lines, so the proof is never the model's paraphrase.
 */
const COMPLIANCE_FORMAT = {
  type: 'json_schema',
  schema: strict({
    type: 'object',
    properties: {
      summary: { type: 'string', description: 'One or two sentences: overall, was the meeting compliant, and what is the biggest gap.' },
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: str,
            status: { type: 'string', enum: ['covered', 'partial', 'missed', 'clear', 'violated'], description: 'must items: covered / partial / missed. must_not items: clear (not said) / violated (it was said).' },
            lineIds: { type: 'array', items: str, description: 'Ids of the transcript lines that prove the status (1–3). Empty when missed or clear.' },
            note: { type: 'string', description: 'Short reason, e.g. "Mentioned the 5-year lock-in but not the surrender charge".' },
          },
          required: ['id', 'status', 'lineIds', 'note'],
        },
      },
    },
    required: ['summary', 'items'],
  }),
};
export async function checkCompliance({ segments, speakers, items, languages, checklistName }) {
  const name = (id) => (speakers || []).find((x) => x.id === id)?.name || id;
  const mm = (t) => `${Math.floor((t || 0) / 60)}:${String(Math.floor((t || 0) % 60)).padStart(2, '0')}`;
  const lines = segments.map((g, i) => `[${g.id || `l${i}`} ${mm(g.start)} ${name(g.speaker)}] ${g.text}`).join('\n');
  const list = items.map((it) => `- id=${it.id} kind=${it.kind || 'must'}: ${it.text}${it.hint ? ` (counts if: ${it.hint})` : ''}`).join('\n');
  const msg = await anthropic().messages.create({
    model: model(),
    max_tokens: 8000,
    output_config: { format: COMPLIANCE_FORMAT, ...(supportsEffort() ? { effort: 'medium' } : {}) },
    system: `You audit a recorded sales or advisory meeting against a compliance checklist ("${checklistName}"), to catch mis-selling.
For each item decide from the transcript only:
- kind=must: "covered" if the seller clearly told the customer, "partial" if mentioned but vague or incomplete, "missed" if never said.
- kind=must_not: "violated" if the seller said it (or clearly implied it), otherwise "clear".
The transcript can be in Hindi, English or Hinglish and may contain transcription errors: judge the meaning, not exact words.
Cite proof with the line ids in square brackets. Never cite a line that doesn't support the status. Be strict: a passing mention that the customer could miss is "partial".
Write summary and notes in ${writeIn(languages)}.`,
    messages: [{ role: 'user', content: `Checklist:\n${list}\n\n<transcript>\n${lines.slice(0, 150_000)}\n</transcript>` }],
  });
  return JSON.parse(msg.content.find((b) => b.type === 'text').text);
}

/** Translate a Slack-formatted update into another language, keeping *bold*, bullets and <url|links> intact. */
export async function translateUpdate(text, languageCode) {
  const msg = await anthropic().messages.create({
    model: model(),
    max_tokens: 3000,
    ...(supportsEffort() ? { output_config: { effort: 'low' } } : {}),
    system: `Translate the team update into ${writeIn({ notes: languageCode })}. Keep Slack formatting exactly: *bold*, "• " bullets, line breaks, <url|text> links (translate only the text part), names and numbers. Reply with the translation only.`,
    messages: [{ role: 'user', content: text.slice(0, 8000) }],
  });
  return msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
}

/** Weekly digest across meetings: what happened, decisions, open tasks. Slack mrkdwn, short. */
export async function weeklyDigest(sessions, languages) {
  const brief = sessions.map((s) => ({
    title: s.notes?.title || s.title, date: s.createdAt.slice(0, 10), tldr: s.notes?.tldr,
    decisions: (s.notes?.decisions || []).map((d) => d.text),
    open: (s.notes?.actionItems || []).filter((a) => !a.done).map((a) => `${a.owner}: ${a.task}${a.due ? ` (due ${a.due})` : ''}`),
    compliance: s.compliance?.status === 'ready' ? `${s.compliance.score}% ${s.compliance.verdict}` : undefined,
  }));
  const msg = await anthropic().messages.create({
    model: model(),
    max_tokens: 3000,
    ...(supportsEffort() ? { output_config: { effort: 'low' } } : {}),
    system: `Write a weekly digest of a team's meetings for a Slack channel, in ${writeIn(languages)}. Sections: "*This week*" (one line per meeting, most important first), "*Key decisions*", "*Still open*" (tasks with owners), and "*Watch out*" only if there are risks or failed compliance checks. Slack mrkdwn, "• " bullets, under 220 words. Use only the facts given. Reply with the digest only.`,
    messages: [{ role: 'user', content: JSON.stringify(brief).slice(0, 60_000) }],
  });
  return msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
}

// ---------------------------------------------------------------- personal data (PII): context judgement
// Layer 2 of the PII check. The transcript Claude sees is ALREADY masked ([Aadhaar number XXXX XXXX 1234], …),
// so no raw number ever reaches the model. Claude judges the context the patterns can't: whose data it was,
// who asked for it, whether the meeting needed it, and personal details with no fixed format (health, address…).
const PRIVACY_FORMAT = {
  type: 'json_schema',
  schema: strict({
    type: 'object',
    properties: {
      summary: { type: 'string', description: 'One or two sentences: was personal data handled safely in this meeting, and the biggest concern if any.' },
      findings: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            ref: { type: 'string', description: 'For a detected item: its number from the list (e.g. "3"). For something new you found: "new".' },
            type: { type: 'string', enum: ['aadhaar', 'pan', 'card', 'cvv', 'otp', 'pin', 'password', 'bank_account', 'ifsc', 'passport', 'phone', 'email', 'upi', 'dob', 'address', 'health', 'financial', 'family', 'other'] },
            lineId: str,
            owner: { type: 'string', enum: ['customer', 'employee', 'third_party', 'unknown'], description: 'Whose personal data it is.' },
            initiatedBy: { type: 'string', enum: ['asked_by_employee', 'volunteered', 'unclear'] },
            verdict: { type: 'string', enum: ['violation', 'risky', 'ok'], description: 'violation: asking for / saying an OTP, PIN, CVV or password, or a full ID read out with no business need. risky: sensitive data shared that the meeting did not clearly need. ok: needed and handled normally (e.g. a work email to send a quote).' },
            note: { type: 'string', description: 'Short reason, e.g. "Agent asked the customer to read out the OTP – never allowed".' },
          },
          required: ['ref', 'type', 'lineId', 'owner', 'initiatedBy', 'verdict', 'note'],
        },
      },
    },
    required: ['summary', 'findings'],
  }),
};

export async function judgePrivacy({ segments, speakers, hits, languages }) {
  const name = (id) => (speakers || []).find((x) => x.id === id)?.name || id;
  const lines = segments.map((g, i) => `[${g.id || `l${i}`} ${name(g.speaker)}] ${g.text}`).join('\n');
  const list = hits.map((h, i) => `${i + 1}. ${h.type}${h.requested ? ' (asked for, not given)' : ` ${h.masked}`} in line ${h.lineId}`).join('\n') || '(none)';
  const msg = await anthropic().messages.create({
    model: model(),
    max_tokens: 6000,
    output_config: { format: PRIVACY_FORMAT, ...(supportsEffort() ? { effort: 'low' } : {}) },
    system: `You review a meeting transcript for how personal data was handled (India: DPDP Act, RBI/IRDAI rules – no one may ask a customer for an OTP, PIN, CVV or password).
Numbers in the transcript are already masked, e.g. [Aadhaar number XXXX XXXX 1234]. Never try to reconstruct them.
1) For every detected item in the list, return one finding with its number as ref: whose data it is, who started it, and a verdict.
2) Add findings with ref "new" for personal data the detector cannot see: health conditions, home address, family details, salary/loans/debts, an OTP or password asked for in other words. Skip business data (company names, prices, work emails used for the deal).
Be precise: a customer giving their phone number to get a callback is "ok"; an agent asking for an OTP is a "violation" even if it wasn't given.
The transcript can be Hindi, English or Hinglish. Write summary and notes in ${writeIn(languages)}.`,
    messages: [{ role: 'user', content: `Detected items:\n${list}\n\n<transcript>\n${lines.slice(0, 150_000)}\n</transcript>` }],
  });
  return JSON.parse(msg.content.find((b) => b.type === 'text').text);
}
