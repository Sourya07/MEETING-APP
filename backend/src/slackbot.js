// Vinxa agent for Slack: @mention it, DM it or type /vinxa, and Claude answers from your meetings –
// transcripts, notes, decisions, pending tasks and compliance results – right in the thread.
//
// Setup (one Slack app per Vinxa server): see SLACK_BOT.md. Env: SLACK_BOT_TOKEN (xoxb-…), SLACK_SIGNING_SECRET.
// Each Slack person links their own Vinxa account once with "/vinxa connect CODE" (code from the app), so the
// agent only ever reads the meetings of whoever is asking.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import * as store from './store.js';
import { DATA_DIR } from './store.js';
import { transcriptToText } from './segments.js';
import { model as claudeModel } from './claude.js';
import { readJson, writeJson } from './crypto.js';

export const slackBotEnabled = () => Boolean(process.env.SLACK_BOT_TOKEN && process.env.SLACK_SIGNING_SECRET);

// ------------------------------------------------------------------ account links: Slack user → Vinxa user
const LINKS = path.join(DATA_DIR, 'slack-links.json');
let chain = Promise.resolve();
const locked = (fn) => (chain = chain.then(fn, fn));
const readLinks = () => readJson(LINKS, { codes: {}, users: {} });
const slackKey = (team, user) => `${team}:${user}`;

/** A short one-time code the person types in Slack ("/vinxa connect K7Q2MX"). Valid 15 minutes. */
export function newLinkCode(userId) {
  return locked(async () => {
    const l = await readLinks();
    const now = Date.now();
    for (const [c, v] of Object.entries(l.codes)) if (v.exp < now || v.userId === userId) delete l.codes[c];
    const code = Array.from(crypto.randomBytes(6), (b) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
    l.codes[code] = { userId, exp: now + 15 * 60_000 };
    await writeJson(LINKS, l);
    return { code, expiresAt: new Date(now + 15 * 60_000).toISOString() };
  });
}
function redeem(code, team, user) {
  return locked(async () => {
    const l = await readLinks();
    const c = l.codes[String(code || '').toUpperCase()];
    if (!c || c.exp < Date.now()) return null;
    delete l.codes[String(code).toUpperCase()];
    l.users[slackKey(team, user)] = { userId: c.userId, at: new Date().toISOString() };
    await writeJson(LINKS, l);
    return c.userId;
  });
}
async function linkedUser(team, user) { return (await readLinks()).users[slackKey(team, user)]?.userId || null; }
export async function slackLinksFor(userId) {
  return Object.entries((await readLinks()).users).filter(([, v]) => v.userId === userId).map(([k, v]) => ({ slack: k, at: v.at }));
}
export function unlinkSlack(userId) {
  return locked(async () => {
    const l = await readLinks();
    for (const [k, v] of Object.entries(l.users)) if (v.userId === userId) delete l.users[k];
    await writeJson(LINKS, l);
  });
}

// ------------------------------------------------------------------ Slack Web API
export async function slack(method, body = {}) {
  // read methods take form fields; write methods take JSON
  const form = /^(conversations\.(members|list|info)|users\.info|auth\.test|chat\.getPermalink)$/.test(method);
  const r = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json; charset=utf-8', Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}` },
    body: form ? new URLSearchParams(Object.entries(body).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)])) : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({ ok: false, error: `http_${r.status}` }));
  if (!j.ok) throw new Error(`Slack ${method}: ${j.error}`);
  return j;
}
export const post = (channel, text, thread_ts) => slack('chat.postMessage', { channel, text, thread_ts, unfurl_links: false, mrkdwn: true });

/** Slack request signature check (HMAC-SHA256 over "v0:timestamp:body"), rejects replays older than 5 minutes. */
export function verifySlack(req) {
  const ts = Number(req.get('x-slack-request-timestamp'));
  const sig = String(req.get('x-slack-signature') || '');
  if (!ts || Math.abs(Date.now() / 1000 - ts) > 300 || !req.rawBody) return false;
  const mine = 'v0=' + crypto.createHmac('sha256', process.env.SLACK_SIGNING_SECRET).update(`v0:${ts}:${req.rawBody.toString('utf8')}`).digest('hex');
  return mine.length === sig.length && crypto.timingSafeEqual(Buffer.from(mine), Buffer.from(sig));
}

// ------------------------------------------------------------------ the agent
const mm = (t) => `${Math.floor((t || 0) / 60)}:${String(Math.floor((t || 0) % 60)).padStart(2, '0')}`;

const TOOLS = [
  { name: 'list_meetings', description: 'The user\'s meetings, newest first: id, title, date, minutes, one-line summary, open tasks, compliance score.', input_schema: { type: 'object', properties: { limit: { type: 'integer', description: 'default 10, max 30' }, search: { type: 'string', description: 'Only meetings whose title or summary contains this' } } } },
  { name: 'get_meeting_notes', description: 'Full notes of one meeting: summary, key points, decisions, action items with owners, Q&A, open questions, compliance result.', input_schema: { type: 'object', properties: { meeting_id: { type: 'string' } }, required: ['meeting_id'] } },
  { name: 'read_transcript', description: 'Read a meeting\'s transcript (timestamps + speakers) to answer questions about who said what. For long meetings it is cut at 60,000 characters.', input_schema: { type: 'object', properties: { meeting_id: { type: 'string' } }, required: ['meeting_id'] } },
  { name: 'post_full_transcript', description: 'Post the complete transcript of a meeting into the Slack thread as messages. Use when the user asks for "the transcript". Returns how many lines were posted; do not repeat the transcript in your answer.', input_schema: { type: 'object', properties: { meeting_id: { type: 'string' }, translated: { type: 'boolean', description: 'Use the translation in the notes language where available' } }, required: ['meeting_id'] } },
  { name: 'list_pending_tasks', description: 'Unfinished action items across meetings, optionally for one owner.', input_schema: { type: 'object', properties: { owner: { type: 'string' } } } },
];

async function runTool(name, input, ctx) {
  const mine = async () => (await store.listSessions()).filter((s) => s.ownerId === ctx.userId);
  const one = async (id) => { const s = await store.getSession(String(id || '')); return s && s.ownerId === ctx.userId ? s : null; };
  switch (name) {
    case 'list_meetings': {
      const q = String(input.search || '').toLowerCase();
      return (await mine()).filter((s) => !q || `${s.notes?.title || s.title} ${s.notes?.tldr || ''}`.toLowerCase().includes(q))
        .slice(0, Math.min(30, input.limit || 10)).map((s) => ({
          id: s.id, title: s.notes?.title || s.title, date: s.createdAt, minutes: Math.round((s.durationMs || 0) / 60000), status: s.status,
          tldr: s.notes?.tldr || '', openTasks: (s.notes?.actionItems || []).filter((a) => !a.done).length,
          compliance: s.compliance?.status === 'ready' ? `${s.compliance.score}% (${s.compliance.name})` : null, link: ctx.linkFor(s.id),
        }));
    }
    case 'get_meeting_notes': {
      const s = await one(input.meeting_id);
      if (!s) return { error: 'No meeting with that id' };
      const n = s.notes || {};
      return {
        title: n.title || s.title, date: s.createdAt, link: ctx.linkFor(s.id), tldr: n.tldr, keyPoints: n.keyPoints, decisions: n.decisions,
        actionItems: n.actionItems, qa: n.qa, openQuestions: n.openQuestions, speakers: (s.speakers || []).map((x) => x.name),
        compliance: s.compliance?.status === 'ready' ? { checklist: s.compliance.name, score: s.compliance.score, verdict: s.compliance.verdict, summary: s.compliance.summary, items: s.compliance.items.map((i) => ({ item: i.text, status: i.status, proof: i.evidence.map((e) => `[${mm(e.start)}] ${e.speaker}: ${e.text}`) })) } : null,
      };
    }
    case 'read_transcript': {
      const s = await one(input.meeting_id);
      if (!s) return { error: 'No meeting with that id' };
      return transcriptToText(s.transcript?.length ? s.transcript : s.liveTranscript || [], s.speakers || []).slice(0, 60_000) || '(empty transcript)';
    }
    case 'post_full_transcript': {
      const s = await one(input.meeting_id);
      if (!s) return { error: 'No meeting with that id' };
      const segs = s.transcript?.length ? s.transcript : s.liveTranscript || [];
      const name = (id) => (s.speakers || []).find((x) => x.id === id)?.name || id;
      const lines = segs.map((g) => `\`${mm(g.start)}\` *${name(g.speaker)}:* ${(input.translated && g.translation) || g.text}`);
      if (!lines.length) return { error: 'This meeting has no transcript' };
      await post(ctx.channel, `:memo: *Transcript – ${s.notes?.title || s.title}* (${lines.length} lines)`, ctx.thread);
      let buf = '';
      for (const l of lines) {
        if (buf.length + l.length > 3500) { await post(ctx.channel, buf, ctx.thread); buf = ''; }
        buf += (buf ? '\n' : '') + l;
      }
      if (buf) await post(ctx.channel, buf, ctx.thread);
      return { posted: lines.length };
    }
    case 'list_pending_tasks': {
      const o = String(input.owner || '').toLowerCase();
      return (await mine()).flatMap((s) => (s.notes?.actionItems || []).filter((a) => !a.done && (!o || (a.owner || '').toLowerCase().includes(o)))
        .map((a) => ({ task: a.task, owner: a.owner, due: a.due, priority: a.priority, meeting: s.notes?.title || s.title, link: ctx.linkFor(s.id) })));
    }
    default: return { error: `Unknown tool ${name}` };
  }
}

let client;
const anthropic = () => (client ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY }));

export async function answer(question, ctx, history = []) {
  const messages = [...history, { role: 'user', content: question }];
  for (let turn = 0; turn < 8; turn++) {
    const msg = await anthropic().messages.create({
      model: claudeModel(),
      max_tokens: 4000,
      output_config: { effort: 'low' },
      system: `You are the Vinxa agent in Slack. Vinxa records meetings and writes notes. You answer questions about the asking user's own meetings using the tools, never from memory.
Today is ${new Date().toDateString()}. "Last meeting" means the newest one. Find meeting ids with list_meetings first.
Reply in Slack mrkdwn: *bold*, "• " bullets, <url|text> links. Keep answers short (under 150 words) unless asked for detail. Quote who said what with [mm:ss] timestamps when it helps. Link the meeting.
If the user asks for a transcript, use post_full_transcript and then just say it is posted above.
Answer in the language the user writes in.`,
      tools: TOOLS,
      messages,
    });
    if (msg.stop_reason !== 'tool_use') return msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim() || 'Done.';
    messages.push({ role: 'assistant', content: msg.content });
    const results = [];
    for (const b of msg.content.filter((x) => x.type === 'tool_use')) {
      let out;
      try { out = await runTool(b.name, b.input || {}, ctx); } catch (e) { out = { error: e.message }; }
      results.push({ type: 'tool_result', tool_use_id: b.id, content: typeof out === 'string' ? out : JSON.stringify(out), ...(out?.error ? { is_error: true } : {}) });
    }
    messages.push({ role: 'user', content: results });
  }
  return 'That took too many steps – try asking more specifically.';
}

const HELP = `*Vinxa agent* – ask me about your meetings:
• \`/vinxa what did we decide in the last meeting?\`
• \`/vinxa transcript of the Acme call\`
• \`/vinxa pending tasks for Priya\`
• \`/vinxa was the last insurance call compliant?\`
You can also @mention me in a channel or send me a DM.
First time? Get a code in the Vinxa app (Me → Connected apps → Vinxa agent) and type \`/vinxa connect CODE\`.`;

/** Handle one question from Slack and reply in the channel/thread. */
async function handle({ team, user, channel, thread, text, linkFor, respond }) {
  const q = String(text || '').replace(/<@[A-Z0-9]+>/g, '').trim();
  const m = q.match(/^connect\s+([A-Z0-9]{6})$/i);
  if (m) {
    const uid = await redeem(m[1], team, user);
    return respond(uid ? ':white_check_mark: Connected! Your Vinxa meetings are now available here. Try `/vinxa what happened in my last meeting?`' : ':x: That code is wrong or expired. Get a fresh one in the Vinxa app → Me → Connected apps.');
  }
  if (!q || /^help$/i.test(q)) return respond(HELP);
  const userId = await linkedUser(team, user);
  if (!userId) return respond(`:wave: I don't know your Vinxa account yet.\nOpen the Vinxa app → *Me → Connected apps → Vinxa agent in Slack*, get a code, then type \`/vinxa connect CODE\`.`);
  try {
    const reply = await answer(q, { userId, channel, thread, linkFor });
    await respond(reply);
  } catch (e) {
    console.warn('slack agent failed:', e.message);
    await respond(`:warning: Sorry, something went wrong: ${e.message}`);
  }
}

// ------------------------------------------------------------------ Express routes
export function mountSlackBot(app, { linkFor, hooks = {} }) {
  // Events API: url_verification, @mentions in channels, direct messages
  app.post('/slack/events', (req, res) => {
    if (!slackBotEnabled()) return res.status(503).send('Slack bot is not configured');
    if (!verifySlack(req)) return res.status(401).send('bad signature');
    const b = req.body || {};
    if (b.type === 'url_verification') return res.json({ challenge: b.challenge });
    res.sendStatus(200); // Slack wants an answer within 3 s; the reply follows as a message
    if (req.get('x-slack-retry-num')) return; // already handling the first delivery
    const e = b.event || {};
    if (e.bot_id || e.subtype) return;
    // replies in an announcement thread are questions about that meeting (hooks.threadMessage answers them)
    if (e.thread_ts && e.channel_type !== 'im' && hooks.threadMessage) {
      hooks.threadMessage({ team: b.team_id, user: e.user, channel: e.channel, thread: e.thread_ts, text: e.text })
        .then((handled) => { if (!handled && e.type === 'app_mention') agentReply(); })
        .catch((err) => console.warn('thread question failed:', err.message));
      return;
    }
    if (e.type === 'message' && e.channel_type !== 'im') return; // plain channel chatter
    agentReply();
    function agentReply() {
    const isDm = e.type === 'message' && e.channel_type === 'im';
    if (e.type !== 'app_mention' && !isDm) return;
    const thread = isDm ? e.thread_ts : e.thread_ts || e.ts;
    handle({
      team: b.team_id, user: e.user, channel: e.channel, thread, text: e.text, linkFor,
      respond: (text) => post(e.channel, text, thread).catch((err) => console.warn(err.message)),
    });
    }
  });

  // Buttons (Got it, Mark done, Approve…): Slack sends a form field "payload" with JSON
  app.post('/slack/interactions', (req, res) => {
    if (!slackBotEnabled()) return res.status(503).send('Slack bot is not configured');
    if (!verifySlack(req)) return res.status(401).send('bad signature');
    let payload;
    try { payload = JSON.parse(req.body?.payload || '{}'); } catch { return res.sendStatus(400); }
    res.sendStatus(200);
    hooks.interaction?.(payload).catch((err) => console.warn('slack button failed:', err.message));
  });

  // Slash command: /vinxa <question>
  app.post('/slack/commands', (req, res) => {
    if (!slackBotEnabled()) return res.status(503).send('Slack bot is not configured');
    if (!verifySlack(req)) return res.status(401).send('bad signature');
    const p = req.body || {};
    const q = String(p.text || '').trim();
    const quick = !q || /^help$/i.test(q) || /^connect\s/i.test(q);
    res.json({ response_type: 'ephemeral', text: quick ? '…' : `:hourglass_flowing_sand: Looking through your meetings: _${q.slice(0, 200)}_` });
    // answers go to the channel so the team sees them; a channel the bot isn't in falls back to a private reply
    let thread;
    const respond = async (text) => {
      if (!quick) {
        try {
          if (!thread) { const r = await post(p.channel_id, `<@${p.user_id}> asked: _${q.slice(0, 300)}_`); thread = r.ts; }
          await post(p.channel_id, text, thread);
          return;
        } catch { /* not_in_channel etc. */ }
      }
      await fetch(p.response_url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ response_type: 'ephemeral', replace_original: true, text }) }).catch(() => {});
    };
    (async () => {
      if (!quick) { try { const r = await post(p.channel_id, `<@${p.user_id}> asked: _${q.slice(0, 300)}_`); thread = r.ts; } catch {} }
      handle({ team: p.team_id, user: p.user_id, channel: p.channel_id, thread, text: q, linkFor, respond });
    })();
  });

  // Slack app manifest with this server's public URL filled in: paste it at api.slack.com/apps → Create from manifest
  app.get('/slack/manifest', (req, res) => {
    const base = String(req.query.base || process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
    res.json({
      display_information: { name: 'Vinxa', description: 'Ask about your meetings: transcripts, notes, tasks, compliance.', background_color: '#000000' },
      features: {
        app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: false },
        bot_user: { display_name: 'Vinxa', always_online: true },
        slash_commands: [{ command: '/vinxa', url: `${base}/slack/commands`, description: 'Ask Vinxa about your meetings', usage_hint: 'what did we decide in the last meeting?', should_escape: false }],
      },
      oauth_config: { scopes: { bot: ['app_mentions:read', 'chat:write', 'chat:write.public', 'commands', 'im:history', 'im:read', 'im:write', 'channels:read', 'groups:read', 'channels:history', 'groups:history', 'users:read'] } },
      settings: {
        event_subscriptions: { request_url: `${base}/slack/events`, bot_events: ['app_mention', 'message.im', 'message.channels', 'message.groups'] },
        interactivity: { is_enabled: true, request_url: `${base}/slack/interactions` },
        org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false,
      },
    });
  });
}
