// Announcements: a meeting brief sent to one or more channels, then tracked.
//  • Slack (via the Vinxa bot): "✅ Got it" and per-task "Mark done" buttons, who acknowledged, questions in the
//    thread answered from the meeting, automatic DM nudges to people who haven't acknowledged.
//  • Slack/Discord/Teams/webhook/email: delivered + link opens tracked.
//  • Optional: scheduled send, approval by a manager in Slack, a different language per channel.
//  • Weekly digest of all meetings to the connected channels.
// Stored in data/announcements.json.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import * as store from './store.js';
import { DATA_DIR } from './store.js';
import { slack, post, slackBotEnabled } from './slackbot.js';
import { getConfig, send as sendWebhook, findPerson, TARGETS, allConfigs, markDigest } from './integrations.js';
import { translateUpdate, askMeeting, weeklyDigest, claudeEnabled } from './claude.js';
import { LANGS } from './lang.js';
import { readJson, writeJson } from './crypto.js';

const FILE = path.join(DATA_DIR, 'announcements.json');
let chain = Promise.resolve();
const locked = (fn) => (chain = chain.then(fn, fn));
const readAll = () => readJson(FILE, {});
const writeAll = (all) => writeJson(FILE, all);
export class AnnounceError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

export async function getAnnouncement(id) { return (await readAll())[id] || null; }
/** Change one announcement under the file lock. */
function update(id, fn) {
  return locked(async () => {
    const all = await readAll();
    if (!all[id]) return null;
    await fn(all[id]);
    await writeAll(all);
    return all[id];
  });
}

const sessionLink = (a) => (a.sessionId ? `${a.baseUrl}/s/${a.sessionId}?a=${a.id}` : null);

// ------------------------------------------------------------------ create
/**
 * body: { sessionId?, title, text, actionIds?, destinations: [{ type: 'slackbot', channel, channelName?, lang? } | { type: 'slack'|'discord'|'teams'|'custom'|'email', lang? }],
 *         ackRequired?, nudgeAfterHours?, scheduleAt?, approver?: { name, slack } }
 */
export async function createAnnouncement(user, body, baseUrl) {
  const s = body.sessionId ? await store.getSession(String(body.sessionId)) : null;
  if (body.sessionId && (!s || s.ownerId !== user.id)) throw new AnnounceError(404, 'Meeting not found');
  const cfg = await getConfig(user.id);
  const text = String(body.text || '').trim().slice(0, 6000);
  const items = (s?.notes?.actionItems || []).filter((x) => (body.actionIds || []).includes(x.id));
  if (!text && !items.length) throw new AnnounceError(400, 'Write something to send');

  const destinations = (Array.isArray(body.destinations) ? body.destinations : []).slice(0, 10).map((d) => ({
    type: String(d.type || ''), channel: String(d.channel || '').replace(/[^A-Z0-9]/gi, '').slice(0, 20), channelName: String(d.channelName || '').slice(0, 80),
    lang: LANGS[d.lang] ? d.lang : null,
  })).filter((d) => (d.type === 'slackbot' ? slackBotEnabled() && d.channel : TARGETS[d.type] && cfg[d.type]?.url));
  if (!destinations.length) throw new AnnounceError(400, 'Pick at least one connected channel');

  const scheduleAt = body.scheduleAt && Date.parse(body.scheduleAt) > Date.now() + 30_000 ? new Date(body.scheduleAt).toISOString() : null;
  const approver = body.approver?.slack && slackBotEnabled() ? { name: String(body.approver.name || '').slice(0, 60), slack: String(body.approver.slack).replace(/[^A-Z0-9]/gi, '') } : null;

  const a = {
    id: `an_${crypto.randomBytes(5).toString('hex')}`, ownerId: user.id, ownerName: user.name, baseUrl,
    sessionId: s?.id || null, title: String(body.title || s?.notes?.title || s?.title || 'Announcement').slice(0, 150), text,
    assignments: items.map((x) => ({ actionId: x.id, owner: x.owner, task: x.task, due: x.due, priority: x.priority })),
    destinations, ackRequired: body.ackRequired !== false, nudgeAfterHours: Math.max(0, Math.min(168, Number(body.nudgeAfterHours ?? 24) || 0)),
    scheduleAt, approver, status: approver ? 'pending_approval' : scheduleAt ? 'scheduled' : 'sending',
    createdAt: new Date().toISOString(), deliveries: [], audience: {}, acks: {}, opens: 0, taskEvents: [], questions: [], nudges: [], translations: {},
  };
  await locked(async () => { const all = await readAll(); all[a.id] = a; await writeAll(all); });
  if (approver) await askApproval(a);
  else if (!scheduleAt) await deliver(a.id);
  return getAnnouncement(a.id);
}

// ------------------------------------------------------------------ Slack message with buttons
const pendingOf = (a) => Object.keys(a.audience).filter((u) => !a.acks[u]);

async function tasksState(a) {
  const s = a.sessionId ? await store.getSession(a.sessionId) : null;
  const byId = new Map((s?.notes?.actionItems || []).map((x) => [x.id, x]));
  return a.assignments.map((t) => ({ ...t, done: Boolean(byId.get(t.actionId)?.done) }));
}

async function slackBlocks(a, text, people) {
  const blocks = [{ type: 'header', text: { type: 'plain_text', text: `📣 ${a.title}`.slice(0, 150), emoji: true } }];
  let buf = '';
  for (const line of text.split('\n')) {
    if (buf.length + line.length + 1 > 2900) { blocks.push({ type: 'section', text: { type: 'mrkdwn', text: buf } }); buf = ''; }
    buf += (buf ? '\n' : '') + line;
  }
  if (buf.trim()) blocks.push({ type: 'section', text: { type: 'mrkdwn', text: buf } });
  const tasks = await tasksState(a);
  if (tasks.length) {
    blocks.push({ type: 'divider' }, { type: 'section', text: { type: 'mrkdwn', text: '*Assignments*' } });
    for (const t of tasks.slice(0, 15)) {
      const p = findPerson(people, t.owner);
      const who = p?.slack ? `<@${p.slack}>` : `*${t.owner || 'Unassigned'}*`;
      blocks.push({
        type: 'section',
        text: { type: 'mrkdwn', text: `${t.done ? '✅ ~' : t.priority === 'high' ? '🔴 ' : '• '}${who}: ${t.task}${t.due ? ` _(due ${t.due})_` : ''}${t.done ? '~' : ''}` },
        ...(t.done ? {} : { accessory: { type: 'button', action_id: 'vx_done', text: { type: 'plain_text', text: 'Mark done' }, value: `${a.id}|${t.actionId}` } }),
      });
    }
  }
  const buttons = [];
  if (a.ackRequired) buttons.push({ type: 'button', action_id: 'vx_ack', style: 'primary', text: { type: 'plain_text', text: '✅ Got it' }, value: a.id });
  const link = sessionLink(a);
  if (link) buttons.push({ type: 'button', action_id: 'vx_open', text: { type: 'plain_text', text: 'Open full notes' }, url: link });
  if (buttons.length) blocks.push({ type: 'actions', elements: buttons });
  const total = Object.keys(a.audience).length;
  const acked = Object.keys(a.acks).length;
  const doneN = tasks.filter((t) => t.done).length;
  const bits = [a.ackRequired && total ? `✅ ${acked} of ${total} acknowledged` : '', tasks.length ? `☑️ ${doneN}/${tasks.length} tasks done` : '', 'Reply in the thread to ask about this meeting', `from ${a.ownerName || 'Vinxa'}`];
  blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: bits.filter(Boolean).join('  ·  ') }] });
  return blocks.slice(0, 50);
}

async function channelAudience(channel) {
  const ids = [];
  let cursor;
  do {
    const r = await slack('conversations.members', { channel, limit: 200, cursor });
    ids.push(...r.members);
    cursor = r.response_metadata?.next_cursor;
  } while (cursor && ids.length < 400);
  const me = (await slack('auth.test', {})).user_id;
  const out = {};
  for (let i = 0; i < Math.min(ids.length, 200); i += 10) {
    await Promise.all(ids.slice(i, i + 10).filter((u) => u !== me).map(async (u) => {
      try { const r = await slack('users.info', { user: u }); if (!r.user.is_bot && !r.user.deleted) out[u] = r.user.real_name || r.user.name; } catch {}
    }));
  }
  return out;
}

async function textIn(a, lang) {
  if (!lang || !claudeEnabled()) return a.text;
  if (a.translations[lang]) return a.translations[lang];
  const t = await translateUpdate(a.text, lang);
  await update(a.id, (x) => { x.translations[lang] = t; });
  a.translations[lang] = t;
  return t;
}

/** Send to every destination now. */
export async function deliver(id) {
  const a = await update(id, (x) => { x.status = 'sending'; });
  if (!a) return null;
  const cfg = await getConfig(a.ownerId);
  const people = cfg.people || [];
  const deliveries = [];
  let audience = {};
  for (const d of a.destinations) {
    const out = { type: d.type, channel: d.channel, channelName: d.channelName, lang: d.lang, ok: false };
    try {
      const text = await textIn(a, d.lang);
      if (d.type === 'slackbot') {
        const r = await slack('chat.postMessage', { channel: d.channel, text: `📣 ${a.title}`, blocks: await slackBlocks({ ...a, audience }, text, people), unfurl_links: false });
        out.channel = r.channel; out.ts = r.ts;
        out.permalink = (await slack('chat.getPermalink', { channel: r.channel, message_ts: r.ts }).catch(() => null))?.permalink || null;
        if (a.ackRequired) audience = { ...audience, ...(await channelAudience(r.channel).catch(() => ({}))) };
      } else {
        const r = await sendWebhook(cfg, [d.type], {
          kind: 'meeting_update', title: `📣 ${a.title}`, meetingId: a.sessionId, link: sessionLink(a), body: text,
          assignments: a.assignments.map(({ owner, task, due, priority }) => ({ owner, task, due, priority })),
        });
        if (!r.sent.length) throw new Error(r.failed[0]?.error || 'not delivered');
      }
      out.ok = true;
    } catch (e) { out.error = e.message; }
    deliveries.push(out);
  }
  const done = await update(id, (x) => {
    x.deliveries = deliveries; x.audience = audience; x.sentAt = new Date().toISOString();
    x.status = deliveries.some((o) => o.ok) ? 'sent' : 'failed';
  });
  // the audience is known only after posting: refresh the Slack messages so they show "0 of N acknowledged"
  if (Object.keys(audience).length) await refreshSlackMessages(done).catch(() => {});
  if (done.sessionId) await store.updateSession(done.sessionId, (s) => { (s.pushes ||= []).push({ at: done.sentAt, via: 'announcement', sent: deliveries.filter((o) => o.ok).map((o) => o.type), announcementId: done.id }); });
  return done;
}

async function refreshSlackMessages(a) {
  const people = (await getConfig(a.ownerId)).people || [];
  for (const d of a.deliveries.filter((o) => o.type === 'slackbot' && o.ts)) {
    const text = d.lang ? a.translations[d.lang] || a.text : a.text;
    await slack('chat.update', { channel: d.channel, ts: d.ts, text: `📣 ${a.title}`, blocks: await slackBlocks(a, text, people) }).catch((e) => console.warn(e.message));
  }
}

// ------------------------------------------------------------------ approval, nudges
async function askApproval(a) {
  const where = a.destinations.map((d) => (d.type === 'slackbot' ? `#${d.channelName || d.channel}` : TARGETS[d.type].label)).join(', ');
  const when = a.scheduleAt ? `on ${new Date(a.scheduleAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}` : 'as soon as you approve';
  await slack('chat.postMessage', {
    channel: a.approver.slack, text: `Approval needed: ${a.title}`,
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: '📝 Approval needed', emoji: true } },
      { type: 'section', text: { type: 'mrkdwn', text: `*${a.ownerName}* wants to post *${a.title}* to ${where}, ${when}.` } },
      { type: 'section', text: { type: 'mrkdwn', text: a.text.slice(0, 2900) || '_(tasks only)_' } },
      { type: 'actions', elements: [
        { type: 'button', action_id: 'vx_approve', style: 'primary', text: { type: 'plain_text', text: 'Approve' }, value: a.id },
        { type: 'button', action_id: 'vx_reject', style: 'danger', text: { type: 'plain_text', text: 'Reject' }, value: a.id },
      ] },
    ],
  });
}

/** DM everyone in the channel who hasn't pressed "Got it" yet. */
export async function nudge(id, auto = false) {
  const a = await getAnnouncement(id);
  if (!a || a.status !== 'sent') throw new AnnounceError(400, 'Only a sent announcement can be nudged');
  if (!slackBotEnabled()) throw new AnnounceError(400, 'Nudges need the Vinxa bot in Slack');
  const pending = pendingOf(a).slice(0, 100);
  const link = a.deliveries.find((d) => d.permalink)?.permalink;
  let sent = 0;
  for (const u of pending) {
    try {
      await slack('chat.postMessage', {
        channel: u, text: `Reminder: please read "${a.title}"`,
        blocks: [
          { type: 'section', text: { type: 'mrkdwn', text: `👋 Reminder from *${a.ownerName}*: please read *${a.title}*${link ? ` (<${link}|open the post>)` : ''} and confirm.` } },
          { type: 'actions', elements: [{ type: 'button', action_id: 'vx_ack', style: 'primary', text: { type: 'plain_text', text: '✅ Got it' }, value: a.id }] },
        ],
      });
      sent++;
    } catch (e) { console.warn('nudge failed:', e.message); }
  }
  return update(id, (x) => { x.nudges.push({ at: new Date().toISOString(), count: sent, auto }); });
}

// ------------------------------------------------------------------ Slack callbacks
const respondTo = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});

export async function onSlackInteraction(p) {
  if (p.type !== 'block_actions') return;
  const act = p.actions?.[0];
  if (!act) return;
  const user = p.user?.id;
  const name = p.user?.name || p.user?.username || user;
  const [annId, actionId] = String(act.value || '').split('|');
  const a = annId ? await getAnnouncement(annId) : null;
  if (!a && act.action_id !== 'vx_open') return respondTo(p.response_url, { response_type: 'ephemeral', replace_original: false, text: 'This announcement no longer exists.' });

  if (act.action_id === 'vx_ack') {
    const real = a.audience[user] || name;
    const x = await update(a.id, (y) => { y.acks[user] = { name: real, at: new Date().toISOString() }; if (!y.audience[user]) y.audience[user] = real; });
    const inDm = p.channel?.id?.startsWith('D');
    await respondTo(p.response_url, inDm
      ? { replace_original: true, text: `✅ Thanks, you acknowledged "${a.title}".` }
      : { response_type: 'ephemeral', replace_original: false, text: `✅ Thanks ${real}, noted.` });
    await refreshSlackMessages(x);
  } else if (act.action_id === 'vx_done') {
    if (!a.sessionId) return;
    const s = await store.updateSession(a.sessionId, (y) => {
      const item = (y.notes?.actionItems || []).find((t) => t.id === actionId);
      if (item) { item.done = true; item.doneBy = `${name} (Slack)`; item.doneAt = new Date().toISOString(); }
    });
    const task = s?.notes?.actionItems?.find((t) => t.id === actionId);
    const x = await update(a.id, (y) => { y.taskEvents.push({ actionId, by: name, slack: user, at: new Date().toISOString(), status: 'done' }); });
    await respondTo(p.response_url, { response_type: 'ephemeral', replace_original: false, text: `☑️ Marked done: ${task?.task || 'task'}` });
    await refreshSlackMessages(x);
  } else if (act.action_id === 'vx_approve' || act.action_id === 'vx_reject') {
    if (user !== a.approver?.slack) return respondTo(p.response_url, { response_type: 'ephemeral', replace_original: false, text: `Only ${a.approver?.name || 'the approver'} can decide this.` });
    if (a.status !== 'pending_approval') return respondTo(p.response_url, { replace_original: true, text: `Already decided (${a.status}).` });
    const ok = act.action_id === 'vx_approve';
    await update(a.id, (y) => {
      y.approval = { by: name, at: new Date().toISOString(), decision: ok ? 'approved' : 'rejected' };
      y.status = !ok ? 'rejected' : y.scheduleAt && Date.parse(y.scheduleAt) > Date.now() ? 'scheduled' : 'sending';
    });
    await respondTo(p.response_url, { replace_original: true, text: ok ? `✅ Approved "${a.title}"${a.scheduleAt && Date.parse(a.scheduleAt) > Date.now() ? ' – it goes out at the scheduled time.' : ' – posting now.'}` : `❌ Rejected "${a.title}".` });
    if (ok && !(a.scheduleAt && Date.parse(a.scheduleAt) > Date.now())) await deliver(a.id);
  }
}

/** A reply in an announcement thread: answer it from that meeting only. Returns true when it was ours. */
export async function onSlackThreadMessage({ user, channel, thread, text }) {
  const all = await readAll();
  const a = Object.values(all).find((x) => x.deliveries?.some((d) => d.type === 'slackbot' && d.channel === channel && d.ts === thread));
  if (!a) return false;
  const q = String(text || '').replace(/<@[A-Z0-9]+>/g, '').trim();
  if (q.length < 3) return true;
  const s = a.sessionId ? await store.getSession(a.sessionId) : null;
  let reply;
  try {
    reply = s && claudeEnabled() ? await askMeeting({ session: s, question: q }) : 'I can only answer questions about announcements that come from a recorded meeting.';
  } catch (e) { reply = `Sorry, I couldn't answer that: ${e.message}`; }
  await post(channel, reply, thread);
  await update(a.id, (x) => { x.questions.push({ user, name: x.audience[user] || user, text: q.slice(0, 500), answer: reply.slice(0, 2000), at: new Date().toISOString() }); });
  return true;
}

/** Someone opened the full notes from an announcement link. Link preview bots are not counted. */
export async function recordOpen(annId, sessionId, userAgent = '') {
  if (!/^an_[a-f0-9]{10}$/.test(String(annId || '')) || /bot|slack|discord|preview|facebookexternalhit|whatsapp|teams/i.test(userAgent)) return;
  await update(annId, (x) => { if (x.sessionId === sessionId) { x.opens = (x.opens || 0) + 1; x.lastOpenAt = new Date().toISOString(); } });
}

// ------------------------------------------------------------------ read for the app
export async function summary(a) {
  const tasks = await tasksState(a);
  const total = Object.keys(a.audience || {}).length;
  return {
    id: a.id, title: a.title, sessionId: a.sessionId, status: a.status, createdAt: a.createdAt, sentAt: a.sentAt || null, scheduleAt: a.scheduleAt,
    channels: a.destinations.map((d) => (d.type === 'slackbot' ? `#${d.channelName || d.channel}` : TARGETS[d.type]?.label || d.type)),
    ackRequired: a.ackRequired, acked: Object.keys(a.acks || {}).length, audience: total,
    opens: a.opens || 0, tasksDone: tasks.filter((t) => t.done).length, tasks: tasks.length, questions: (a.questions || []).length,
    approval: a.approver ? { name: a.approver.name, decision: a.approval?.decision || 'pending' } : null,
  };
}
export async function detail(a) {
  const tasks = await tasksState(a);
  return {
    ...(await summary(a)), text: a.text, nudgeAfterHours: a.nudgeAfterHours, deliveries: a.deliveries,
    acknowledged: Object.entries(a.acks || {}).map(([id, v]) => ({ id, ...v })).sort((x, y) => x.at.localeCompare(y.at)),
    pending: pendingOf(a).map((id) => ({ id, name: a.audience[id] })),
    taskList: tasks, questionsList: a.questions || [], nudges: a.nudges || [], lastOpenAt: a.lastOpenAt || null,
  };
}
export async function listFor(userId) {
  const all = Object.values(await readAll()).filter((a) => a.ownerId === userId).sort((x, y) => y.createdAt.localeCompare(x.createdAt));
  return Promise.all(all.slice(0, 100).map(summary));
}
export async function remove(userId, id) {
  return locked(async () => { const all = await readAll(); if (all[id]?.ownerId === userId) { delete all[id]; await writeAll(all); } });
}
export async function cancel(userId, id) {
  const a = await getAnnouncement(id);
  if (!a || a.ownerId !== userId) throw new AnnounceError(404, 'Not found');
  if (!['scheduled', 'pending_approval'].includes(a.status)) throw new AnnounceError(400, 'Only scheduled or waiting announcements can be cancelled');
  return update(id, (x) => { x.status = 'cancelled'; });
}

export async function slackChannels() {
  if (!slackBotEnabled()) return [];
  const out = [];
  let cursor;
  do {
    const r = await slack('conversations.list', { types: 'public_channel,private_channel', exclude_archived: true, limit: 200, cursor });
    out.push(...r.channels.map((c) => ({ id: c.id, name: c.name, private: c.is_private, member: c.is_member, members: c.num_members })));
    cursor = r.response_metadata?.next_cursor;
  } while (cursor && out.length < 600);
  return out.sort((x, y) => Number(y.member) - Number(x.member) || x.name.localeCompare(y.name));
}

// ------------------------------------------------------------------ weekly digest
export async function sendDigest(userId, cfg, baseUrl) {
  const since = Date.now() - 7 * 86400_000;
  const sessions = (await store.listSessions()).filter((s) => s.ownerId === userId && s.notes && Date.parse(s.createdAt) >= since);
  if (!sessions.length) return { sent: [], nothing: true };
  const body = claudeEnabled() ? await weeklyDigest(sessions, sessions[0].languages)
    : sessions.map((s) => `• *${s.notes.title}*: ${s.notes.tldr}`).join('\n');
  const msg = { kind: 'digest', title: `🗓️ Weekly digest · ${sessions.length} meeting${sessions.length > 1 ? 's' : ''}`, body: `${body}\n\n${sessions.slice(0, 8).map((s) => `<${baseUrl}/s/${s.id}|${s.notes.title}>`).join(' · ')}`, assignments: [] };
  const sent = [];
  if (Object.keys(TARGETS).some((t) => cfg[t]?.url)) { const r = await sendWebhook(cfg, null, msg); sent.push(...r.sent); }
  if (cfg.digest?.slackChannel && slackBotEnabled()) { await post(cfg.digest.slackChannel, `*${msg.title}*\n\n${msg.body}`); sent.push('slackbot'); }
  return { sent };
}

// ------------------------------------------------------------------ background loop: scheduled sends, auto-nudges, digests
export function startAnnouncementLoop({ baseUrl, log = console.log }) {
  const tick = async () => {
    const now = Date.now();
    for (const a of Object.values(await readAll())) {
      if (a.status === 'scheduled' && Date.parse(a.scheduleAt) <= now) { log(`sending scheduled announcement ${a.id}`); await deliver(a.id).catch((e) => log(e.message)); }
      else if (a.status === 'sent' && a.ackRequired && a.nudgeAfterHours > 0 && !a.nudges.some((n) => n.auto)
        && Date.parse(a.sentAt) + a.nudgeAfterHours * 3600_000 <= now && pendingOf(a).length && slackBotEnabled()) {
        await nudge(a.id, true).then((x) => log(`auto-nudged ${x.nudges.at(-1).count} people for ${a.id}`)).catch((e) => log(e.message));
      }
    }
    const d = new Date();
    const day = d.toISOString().slice(0, 10);
    for (const [userId, cfg] of Object.entries(await allConfigs())) {
      if (!cfg.digest?.enabled || cfg.digest.lastSent === day || d.getDay() !== cfg.digest.day || d.getHours() !== cfg.digest.hour) continue;
      await sendDigest(userId, cfg, baseUrl).then((r) => log(`weekly digest for ${userId}: ${r.sent.join(', ') || 'nothing'}`)).catch((e) => log(`digest failed: ${e.message}`));
      await markDigest(userId, day);
    }
  };
  const t = setInterval(() => tick().catch((e) => log(`announcement loop: ${e.message}`)), 60_000);
  t.unref?.();
  return t;
}
