// Vinxa assistant inside the app: one chat that knows ALL of the user's meetings.
// Ask by date ("what happened on 27 Nov?"), by person ("what did Ujjawal say?", "Priya's pending tasks"),
// by topic ("where did we discuss BGMI tournaments?"), get transcripts, notes, compliance and privacy results,
// and mark tasks done. Claude (tool use, manual loop) answers only from the tools, never from memory.
//
// Meetings with no named speakers ("Speaker 1/2") or no speech at all are handled explicitly: tools say so
// (speakersNamed:false / noSpeech:true) and a person is also found through mentions in the text and task owners.
import Anthropic from '@anthropic-ai/sdk';
import * as store from './store.js';
import { model as claudeModel } from './claude.js';
import { transcriptToText, fmtTime } from './segments.js';

const TZ = process.env.TZ_DISPLAY || 'Asia/Kolkata';
const when = (iso) => new Date(iso).toLocaleString('en-IN', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const dayKey = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ }); // YYYY-MM-DD in local time
const norm = (x) => String(x || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();
const unnamed = (n) => !n || /^speaker \d+$/i.test(n);
const segsOf = (s) => (s.transcript?.length ? s.transcript : s.liveTranscript || []);
const nameOf = (s, id) => (s.speakers || []).find((x) => x.id === id)?.name || id;

function brief(s) {
  const segs = segsOf(s);
  const named = (s.speakers || []).filter((x) => !unnamed(x.name)).map((x) => x.name);
  return {
    id: s.id,
    title: s.notes?.title || s.title,
    when: when(s.createdAt),
    date: dayKey(s.createdAt),
    minutes: Math.round((s.durationMs || 0) / 60000),
    status: s.status,
    type: s.template,
    speakers: (s.speakers || []).map((x) => x.name),
    speakersNamed: named.length > 0,
    noSpeech: segs.length === 0,
    tldr: s.notes?.tldr || '',
    openTasks: (s.notes?.actionItems || []).filter((a) => !a.done).length,
    compliance: s.compliance?.status === 'ready' ? `${s.compliance.score}% ${s.compliance.verdict} (${s.compliance.name})` : null,
    privacy: s.privacy?.status === 'ready' ? s.privacy.result : null,
    private: !!s.private,
  };
}

/** Does person `q` appear in this meeting? As a named speaker, a task owner, or mentioned in the text. */
function personIn(s, q) {
  const n = norm(q);
  if (!n) return null;
  const hit = (x) => norm(x).includes(n) || (n.length > 3 && norm(x).split(' ').some((w) => w.length > 3 && (w.startsWith(n) || n.startsWith(w))));
  const how = [];
  const sp = (s.speakers || []).filter((x) => !unnamed(x.name) && hit(x.name));
  if (sp.length) how.push(`speaker (${sp.map((x) => x.name).join(', ')})`);
  if ((s.notes?.actionItems || []).some((a) => hit(a.owner))) how.push('task owner');
  if (segsOf(s).some((g) => hit(g.text) || hit(g.translation))) how.push('mentioned in transcript');
  if (hit(s.notes?.tldr) || (s.notes?.keyPoints || []).some((k) => hit(typeof k === 'string' ? k : JSON.stringify(k)))) how.push('mentioned in notes');
  return how.length ? { how, speakerIds: sp.map((x) => x.id) } : null;
}

export const TOOLS = [
  {
    name: 'find_meetings',
    description: 'Find the user\'s meetings, newest first. Filter by date range (local dates, YYYY-MM-DD, inclusive), by people (any spelling; matched against named speakers, task owners and mentions), and by words in the title, summary or transcript. With no filters: the latest meetings. Each result says when it happened, length, speakers, whether speakers were named, whether anyone spoke, summary, open tasks, compliance and privacy result.',
    input_schema: { type: 'object', properties: {
      from: { type: 'string', description: 'YYYY-MM-DD' }, to: { type: 'string', description: 'YYYY-MM-DD' },
      people: { type: 'array', items: { type: 'string' }, description: 'Names; give spelling variants too, e.g. ["Ujjawal","Ujjwal","उज्जवल"]' },
      text: { type: 'string', description: 'Words to look for' },
      limit: { type: 'integer', description: 'default 10, max 40' },
    } },
  },
  {
    name: 'list_people',
    description: 'Everyone Vinxa knows from the meetings: named speakers and task owners, with how many meetings each appears in. Use it to map a name the user types to the spellings stored (Hindi script, nicknames, typos).',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_meeting',
    description: 'Full notes of one meeting: summary, key points, decisions, action items (with ids, owners, due, done), Q&A, open questions, compliance items with proof lines, personal-data findings.',
    input_schema: { type: 'object', properties: { meeting_id: { type: 'string' } }, required: ['meeting_id'] },
  },
  {
    name: 'read_transcript',
    description: 'The transcript of one meeting with [mm:ss] times and speaker labels. Optionally only lines by one speaker label (e.g. "S2") or containing some words. Cut at 60,000 characters.',
    input_schema: { type: 'object', properties: { meeting_id: { type: 'string' }, speaker: { type: 'string', description: 'Speaker id like S1, or a speaker name' }, contains: { type: 'string' } }, required: ['meeting_id'] },
  },
  {
    name: 'search_quotes',
    description: 'Search all transcripts for lines containing words (any meeting). Returns meeting, time, speaker and the line. Use for "who said X", "where did we talk about Y", "what did <person> say about Z".',
    input_schema: { type: 'object', properties: { text: { type: 'string' }, speaker_name: { type: 'string' }, limit: { type: 'integer', description: 'default 20, max 60' } }, required: ['text'] },
  },
  {
    name: 'list_tasks',
    description: 'Action items across meetings. Filter by owner (any spelling), open/done, due before a date, or one meeting.',
    input_schema: { type: 'object', properties: {
      owner: { type: 'string' }, status: { type: 'string', enum: ['open', 'done', 'all'] }, due_before: { type: 'string', description: 'YYYY-MM-DD' }, meeting_id: { type: 'string' },
    } },
  },
  {
    name: 'mark_task_done',
    description: 'Mark one action item done (or not done). Only when the user clearly asks to.',
    input_schema: { type: 'object', properties: { meeting_id: { type: 'string' }, task_id: { type: 'string' }, done: { type: 'boolean' } }, required: ['meeting_id', 'task_id'] },
  },
  {
    name: 'overview',
    description: 'Totals: number of meetings, total minutes, meetings per day for the last 14 days, open vs done tasks, compliance and privacy problems.',
    input_schema: { type: 'object', properties: {} },
  },
];

export async function runTool(name, input, ctx) {
  const mine = async () => (await store.listSessions()).filter((s) => s.ownerId === ctx.userId && !s.draft);
  const one = async (id) => { const s = await store.getSession(String(id || '')); return s && s.ownerId === ctx.userId ? s : null; };
  const seen = (s) => ctx.seen.set(s.id, { id: s.id, title: s.notes?.title || s.title, when: when(s.createdAt) });

  switch (name) {
    case 'find_meetings': {
      const people = (input.people || []).filter(Boolean);
      const t = norm(input.text);
      const out = [];
      for (const s of await mine()) {
        const d = dayKey(s.createdAt);
        if (input.from && d < input.from) continue;
        if (input.to && d > input.to) continue;
        let match = null;
        if (people.length) {
          for (const p of people) { match = personIn(s, p); if (match) break; }
          if (!match) continue;
        }
        if (t) {
          const hay = norm(`${s.notes?.title || s.title} ${s.notes?.tldr || ''} ${JSON.stringify(s.notes?.keyPoints || '')} ${segsOf(s).map((g) => `${g.text} ${g.translation || ''}`).join(' ')}`);
          if (!t.split(' ').every((w) => hay.includes(w))) continue;
        }
        out.push({ ...brief(s), ...(match ? { personFoundAs: match.how } : {}) });
        if (out.length >= Math.min(40, input.limit || 10)) break;
      }
      for (const m of out.slice(0, 6)) ctx.seen.set(m.id, { id: m.id, title: m.title, when: m.when });
      return out.length ? out : { result: 'No meetings match.' };
    }
    case 'list_people': {
      const map = new Map();
      for (const s of await mine()) {
        const names = new Set([...(s.speakers || []).map((x) => x.name).filter((n) => !unnamed(n)), ...(s.notes?.actionItems || []).map((a) => a.owner).filter(Boolean)]);
        for (const n of names) { const k = norm(n); const e = map.get(k) || { name: n, meetings: 0 }; e.meetings++; map.set(k, e); }
      }
      return [...map.values()].sort((a, b) => b.meetings - a.meetings);
    }
    case 'get_meeting': {
      const s = await one(input.meeting_id);
      if (!s) return { error: 'No meeting with that id' };
      seen(s);
      const n = s.notes || {};
      return {
        ...brief(s), context: s.context || undefined, keyPoints: n.keyPoints, decisions: n.decisions, actionItems: n.actionItems, qa: n.qa, openQuestions: n.openQuestions,
        speakerNote: segsOf(s).length === 0 ? 'Nobody spoke in this recording (no transcript).' : !brief(s).speakersNamed ? 'Speakers were not identified by name in this meeting; they are Speaker 1, Speaker 2…' : undefined,
        compliance: s.compliance?.status === 'ready' ? { checklist: s.compliance.name, score: s.compliance.score, verdict: s.compliance.verdict, summary: s.compliance.summary, items: s.compliance.items.map((i) => ({ item: i.text, status: i.status, proof: i.evidence.map((e) => `[${fmtTime(e.start)}] ${e.speaker}: ${e.text}`) })) } : null,
        privacy: s.privacy?.status === 'ready' ? { result: s.privacy.result, summary: s.privacy.summary, findings: (s.privacy.findings || []).map((f) => ({ type: f.type, verdict: f.verdict, masked: f.masked, note: f.note })) } : null,
      };
    }
    case 'read_transcript': {
      const s = await one(input.meeting_id);
      if (!s) return { error: 'No meeting with that id' };
      seen(s);
      let segs = segsOf(s);
      if (!segs.length) return { noSpeech: true, result: 'This recording has no transcript: nobody spoke, or the audio was silent.' };
      if (input.speaker) {
        const q = norm(input.speaker);
        const ids = (s.speakers || []).filter((x) => norm(x.id) === q || norm(x.name).includes(q)).map((x) => x.id);
        if (!ids.length) return { error: `No speaker "${input.speaker}" in this meeting. Speakers: ${(s.speakers || []).map((x) => `${x.id}=${x.name}`).join(', ')}` };
        segs = segs.filter((g) => ids.includes(g.speaker));
      }
      if (input.contains) { const c = norm(input.contains); segs = segs.filter((g) => norm(`${g.text} ${g.translation || ''}`).includes(c)); }
      const head = `Meeting: ${s.notes?.title || s.title} · ${when(s.createdAt)} · speakers: ${(s.speakers || []).map((x) => `${x.id}=${x.name}`).join(', ')}${brief(s).speakersNamed ? '' : ' (not identified by name)'}`;
      return `${head}\n${transcriptToText(segs, s.speakers || []).slice(0, 60_000) || '(no matching lines)'}`;
    }
    case 'search_quotes': {
      const t = norm(input.text);
      const who = norm(input.speaker_name);
      const out = [];
      for (const s of await mine()) {
        for (const g of segsOf(s)) {
          if (!norm(`${g.text} ${g.translation || ''}`).includes(t)) continue;
          if (who && !norm(nameOf(s, g.speaker)).includes(who)) continue;
          out.push({ meeting_id: s.id, meeting: s.notes?.title || s.title, when: when(s.createdAt), at: fmtTime(g.start), speaker: nameOf(s, g.speaker), line: g.text, translation: g.translation });
          if (out.length === 1 || !ctx.seen.has(s.id)) seen(s);
          if (out.length >= Math.min(60, input.limit || 20)) return out;
        }
      }
      return out.length ? out : { result: 'No line contains that.' };
    }
    case 'list_tasks': {
      const status = input.status || 'open';
      const out = [];
      for (const s of await mine()) {
        if (input.meeting_id && s.id !== input.meeting_id) continue;
        for (const a of s.notes?.actionItems || []) {
          if (status === 'open' && a.done) continue;
          if (status === 'done' && !a.done) continue;
          if (input.owner && !personIn({ speakers: [{ name: a.owner }], notes: {}, transcript: [] }, input.owner)) continue;
          if (input.due_before && (!a.due || a.due > input.due_before)) continue;
          out.push({ meeting_id: s.id, task_id: a.id, task: a.task, owner: a.owner, due: a.due, priority: a.priority, done: !!a.done, meeting: s.notes?.title || s.title, when: when(s.createdAt) });
        }
      }
      return out.length ? out : { result: 'No tasks match.' };
    }
    case 'mark_task_done': {
      const s = await one(input.meeting_id);
      if (!s) return { error: 'No meeting with that id' };
      const done = input.done !== false;
      let task = null;
      await store.updateSession(s.id, (x) => {
        const a = (x.notes?.actionItems || []).find((i) => i.id === input.task_id);
        if (a) { a.done = done; task = a.task; }
      });
      seen(s);
      return task ? { ok: true, task, done } : { error: 'No task with that id in this meeting' };
    }
    case 'overview': {
      const all = await mine();
      const days = {};
      for (const s of all) { const d = dayKey(s.createdAt); if (d >= dayKey(new Date(Date.now() - 13 * 864e5).toISOString())) days[d] = (days[d] || 0) + 1; }
      const tasks = all.flatMap((s) => s.notes?.actionItems || []);
      return {
        meetings: all.length, totalMinutes: Math.round(all.reduce((n, s) => n + (s.durationMs || 0), 0) / 60000), perDayLast14: days,
        tasksOpen: tasks.filter((a) => !a.done).length, tasksDone: tasks.filter((a) => a.done).length,
        withoutNamedSpeakers: all.filter((s) => !brief(s).speakersNamed).length, withoutSpeech: all.filter((s) => !segsOf(s).length).length,
        complianceFails: all.filter((s) => s.compliance?.verdict === 'fail').map((s) => s.notes?.title || s.title),
        privacyViolations: all.filter((s) => s.privacy?.result === 'violation').map((s) => s.notes?.title || s.title),
      };
    }
    default: return { error: `Unknown tool ${name}` };
  }
}

let client;
const anthropic = () => (client ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY }));

/**
 * One assistant turn. history = earlier [{role, content}] text messages from the app.
 * Returns { reply, meetings: [{id,title,when}] (meetings it looked at, for tappable chips), steps }.
 */
export async function chat({ userId, userName, message, history = [] }) {
  const ctx = { userId, seen: new Map() };
  const today = new Date().toLocaleDateString('en-CA', { timeZone: TZ });
  const messages = [...history.slice(-12).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content).slice(0, 4000) })), { role: 'user', content: String(message).slice(0, 4000) }];
  const steps = [];
  for (let turn = 0; turn < 10; turn++) {
    const msg = await anthropic().messages.create({
      model: claudeModel(),
      max_tokens: 4000,
      output_config: { effort: 'low' },
      system: `You are Vinxa, the assistant inside the Vinxa meeting-notes app. You talk with ${userName || 'the user'} about THEIR recorded meetings, using the tools – never invent facts.
Today is ${today} (${TZ}). Resolve "today", "yesterday", "last week", "on 27th" into YYYY-MM-DD dates for find_meetings. "Last meeting" = the newest.
People: names are stored in many spellings (Hindi script, typos, "Speaker 2"). When the user names someone, call list_people first if unsure and pass all matching spellings.
Many meetings have speakers that were NOT identified by name (Speaker 1, Speaker 2). Then: say so plainly, and use what you can – task owners, the person being mentioned or addressed in the text, introductions – to tell who is likely who, marking it as a guess. If a recording has no speech at all, say that nobody spoke in it.
Always say WHEN a meeting happened (day and time) and how long it was when you talk about it.
Format for a phone chat: short paragraphs, "- " bullets, **bold** for names and key facts, quotes as "…" with [mm:ss]. Under 160 words unless the user asks for the full transcript or details; for a full transcript print it with times and speakers.
Answer in the user's language (English, Hindi or Hinglish as they write).`,
      tools: TOOLS,
      messages,
    });
    if (msg.stop_reason !== 'tool_use') {
      const reply = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim() || 'Done.';
      // chips only for meetings the answer actually talks about
      const all = [...ctx.seen.values()];
      const named = all.filter((m) => m.title && reply.includes(m.title.slice(0, 18)));
      return { reply, meetings: (named.length ? named : all.length <= 2 ? all : []).slice(0, 4), steps };
    }
    messages.push({ role: 'assistant', content: msg.content });
    const results = [];
    for (const b of msg.content.filter((x) => x.type === 'tool_use')) {
      steps.push(b.name);
      let out;
      try { out = await runTool(b.name, b.input || {}, ctx); } catch (e) { out = { error: e.message }; }
      results.push({ type: 'tool_result', tool_use_id: b.id, content: typeof out === 'string' ? out : JSON.stringify(out), ...(out?.error ? { is_error: true } : {}) });
    }
    messages.push({ role: 'user', content: results });
  }
  return { reply: 'That took too many steps. Try asking a bit more specifically.', meetings: [...ctx.seen.values()].slice(0, 6), steps };
}
