// Team integrations: send an edited "team update" (important notes only) to Slack, Discord or any custom webhook,
// @mention the people who were given tasks so they get a notification, and nudge them daily about pending tasks.
// Each account keeps its own webhook URLs and team directory in data/integrations.json. Full URLs never go back to the app.
import fs from 'node:fs/promises';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import { DATA_DIR } from './store.js';

const FILE = path.join(DATA_DIR, 'integrations.json');
let chain = Promise.resolve();
const locked = (fn) => (chain = chain.then(fn, fn));
const readAll = async () => { try { return JSON.parse(await fs.readFile(FILE, 'utf8')); } catch { return {}; } };

export const TARGETS = {
  slack: { label: 'Slack', re: /^https:\/\/hooks\.slack\.com\/(services|workflows|triggers)\/[A-Za-z0-9/_-]+$/ },
  discord: { label: 'Discord', re: /^https:\/\/(discord|discordapp)\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+$/ },
  custom: { label: 'Webhook', re: /^https:\/\/[^\s/$.?#][^\s]*$/ }, // any https URL, private addresses refused at send time
};

export class IntegrationError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

export async function getConfig(userId) { return (await readAll())[userId] || {}; }

const mask = (url) => (url ? `…${url.slice(-6)}` : null);
/** What the app may see: which targets are connected, never the full secret URL. */
export function publicConfig(c) {
  const t = (k) => ({ connected: Boolean(c[k]?.url), name: c[k]?.name || '', hint: k === 'custom' && c[k]?.url ? new URL(c[k].url).host : mask(c[k]?.url) });
  return {
    slack: t('slack'), discord: t('discord'), custom: t('custom'),
    people: c.people || [],
    reminders: { enabled: Boolean(c.reminders?.enabled), hour: c.reminders?.hour ?? 10, lastSent: c.reminders?.lastSent || null },
  };
}

const cleanPerson = (p) => ({
  name: String(p?.name || '').trim().slice(0, 60),
  slack: String(p?.slack || '').trim().replace(/^<@|>$/g, '').slice(0, 20), // Slack member ID, e.g. U04ABCD1234
  discord: String(p?.discord || '').trim().replace(/^<@|>$/g, '').replace(/\D/g, '').slice(0, 22), // Discord user ID
  email: String(p?.email || '').trim().slice(0, 120),
});

/** body: { slack|discord|custom?: {url, name} | null, people?: [{name, slack, discord, email}], reminders?: {enabled, hour} } */
export function saveConfig(userId, body) {
  return locked(async () => {
    const all = await readAll();
    const c = all[userId] || {};
    for (const key of Object.keys(TARGETS)) {
      if (!(key in body)) continue;
      const v = body[key];
      if (v === null) { delete c[key]; continue; }
      const url = String(v.url || '').trim();
      const name = String(v.name || '').trim().replace(/^#/, '').slice(0, 60);
      if (url) {
        if (!TARGETS[key].re.test(url)) throw new IntegrationError(400, `That doesn't look like a ${TARGETS[key].label} URL (it must start with https://)`);
        c[key] = { url, name };
      } else if (c[key]) c[key].name = name;
    }
    if (Array.isArray(body.people)) c.people = body.people.map(cleanPerson).filter((p) => p.name).slice(0, 100);
    if (body.reminders) {
      const hour = Math.min(23, Math.max(0, Number(body.reminders.hour ?? c.reminders?.hour ?? 10) | 0));
      c.reminders = { ...c.reminders, enabled: Boolean(body.reminders.enabled), hour };
    }
    all[userId] = c;
    await fs.writeFile(FILE, JSON.stringify(all, null, 2));
    return c;
  });
}

async function markReminded(userId, day) {
  return locked(async () => {
    const all = await readAll();
    if (!all[userId]) return;
    all[userId].reminders = { ...all[userId].reminders, lastSent: day };
    await fs.writeFile(FILE, JSON.stringify(all, null, 2));
  });
}

// ------------------------------------------------------------------ team directory: task owner → person
const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').trim();
/** Match "Priya" or "Priya S." in a task owner to someone in the team directory (full name, then first name). */
export function findPerson(people = [], owner) {
  const o = norm(owner);
  if (!o || o === 'unassigned') return null;
  return people.find((p) => norm(p.name) === o)
    || people.find((p) => o.split(' ')[0] === norm(p.name).split(' ')[0])
    || people.find((p) => o.includes(norm(p.name)) || norm(p.name).includes(o))
    || null;
}

// ------------------------------------------------------------------ drafts
const clock = (sec) => { const s = Math.max(0, Math.round(sec || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/** A quick "important only" draft without AI: summary, top highlights, decisions. Tasks go in the assignment list. */
export function quickDraft(s) {
  const n = s.notes || {};
  const out = [];
  if (n.tldr) out.push(n.tldr);
  const important = (n.highlights || []).filter((h) => h.importance !== 'normal').map((h) => h.text);
  const points = (important.length ? important : n.keyPoints || []).slice(0, 4);
  if (points.length) out.push(`*Key points*\n${points.map((p) => `• ${p}`).join('\n')}`);
  if (n.decisions?.length) out.push(`*Decisions*\n${n.decisions.slice(0, 4).map((d) => `• ${d.text}`).join('\n')}`);
  if (n.openQuestions?.length) out.push(`*Open questions*\n${n.openQuestions.slice(0, 2).map((q) => `• ${q}`).join('\n')}`);
  return out.join('\n\n');
}

/** Lines the person flagged while recording, or the transcript around critical highlights – to quote in an update. */
export function importantLines(s) {
  const segs = s.transcript?.length ? s.transcript : s.liveTranscript || [];
  const name = (id) => (s.speakers || []).find((x) => x.id === id)?.name || id || 'Speaker';
  return segs.map((g) => ({ id: g.id, at: clock(g.start), speaker: name(g.speaker), text: g.text }));
}

// ------------------------------------------------------------------ message → each app
/**
 * message: { kind: 'meeting_update' | 'task_reminder', title, body (Slack-style: *bold*, • bullets, <url|text>), link?,
 *            assignments: [{ owner, task, due, priority, meeting? }], meetingId? }
 */
const mention = (people, owner, target) => {
  const p = findPerson(people, owner);
  if (target === 'slack' && p?.slack) return `<@${p.slack}>`;
  if (target === 'discord' && p?.discord) return `<@${p.discord}>`;
  return `*${owner || 'Unassigned'}*`;
};
const taskLine = (a, who) => `${a.priority === 'high' ? '🔴 ' : ''}${who}: ${a.task}${a.due ? ` _(due ${a.due})_` : ''}${a.meeting ? ` · ${a.meeting}` : ''}`;
const toDiscordMd = (t) => t.replace(/<(https?:[^|>]+)\|([^>]+)>/g, '[$2]($1)').replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1**$2**');

function toSlack(m, people) {
  const blocks = [{ type: 'header', text: { type: 'plain_text', text: m.title.slice(0, 150), emoji: true } }];
  const pushText = (txt) => {
    let buf = '';
    for (const line of txt.split('\n')) {
      if (buf.length + line.length + 1 > 2900) { blocks.push({ type: 'section', text: { type: 'mrkdwn', text: buf } }); buf = ''; }
      buf += (buf ? '\n' : '') + line;
    }
    if (buf.trim()) blocks.push({ type: 'section', text: { type: 'mrkdwn', text: buf } });
  };
  if (m.body) pushText(m.body);
  if (m.assignments?.length) {
    blocks.push({ type: 'divider' });
    pushText(`*${m.kind === 'task_reminder' ? 'Pending tasks' : 'Assignments'}*\n${m.assignments.map((a) => `• ${taskLine(a, mention(people, a.owner, 'slack'))}`).join('\n')}`);
  }
  if (m.link) blocks.push({ type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Open full notes' }, url: m.link }] });
  blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: 'Sent from *Vinxa* · the meeting fits in your pocket' }] });
  return { text: m.title, blocks: blocks.slice(0, 50) };
}

function toDiscord(m, people) {
  const ids = [...new Set((m.assignments || []).map((a) => findPerson(people, a.owner)?.discord).filter(Boolean))];
  const fields = [];
  if (m.assignments?.length) {
    let v = '';
    for (const a of m.assignments) {
      const line = `• ${toDiscordMd(taskLine(a, mention(people, a.owner, 'discord')))}\n`;
      if (v.length + line.length > 1000) { fields.push({ name: fields.length ? '…' : 'Assignments', value: v }); v = ''; }
      v += line;
    }
    if (v) fields.push({ name: fields.length ? '…' : (m.kind === 'task_reminder' ? 'Pending tasks' : 'Assignments'), value: v });
  }
  return {
    username: 'Vinxa',
    // mentions only ping from plain content, not from inside an embed
    content: ids.length ? `${ids.map((id) => `<@${id}>`).join(' ')} you have tasks from this meeting 👇` : undefined,
    allowed_mentions: { users: ids },
    embeds: [{ title: m.title.slice(0, 256), description: toDiscordMd(m.body || '').slice(0, 4000) || undefined, url: m.link, color: 0x1d9bf0, fields: fields.slice(0, 25), footer: { text: 'Sent from Vinxa' } }],
  };
}

/** Generic JSON for any webhook (Zapier, Make, n8n, Google Chat, Teams workflows…). `text` keeps simple receivers happy. */
function toCustom(m, people) {
  const plain = (t) => t.replace(/<(https?:[^|>]+)\|([^>]+)>/g, '$2 ($1)');
  const lines = (m.assignments || []).map((a) => `• ${a.owner || 'Unassigned'}: ${a.task}${a.due ? ` (due ${a.due})` : ''}`);
  return {
    source: 'vinxa', type: m.kind, title: m.title, meetingId: m.meetingId, link: m.link, sentAt: new Date().toISOString(),
    text: [`*${m.title}*`, plain(m.body || ''), lines.length ? `Assignments:\n${lines.join('\n')}` : '', m.link || ''].filter(Boolean).join('\n\n'),
    body: m.body,
    assignments: (m.assignments || []).map((a) => { const p = findPerson(people, a.owner); return { ...a, meeting: a.meeting ? plain(a.meeting) : undefined, email: p?.email || null, slackId: p?.slack || null, discordId: p?.discord || null }; }),
  };
}

// refuse webhooks that point at this machine or the private network (SSRF guard for custom URLs)
function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const x = ip.toLowerCase();
  return x === '::1' || x === '::' || x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe80') || (x.startsWith('::ffff:') && privateIp(x.slice(7)));
}
async function assertPublic(url) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => privateIp(a.address))) throw new Error('This webhook points at a private address, which is not allowed');
}

async function post(url, body) {
  let r = null, err = null;
  for (let attempt = 0; attempt < 3 && !(r && r.ok); attempt++) {
    if (attempt) await new Promise((ok) => setTimeout(ok, 700 * attempt));
    try { r = await fetch(url, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', 'User-Agent': 'Vinxa-Webhook/1.0' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) }); err = null; }
    catch (e) { err = e; r = null; }
    if (r && r.status >= 400 && r.status < 500 && r.status !== 429) break;
  }
  if (!r || !r.ok) throw new Error(err ? err.message : `${r.status} ${(await r.text().catch(() => '')).slice(0, 120)}`);
}

/** Send a message to each requested target. Returns { sent: ['slack'], failed: [{target, error}], mentioned: [...] }. */
export async function send(config, targets, message) {
  const want = (targets?.length ? targets : Object.keys(TARGETS)).filter((t) => TARGETS[t] && config[t]?.url);
  if (!want.length) throw new IntegrationError(400, 'Connect Slack, Discord or a webhook first (Me → Settings → Connected apps)');
  const people = config.people || [];
  const sent = [], failed = [];
  await Promise.all(want.map(async (t) => {
    try {
      if (t === 'custom') await assertPublic(config.custom.url);
      await post(config[t].url, t === 'slack' ? toSlack(message, people) : t === 'discord' ? toDiscord(message, people) : toCustom(message, people));
      sent.push(t);
    } catch (e) { failed.push({ target: t, error: e.message }); }
  }));
  const mentioned = [...new Set((message.assignments || []).map((a) => findPerson(people, a.owner)?.name).filter(Boolean))];
  return { sent, failed, mentioned };
}

/** Pending tasks of these meetings as a reminder message, or null when nothing is pending. */
export function reminderMessage(sessions, linkFor, owner) {
  const assignments = sessions.flatMap((s) => (s.notes?.actionItems || [])
    .filter((a) => !a.done && (!owner || norm(a.owner).includes(norm(owner))))
    .map((a) => ({ owner: a.owner, task: a.task, due: a.due, priority: a.priority, meeting: `<${linkFor(s.id)}|${s.notes?.title || s.title}>` })));
  if (!assignments.length) return null;
  assignments.sort((a, b) => norm(a.owner).localeCompare(norm(b.owner)));
  return {
    kind: 'task_reminder',
    title: `⏰ ${assignments.length} pending task${assignments.length === 1 ? '' : 's'}`,
    body: 'A friendly nudge from Vinxa. Tick tasks off in the app once they are done.',
    assignments,
  };
}

/** Daily nudge: once a day at each account's chosen hour (server's local time). */
export function startReminderLoop({ sessionsFor, linkFor, log = console.log }) {
  const tick = async () => {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    for (const [userId, c] of Object.entries(await readAll())) {
      if (!c.reminders?.enabled || c.reminders.lastSent === day || now.getHours() !== c.reminders.hour) continue;
      if (!Object.keys(TARGETS).some((t) => c[t]?.url)) continue;
      try {
        const msg = reminderMessage(await sessionsFor(userId), linkFor);
        if (msg) { const r = await send(c, null, msg); log(`daily reminder for ${userId}: sent to ${r.sent.join(', ') || 'nothing'}`); }
        await markReminded(userId, day);
      } catch (e) { log(`daily reminder for ${userId} failed: ${e.message}`); }
    }
  };
  const t = setInterval(() => tick().catch(() => {}), 60_000);
  t.unref?.();
  return t;
}
