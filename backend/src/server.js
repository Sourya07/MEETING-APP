import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { customAlphabet } from 'nanoid';

import * as store from './store.js';
import { synthesize, elevenEnabled } from './elevenlabs.js';
import { transcribe, sttEnabled, sttLabel, provider as sttProvider } from './stt.js';
import { generateNotes, assignSpeakers, translateSegments, findMeetingNews, generateProjectSummary, askMeeting, draftTeamUpdate, checkCompliance, judgePrivacy, claudeEnabled, demoNotes, demoSegments, model as claudeModel } from './claude.js';
import { wordsToSegments, normalizeSpeakers, mergeAdjacent } from './segments.js';
import { concatChunks, cleanForSpeech } from './audio.js';
import { renderSharePage, renderProjectPage } from './sharePage.js';
import { buildMeetingDeck, buildProjectDeck } from './deck.js';
import { voiceEnabled, relabelLive } from './voice.js';
import { cleanLanguages, sttHints, LANGS, withNotesLanguage } from './lang.js';
import { register, login, logout, userFromRequest, AuthError } from './auth.js';
import { getConfig, saveConfig, publicConfig, send, quickDraft, reminderMessage, startReminderLoop, IntegrationError, TARGETS } from './integrations.js';
import { mcpHandler } from './mcp.js';
import * as vault from './crypto.js';
import { mountSlackBot, slackBotEnabled, newLinkCode, slackLinksFor, unlinkSlack } from './slackbot.js';
import * as announce from './announce.js';
import * as assistant from './assistant.js';
import { maskSegments, maskDeep, piiMaskingOn, privacySummary, SEVERITY } from './pii.js';
import { TEMPLATES, listChecklists, getChecklist, saveChecklist, deleteChecklist, buildReport } from './compliance.js';

const nanoid = customAlphabet('abcdefghijkmnpqrstuvwxyz23456789', 10);
const app = express();
const PORT = Number(process.env.PORT || 4000);
const DEMO = process.env.DEMO_MODE === '1';

app.use(cors());
// keep the raw body: Slack requests are verified by signing it
const keepRaw = (req, _res, buf) => { req.rawBody = buf; };
app.use(express.json({ limit: '2mb', verify: keepRaw }));
app.use('/slack', express.urlencoded({ extended: false, verify: keepRaw }));
app.use((req, _res, next) => {
  if (req.path.startsWith('/api')) console.log(`${new Date().toISOString().slice(11, 19)} ${req.method} ${req.path}`);
  next();
});

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---------------------------------------------------------------- accounts
// Every /api route except health, register and login needs "Authorization: Bearer <token>".
// Shared pages (/s/:id, /p/:id) stay public on purpose: a share link is meant to be opened by anyone who has it.
const OPEN = new Set(['/api/health', '/api/auth/register', '/api/auth/login']);
app.use(async (req, res, next) => {
  if (!req.path.startsWith('/api') || OPEN.has(req.path)) return next();
  try {
    req.user = await userFromRequest(req);
  } catch (e) { return next(e); }
  if (!req.user) return res.status(401).json({ error: 'Please sign in' });
  next();
});
const owns = (req, x) => Boolean(x && req.user && x.ownerId === req.user.id);

app.post('/api/auth/register', async (req, res, next) => {
  try {
    const out = await register(req.body || {});
    // the very first account on this server adopts the meetings and projects made before accounts existed
    let adopted = 0;
    if (out.first) {
      for (const x of await store.listSessions()) if (!x.ownerId) { await store.updateSession(x.id, (y) => { y.ownerId = out.user.id; }); adopted++; }
      for (const p of await store.listProjects()) if (!p.ownerId) await store.updateProject(p.id, (y) => { y.ownerId = out.user.id; });
    }
    res.status(201).json({ ...out, adopted });
  } catch (e) { e instanceof AuthError ? res.status(e.status).json({ error: e.message }) : next(e); }
});
app.post('/api/auth/login', async (req, res, next) => {
  try { res.json(await login(req.body || {})); }
  catch (e) { e instanceof AuthError ? res.status(e.status).json({ error: e.message }) : next(e); }
});
app.post('/api/auth/logout', wrap(async (req, res) => { await logout(req.user.token); res.json({ ok: true }); }));
app.get('/api/auth/me', wrap(async (req, res) => {
  const [sessions, projects] = await Promise.all([store.listSessions(), store.listProjects()]);
  const { token, ...user } = req.user;
  res.json({ user, meetings: sessions.filter((x) => owns(req, x)).length, projects: projects.filter((p) => owns(req, p)).length });
}));

// uploads land in the private work folder (outside data/), are processed, then stored encrypted
const upload = multer({ dest: vault.WORK_DIR, limits: { fileSize: 200 * 1024 * 1024 } });
const baseUrl = (req) => (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
const shareUrl = (req, id) => `${baseUrl(req)}/s/${id}`;
// audio the app itself plays: always the address the app reached us on (PUBLIC_BASE_URL may be stale or external)
const selfUrl = (req) => `${req.protocol}://${req.get('host')}`;

async function loadOr404(req, res) {
  const s = await store.getSession(req.params.id);
  // someone else's meeting looks exactly like a missing one – we don't even confirm it exists
  if (!owns(req, s)) { res.status(404).json({ error: 'Session not found' }); return null; }
  return s;
}
const publicSession = (req, { notesByLang, ...s }) => ({ ...s, shareUrl: shareUrl(req, s.id), notesLanguages: Object.keys(notesByLang || {}) });

// ---------------------------------------------------------------- health
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, demo: DEMO, claude: claudeEnabled(), elevenlabs: elevenEnabled(), stt: sttEnabled() ? sttLabel() : null, model: claudeModel(), encryption: vault.keyInfo() });
});

// ---------------------------------------------------------------- sessions
app.get('/api/sessions', wrap(async (req, res) => {
  const all = (await store.listSessions()).filter((s) => owns(req, s));
  res.json(all.map((s) => ({
    id: s.id, title: s.notes?.title || s.title, template: s.template, createdAt: s.createdAt, durationMs: s.durationMs,
    status: s.status, tldr: s.notes?.tldr || '', topics: s.notes?.topics || [], speakerCount: s.speakers?.length || 0,
    openActions: (s.notes?.actionItems || []).filter((a) => !a.done).length, shareUrl: shareUrl(req, s.id),
    projectId: s.projectId || null,
    privacy: privacySummary(s.privacy),
    compliance: s.compliance ? { score: s.compliance.score, verdict: s.compliance.verdict, status: s.compliance.status, name: s.compliance.name } : null,
  })));
}));

// every action item across all meetings (for the Actions tab)
app.get('/api/actions', wrap(async (req, res) => {
  const all = (await store.listSessions()).filter((s) => owns(req, s));
  res.json(all.flatMap((s) => (s.notes?.actionItems || []).map((a) => ({
    ...a, sessionId: s.id, sessionTitle: s.notes?.title || s.title, createdAt: s.createdAt,
  }))));
}));

app.post('/api/sessions', wrap(async (req, res) => {
  const { title, template = 'general', context = '', languages, projectId, private: isPrivate, me, checklistId } = req.body || {};
  const checklist = checklistId ? await getChecklist(req.user.id, String(checklistId)) : null;
  const found = projectId ? await store.getProject(projectId) : null;
  const project = owns(req, found) ? found : null;
  const now = new Date();
  const session = await store.createSession({
    id: nanoid(),
    ownerId: req.user.id,
    title: title?.trim() || `Meeting · ${now.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`,
    template, context: [project ? `Project: ${project.name}${project.description ? ` – ${project.description}` : ''}` : '', context].filter(Boolean).join('\n'),
    projectId: project?.id || null, languages: cleanLanguages(languages), private: Boolean(isPrivate), status: 'recording', createdAt: now.toISOString(), durationMs: 0,
    me: me && (me.name || me.role) ? { name: String(me.name || '').trim().slice(0, 80), role: String(me.role || '').trim().slice(0, 120) } : null,
    checklistId: checklist?.id || null,
    liveTranscript: [], transcript: [], speakers: [], notes: null, chunks: [],
  });
  res.status(201).json(publicSession(req, session));
}));

app.get('/api/sessions/:id', wrap(async (req, res) => {
  const s = await loadOr404(req, res);
  if (s) res.json(publicSession(req, s));
}));

app.patch('/api/sessions/:id', wrap(async (req, res) => {
  const { title, speakers, actionItems, projectId } = req.body || {};
  if (!(await loadOr404(req, res))) return;
  if (projectId && !owns(req, await store.getProject(projectId))) return res.status(400).json({ error: 'Project not found' });
  const s = await store.updateSession(req.params.id, (s) => {
    if (projectId !== undefined) s.projectId = projectId || null;
    if (title && s.notes) s.notes.title = String(title).slice(0, 120);
    else if (title) s.title = String(title).slice(0, 120);
    if (Array.isArray(speakers)) {
      const byId = new Map(speakers.map((x) => [x.id, x]));
      s.speakers = s.speakers.map((x) => ({ ...x, ...(byId.get(x.id) || {}) }));
      if (s.notes?.speakers) s.notes.speakers = s.notes.speakers.map((x) => ({ ...x, ...(byId.get(x.id) || {}) }));
    }
    if (Array.isArray(actionItems) && s.notes) {
      const byId = new Map(actionItems.map((x) => [x.id, x]));
      s.notes.actionItems = s.notes.actionItems.map((a) => ({ ...a, ...(byId.get(a.id) || {}) }));
    }
  });
  if (!s) return res.status(404).json({ error: 'Session not found' });
  res.json(publicSession(req, s));
}));

app.delete('/api/sessions/:id', wrap(async (req, res) => {
  const s = await loadOr404(req, res);
  if (!s) return;
  await store.deleteSession(s.id); // removes its key too: the meeting can never be decrypted again
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- live chunks
// The phone records ~5s chunks and posts each one here; we return transcript lines for the live view.
app.post('/api/sessions/:id/chunks', upload.single('audio'), wrap(async (req, res) => {
  const s = await store.getSession(req.params.id);
  if (!owns(req, s)) { if (req.file) await fs.rm(req.file.path, { force: true }); return res.status(404).json({ error: 'Session not found' }); }
  if (s.private) { if (req.file) await fs.rm(req.file.path, { force: true }); return res.status(400).json({ error: 'Private session: audio is not accepted' }); }
  if (!req.file) return res.status(400).json({ error: 'Missing "audio" file' });

  const index = Number(req.body.index || 0);
  const offsetSec = Number(req.body.offsetMs || 0) / 1000;
  const durationMs = Number(req.body.durationMs || 0);
  const ext = (path.extname(req.file.originalname || '') || '.m4a').toLowerCase();
  const chunkName = `${String(index).padStart(5, '0')}${ext}`;
  const chunkPath = `${req.file.path}${ext}`; // plaintext only in the work folder, while it's being transcribed
  await fs.rename(req.file.path, chunkPath);

  let segments = [];
  if (DEMO || !sttEnabled()) {
    segments = DEMO ? demoSegments(index, offsetSec) : [];
  } else {
    try {
      // de-noise + level the chunk first – noticeably better words from a phone on a table
      const cleaned = chunkPath.replace(/\.[^.]+$/, '.clean.mp3');
      let src = chunkPath;
      try { src = await cleanForSpeech(chunkPath, cleaned); } catch (e) { console.warn('cleanup skipped:', e.message); }
      const cur = await store.getSession(s.id);
      const out = await transcribe(src, { mode: 'live', hints: sttHints(cur?.languages) });
      if (src !== chunkPath) fs.rm(src, { force: true }).catch(() => {});
      if (out.language) await store.updateSession(s.id, (x) => { x.language = out.language; });
      // one line per sentence; .v (voiceprint) is used for clustering below and not stored on the line
      segments = out.words.filter((w) => w.text?.trim()).map((w) => ({
        speaker: 'L1', start: w.start + offsetSec, end: w.end + offsetSec, text: w.text.trim(), v: w.v || null,
      }));
    } catch (e) {
      console.warn('chunk STT failed:', e.message);
    }
  }
  try { await vault.sealSessionFile(store.sessionDir(s.id), s.id, chunkPath, `chunks/${chunkName}`); }
  finally { await fs.rm(chunkPath, { force: true }); }
  segments = segments.map((x, i) => ({ ...x, id: `live_${index}_${i}`, chunk: index }));
  if (piiMaskingOn()) segments = maskSegments(segments).segments; // personal numbers never stored, even live
  const voiced = segments.map(({ id, v, start, end }) => ({ id, v, dur: end - start }));
  segments = segments.map(({ v, ...x }) => x);
  let relabel = null;

  await store.updateSession(s.id, (s) => {
    s.chunks = [...(s.chunks || []).filter((c) => c.index !== index), { index, offsetMs: offsetSec * 1000, durationMs, file: chunkName }];
    s.liveTranscript = [...(s.liveTranscript || []).filter((x) => x.chunk !== index), ...segments].sort((a, b) => a.start - b.start);
    // re-cluster every voiceprint heard so far: who is speaker 1/2/3 can be corrected as the meeting goes on
    if (voiceEnabled() && voiced.length) {
      const prev = { items: (s.voiceState?.items || []).filter((it) => !it.id.startsWith(`live_${index}_`)) };
      const { state, labels } = relabelLive(prev, voiced);
      s.voiceState = state;
      relabel = {};
      s.liveTranscript = s.liveTranscript.map((x) => (x.id in labels ? { ...x, speaker: `L${labels[x.id] + 1}` } : x));
      for (const x of s.liveTranscript) if (x.id in labels) relabel[x.id] = x.speaker;
      segments = segments.map((x) => (x.id in labels ? { ...x, speaker: `L${labels[x.id] + 1}` } : x));
    }
  });
  res.json({ index, segments, ...(relabel ? { relabel } : {}) });
}));

// Whole-file upload (used for offline sync, or if you'd rather not stream chunks)
app.post('/api/sessions/:id/audio', upload.single('audio'), wrap(async (req, res) => {
  const s = await store.getSession(req.params.id);
  if (!owns(req, s)) { if (req.file) await fs.rm(req.file.path, { force: true }); return res.status(404).json({ error: 'Session not found' }); }
  if (s.private) { if (req.file) await fs.rm(req.file.path, { force: true }); return res.status(400).json({ error: 'Private session: audio is not accepted' }); }
  if (!req.file) return res.status(400).json({ error: 'Missing "audio" file' });
  const ext = (path.extname(req.file.originalname || '') || '.m4a').toLowerCase();
  const dir = store.chunksDir(s.id);
  for (const f of await fs.readdir(dir).catch(() => [])) await fs.rm(path.join(dir, f), { force: true });
  try { await vault.sealSessionFile(store.sessionDir(s.id), s.id, req.file.path, `chunks/00000${ext}`); }
  finally { await fs.rm(req.file.path, { force: true }); }
  await store.updateSession(s.id, (s) => { s.chunks = [{ index: 0, offsetMs: 0, durationMs: Number(req.body.durationMs || 0), file: `00000${ext}` }]; });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- private mode: text-only chunks
// The phone transcribed the audio itself (whisper.rn). Only lines of text arrive here.
// There are no voiceprints without audio, so Claude works out who said what from the conversation
// (questions vs answers, "I'll…", names) – re-run in the background every few chunks so live labels improve.
const LIVE_LABEL_EVERY = Number(process.env.PRIVATE_LABEL_EVERY || 3); // chunks between live speaker passes
const labelJobs = new Map();
function relabelPrivate(id) {
  if (labelJobs.has(id) || !claudeEnabled() || process.env.PRIVATE_LIVE_SPEAKERS === '0') return;
  const job = (async () => {
    const s = await store.getSession(id);
    const lines = (s?.liveTranscript || []).slice(-300);
    if (lines.length < 2) return;
    const labelled = await assignSpeakers(lines.map((x) => ({ ...x })), s.context);
    const map = Object.fromEntries(labelled.map((x) => [x.id, `L${Number(x.speaker.replace('speaker_', '')) + 1}`]));
    await store.updateSession(id, (x) => {
      x.liveTranscript = (x.liveTranscript || []).map((l) => (map[l.id] ? { ...l, speaker: map[l.id] } : l));
      x.labelledChunks = (x.chunks || []).length;
    });
  })().catch((e) => console.warn('live speaker labels failed:', e.message)).finally(() => labelJobs.delete(id));
  labelJobs.set(id, job);
}

// Live speaker labels for a private meeting, polled by the phone every few seconds while recording.
// If sentences arrived since the last pass, start another one (at most every 10 s, so Claude isn't called constantly).
const lastLabelAt = new Map();
app.get('/api/sessions/:id/labels', wrap(async (req, res) => {
  const s = await store.getSession(req.params.id);
  if (!owns(req, s)) return res.status(404).json({ error: 'Session not found' });
  const behind = (s.chunks || []).length > (s.labelledChunks || 0);
  if (behind && s.status === 'recording' && !DEMO && Date.now() - (lastLabelAt.get(s.id) || 0) > 10000) {
    lastLabelAt.set(s.id, Date.now());
    relabelPrivate(s.id);
  }
  res.json({ relabel: Object.fromEntries((s.liveTranscript || []).map((l) => [l.id, l.speaker])) });
}));

app.post('/api/sessions/:id/text-chunks', wrap(async (req, res) => {
  const s = await store.getSession(req.params.id);
  if (!owns(req, s)) return res.status(404).json({ error: 'Session not found' });
  const index = Number(req.body?.index || 0);
  const lines = (Array.isArray(req.body?.lines) ? req.body.lines : [])
    .filter((l) => l && String(l.text || '').trim())
    .slice(0, 200)
    .map((l, i) => ({
      id: /^live_\d+_\d+$/.test(String(l.id)) ? String(l.id) : `live_${index}_${i}`,
      start: Number(l.start) || 0, end: Number(l.end) || 0, text: String(l.text).trim().slice(0, 2000), chunk: index,
    }));
  const masked = piiMaskingOn() ? maskSegments(lines).segments : lines;

  let due = false;
  const done = await store.updateSession(s.id, (x) => {
    x.private = true;
    const prev = new Map((x.liveTranscript || []).map((l) => [l.id, l.speaker]));
    x.chunks = [...(x.chunks || []).filter((c) => c.index !== index), { index, offsetMs: Number(req.body?.offsetMs) || 0, durationMs: Number(req.body?.durationMs) || 0, text: true }];
    x.liveTranscript = [...(x.liveTranscript || []).filter((l) => l.chunk !== index), ...masked.map((l) => ({ ...l, speaker: prev.get(l.id) || 'L1' }))]
      .sort((a, b) => a.start - b.start);
    due = x.chunks.length - (x.labelledChunks || 0) >= LIVE_LABEL_EVERY;
  });
  if (!done) return res.status(404).json({ error: 'Session was deleted' });
  if (due && !DEMO) relabelPrivate(s.id);
  // speaker labels known so far (from the last finished background pass)
  const relabel = Object.fromEntries((done.liveTranscript || []).map((l) => [l.id, l.speaker]));
  res.json({ index, relabel, masked: masked.filter((l, i) => l.text !== lines[i].text).map((l) => ({ id: l.id, text: l.text })) });
}));

// ---------------------------------------------------------------- personal notes
// Earlier meetings that may be about the same thing: the same project, else this person's recent meetings of the
// same type (last 30 days). Claude only links to one when it is clearly the same customer / deal / topic.
async function relatedEarlierMeetings(s, max = 3) {
  const all = (await store.listSessions()).filter((x) => x.id !== s.id && x.ownerId === s.ownerId && x.notes && x.createdAt < s.createdAt);
  const monthAgo = new Date(Date.now() - 30 * 864e5).toISOString();
  const pick = s.projectId
    ? all.filter((x) => x.projectId === s.projectId)
    : all.filter((x) => x.template === s.template && x.createdAt > monthAgo);
  return pick
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, max)
    .map((x) => ({ date: x.createdAt.slice(0, 10), title: x.notes.title || x.title, tldr: x.notes.tldr, actionItems: x.notes.actionItems || [] }));
}

// ---------------------------------------------------------------- finalize
// Stitch audio -> full diarized transcript (ElevenLabs Scribe) -> structured notes (Claude Opus 5.5)
app.post('/api/sessions/:id/finalize', wrap(async (req, res) => {
  const s = await loadOr404(req, res);
  if (!s) return;
  const t0 = Date.now();
  const durationMs = Number(req.body?.durationMs || s.durationMs || 0);
  await store.updateSession(s.id, (x) => { x.status = 'processing'; x.durationMs = durationMs; });

  let segments = [];
  let speakers = [];
  let usedLiveFallback = false;

  if (s.private) {
    // no audio on the server: final speaker pass over the whole text transcript, then the usual notes
    await labelJobs.get(s.id);
    const cur = (await store.getSession(s.id)) || s;
    let raw = (cur.liveTranscript || []).map((x) => ({ ...x, speaker: x.speaker.replace(/^L(\d+)$/, (_, n) => `speaker_${Number(n) - 1}`) }));
    // the live passes already labelled every line: skip a second full pass (it would add ~10 s before the notes start)
    const upToDate = (cur.labelledChunks || 0) >= (cur.chunks || []).length;
    if (!DEMO && claudeEnabled() && raw.length > 1 && !upToDate) {
      try { raw = await assignSpeakers(raw, cur.context); } catch (e) { console.warn('final speaker labels failed, keeping live labels:', e.message); }
    }
    if (raw.length) ({ segments, speakers } = normalizeSpeakers(mergeAdjacent(raw)));
  } else if (!DEMO && sttEnabled()) {
    const work = await vault.workDir(s.id);
    try {
      // decrypt the chunks into the private work folder just for stitching + transcription
      const names = [...new Set((await fs.readdir(store.chunksDir(s.id)))
        .filter((f) => !f.startsWith('.') && !f.includes('.clean.') && !f.includes('.whisper.') && !f.includes('.stt.') && !f.endsWith('.part'))
        .map((f) => f.replace(/\.enc$/, '')))].sort();
      const paths = [];
      for (const n of names) {
        const p = path.join(work, n);
        await fs.writeFile(p, await vault.readSessionFile(store.sessionDir(s.id), s.id, `chunks/${n}`), { mode: 0o600 });
        paths.push(p);
      }
      const full = await concatChunks(paths, path.join(work, 'full.mp3'));
      const out = await transcribe(full, { mode: 'final', hints: sttHints(s.languages) });
      await vault.sealSessionFile(store.sessionDir(s.id), s.id, full, 'full.mp3');
      let raw = wordsToSegments(out.words, 0);
      if (!out.byVoice && sttProvider() === 'whisper' && claudeEnabled() && raw.length) {
        try { raw = await assignSpeakers(raw, s.context); } catch (e) { console.warn('speaker labelling failed, keeping whisper turns:', e.message); }
      }
      ({ segments, speakers } = normalizeSpeakers(mergeAdjacent(raw)));
    } catch (e) {
      console.warn('full transcription failed, using live transcript:', e.message);
      usedLiveFallback = true;
    } finally {
      await fs.rm(work, { recursive: true, force: true });
    }
  }
  if (DEMO || usedLiveFallback || !segments.length) {
    const live = (s.liveTranscript || []).map((x) => ({ ...x, speaker: x.speaker.replace(/^L/, 'speaker_') }));
    if (live.length) ({ segments, speakers } = normalizeSpeakers(live.map((x) => ({ ...x, speaker: DEMO ? x.speaker.replace('speaker_', 'S') : x.speaker }))));
  }

  // personal data: mask Aadhaar / card / OTP / phone… BEFORE the transcript goes to Claude or is stored
  let piiHits = [];
  if (piiMaskingOn()) ({ segments, hits: piiHits } = maskSegments(segments));

  let notes, translations;
  try {
    const markers = (Array.isArray(req.body?.markers) ? req.body.markers : []).map(Number).filter((m) => m >= 0);
    const context = [s.context, markers.length ? `The user tapped "flag moment" at ${markers.map((m) => `${Math.floor(m / 60)}:${String(Math.floor(m % 60)).padStart(2, '0')}`).join(', ')} – treat what was said around those times as especially important.` : '']
      .filter(Boolean).join('\n');
    // notes and the transcript translation run side by side
    const translating = !DEMO && claudeEnabled() && s.languages && segments.length
      ? translateSegments(segments, s.languages).catch((e) => { console.warn('translation failed:', e.message); return null; })
      : Promise.resolve(null);
    const earlier = await relatedEarlierMeetings(s);
    [notes, translations] = await Promise.all([
      DEMO || !claudeEnabled() ? demoNotes(speakers) : generateNotes({ segments, speakers, context, languages: s.languages, me: s.me, earlier }),
      translating,
    ]);
  } catch (e) {
    console.error('notes failed:', e.message);
    await store.updateSession(s.id, (x) => { x.status = 'error'; x.error = e.message; x.transcript = segments; x.speakers = speakers; });
    return res.status(502).json({ error: `Summary failed: ${e.message}` });
  }

  // let Claude's speaker names (from introductions) flow into the transcript labels
  speakers = speakers.map((sp) => ({ ...sp, ...(notes.speakers.find((n) => n.id === sp.id) || {}) }));
  if (translations) segments = segments.map((x, i) => (translations[i] && translations[i].trim() !== x.text.trim() ? { ...x, translation: translations[i] } : x));
  const done = await store.updateSession(s.id, (x) => {
    x.status = 'ready';
    x.transcript = segments;
    x.speakers = speakers;
    x.notes = notes;
    x.title = notes.title || x.title;
    x.finalizedAt = new Date().toISOString();
    x.piiHits = piiHits;
    x.piiMasked = piiMaskingOn();
    x.liveTranscript = piiMaskingOn() ? maskSegments(x.liveTranscript || []).segments : x.liveTranscript;
    delete x.error;
  });
  if (!done) return res.status(404).json({ error: 'Session was deleted while processing' });
  console.log(`  notes ready for ${s.id} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  // compliance runs after the notes are back, so it never slows them down
  const compliance = done.checklistId ? await startCompliance(req.user.id, done.id, done.checklistId) : null;
  const privacy = await startPrivacy(done.id);
  res.json(publicSession(req, compliance || privacy || done));
}));

// ---------------------------------------------------------------- notes language
// Rewrite a finished meeting's notes, recap and transcript translation in another language.
// Each language is written once and kept (notesByLang), so switching back is instant and costs nothing.
const langJobs = new Map();
app.post('/api/sessions/:id/language', wrap(async (req, res) => {
  const s = await loadOr404(req, res);
  if (!s) return;
  const code = String(req.body?.notes || '');
  if (!LANGS[code]) return res.status(400).json({ error: 'Unknown language' });
  if (!s.notes || !s.transcript?.length) return res.status(409).json({ error: 'Notes are not ready yet' });
  const current = s.languages?.notes || 'en';
  if (code === current) return res.json(publicSession(req, s));

  const key = `${s.id}:${code}`;
  if (!langJobs.has(key)) {
    langJobs.set(key, (async () => {
      const cached = s.notesByLang?.[code];
      if (cached) return cached;
      if (DEMO || !claudeEnabled()) throw new Error('Claude is not configured');
      const languages = withNotesLanguage(s.languages || { notes: current, spoken: [] }, code);
      const segments = s.transcript.map(({ translation, ...x }) => x);
      const earlier = await relatedEarlierMeetings(s);
      const [notes, translations] = await Promise.all([
        generateNotes({ segments, speakers: s.speakers, context: s.context, languages, me: s.me, earlier }),
        translateSegments(segments, languages).catch((e) => { console.warn('translation failed:', e.message); return null; }),
      ]);
      // keep the names the user gave speakers
      notes.speakers = (notes.speakers || []).map((n) => ({ ...n, ...(s.speakers.find((sp) => sp.id === n.id) || {}) }));
      return { notes, translations };
    })().finally(() => langJobs.delete(key)));
  }
  let out;
  try { out = await langJobs.get(key); }
  catch (e) { return res.status(502).json({ error: `Could not write notes in ${LANGS[code].name}: ${e.message}` }); }

  const done = await store.updateSession(s.id, (x) => {
    x.notesByLang = x.notesByLang || {};
    // save the language we are leaving, with any ticked action items, so coming back restores it exactly
    x.notesByLang[current] = { notes: x.notes, translations: x.transcript.map((t) => t.translation || null) };
    x.notesByLang[code] = out;
    x.notes = out.notes;
    x.transcript = x.transcript.map((t, i) => {
      const tr = out.translations?.[i];
      const { translation, ...rest } = t;
      return tr && tr.trim() !== t.text.trim() ? { ...rest, translation: tr } : rest;
    });
    x.languages = withNotesLanguage(x.languages || { notes: current, spoken: [] }, code);
  });
  if (!done) return res.status(404).json({ error: 'Session not found' });
  res.json(publicSession(req, done));
}));

// ---------------------------------------------------------------- news
const newsJobs = new Map();
function refreshNews(id) {
  if (newsJobs.has(id)) return newsJobs.get(id);
  const job = (async () => {
    await store.updateSession(id, (x) => { x.news = { ...(x.news || {}), status: 'loading' }; });
    try {
      const s = await store.getSession(id);
      const items = await findMeetingNews(s);
      return await store.updateSession(id, (x) => { x.news = { status: 'ready', items, fetchedAt: new Date().toISOString() }; });
    } catch (e) {
      console.warn('news failed:', e.message);
      return await store.updateSession(id, (x) => { x.news = { ...(x.news || {}), status: 'error', error: e.message }; });
    }
  })().finally(() => newsJobs.delete(id));
  newsJobs.set(id, job);
  return job;
}

// News is only searched when asked (opening the News tab): GET starts a search if there is none yet; ?refresh=1 searches again
app.get('/api/sessions/:id/news', wrap(async (req, res) => {
  const s = await loadOr404(req, res);
  if (!s) return;
  if (!claudeEnabled()) return res.status(503).json({ error: 'Claude is not configured' });
  if (!s.notes) return res.json({ status: 'waiting', items: [] });
  if (req.query.refresh || !s.news) refreshNews(s.id);
  const cur = newsJobs.has(s.id) ? { ...(s.news || {}), status: 'loading' } : s.news;
  res.json(cur || { status: 'loading', items: [] });
}));

// ---------------------------------------------------------------- ask
app.post('/api/sessions/:id/ask', wrap(async (req, res) => {
  const s = await loadOr404(req, res);
  if (!s) return;
  const { question, history = [] } = req.body || {};
  if (!question?.trim()) return res.status(400).json({ error: 'Missing question' });
  if (DEMO || !claudeEnabled()) {
    return res.json({ answer: 'Demo mode: Priya owns the revised quote (due Friday) and confirming the SSO date (by Wednesday) [0:21].' });
  }
  const answer = await askMeeting({ session: s, question: question.trim(), history });
  res.json({ answer });
}));

// ---------------------------------------------------------------- voice (ElevenLabs TTS)
// Each clip is paid for once: if the mp3 is already on disk it is reused. Taps that arrive while the clip is
// still being made wait for that same request instead of starting another. The audio goes to a temp file first,
// so a failed download never leaves a half-written mp3 that looks finished.
// Clips are stored encrypted (".enc") and decrypted when played.
const synthInFlight = new Map();
async function synthOnce(text, encFile, save) {
  try { await fs.access(encFile); return; } catch {}
  if (!synthInFlight.has(encFile)) {
    const tmp = path.join(vault.WORK_DIR, `tts-${crypto.randomBytes(6).toString('hex')}.mp3`);
    const job = synthesize(text, tmp)
      .then(async () => save(await fs.readFile(tmp)))
      .finally(async () => { synthInFlight.delete(encFile); await fs.rm(tmp, { force: true }); });
    synthInFlight.set(encFile, job);
  }
  await synthInFlight.get(encFile);
}

const segsOrEmpty = (s) => !(s.transcript?.length || s.liveTranscript?.length);
app.post('/api/sessions/:id/recap-audio', wrap(async (req, res) => {
  const s = await loadOr404(req, res);
  if (!s) return;
  if (!s.notes) return res.status(409).json({ error: 'Notes are not ready yet' });
  if (!elevenEnabled()) return res.status(503).json({ error: 'ElevenLabs is not configured' });
  const text = String(s.notes.spokenRecap || s.notes.tldr || '').trim();
  if (!text) return res.status(409).json({ error: segsOrEmpty(s) ? 'Nobody spoke in this recording, so there is no recap to read out.' : 'This meeting has no recap yet.' });
  const hash = crypto.createHash('sha1').update(text).digest('hex').slice(0, 10);
  const dir = store.sessionDir(s.id);
  await synthOnce(text, path.join(dir, `recap-${hash}.mp3.enc`), (buf) => vault.writeSessionFile(dir, s.id, `recap-${hash}.mp3`, buf));
  res.json({ url: `${selfUrl(req)}/media/${s.id}/recap-${hash}.mp3`, path: `/media/${s.id}/recap-${hash}.mp3`, text });
}));

app.post('/api/tts', wrap(async (req, res) => {
  const text = String(req.body?.text || '').trim();
  if (!text) return res.status(400).json({ error: 'Missing text' });
  if (!elevenEnabled()) return res.status(503).json({ error: 'ElevenLabs is not configured' });
  const hash = crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
  const file = path.join(store.DATA_DIR, 'tts', `${hash}.mp3`);
  await synthOnce(text, `${file}.enc`, (buf) => vault.writeBlob(file, buf));
  res.json({ url: `${selfUrl(req)}/tts/${hash}.mp3`, path: `/tts/${hash}.mp3` });
}));

app.get('/media/:id/:file', wrap(async (req, res) => {
  const { id, file } = req.params;
  if (!/^[a-z0-9]{6,40}$/.test(id) || !/^(recap-[a-f0-9]{10}|full)\.mp3$/.test(file)) return res.sendStatus(404);
  let buf;
  try { buf = await vault.readSessionFile(store.sessionDir(id), id, file); } catch { return res.sendStatus(404); }
  res.type('audio/mpeg').set('Cache-Control', 'private, max-age=86400').send(buf);
}));
app.get('/tts/:file', wrap(async (req, res) => {
  if (!/^[a-f0-9]{16}\.mp3$/.test(req.params.file)) return res.sendStatus(404);
  let buf;
  try { buf = await vault.readBlob(path.join(store.DATA_DIR, 'tts', req.params.file)); } catch { return res.sendStatus(404); }
  res.type('audio/mpeg').set('Cache-Control', 'private, max-age=604800').send(buf);
}));

// ---------------------------------------------------------------- send to Vinxa (CRM)
app.post('/api/sessions/:id/crm', wrap(async (req, res) => {
  const s = await loadOr404(req, res);
  if (!s) return;
  const customer = String(req.body?.customer || '').trim() || 'Unknown customer';
  const payload = {
    source: 'vinxa-mobile', customer, sessionId: s.id, title: s.notes?.title || s.title, recordedAt: s.createdAt,
    durationMs: s.durationMs, tldr: s.notes?.tldr, decisions: s.notes?.decisions, actionItems: s.notes?.actionItems,
    sentiment: s.notes?.sentiment, shareUrl: shareUrl(req, s.id),
  };
  // 'stored' = kept on this server only (no VINXA_CRM_WEBHOOK set); 'delivered' = Vinxa accepted it
  let status = 'stored';
  if (process.env.VINXA_CRM_WEBHOOK) {
    const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': `vinxa-${s.id}` };
    if (process.env.VINXA_CRM_TOKEN) headers.Authorization = `Bearer ${process.env.VINXA_CRM_TOKEN}`;
    let r = null, err = null;
    for (let attempt = 0; attempt < 3 && !(r && r.ok); attempt++) {
      if (attempt) await new Promise((ok) => setTimeout(ok, 800 * attempt));
      try { r = await fetch(process.env.VINXA_CRM_WEBHOOK, { method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) }); err = null; }
      catch (e) { err = e; r = null; }
      if (r && r.status >= 400 && r.status < 500 && r.status !== 429) break; // our request is wrong – retrying won't help
    }
    if (!r || !r.ok) {
      const why = err ? err.message : `Vinxa answered ${r.status}`;
      await store.updateSession(s.id, (x) => { x.crm = { customer, sentAt: new Date().toISOString(), status: 'failed', error: why }; });
      return res.status(502).json({ error: `Could not send to Vinxa: ${why}` });
    }
    status = 'delivered';
  }
  const done = await store.updateSession(s.id, (x) => { x.crm = { customer, sentAt: new Date().toISOString(), status }; });
  res.json({ ok: true, delivered: status === 'delivered', crm: done.crm });
}));

// ---------------------------------------------------------------- compliance checklists
const sendErr = (res, e, next) => (e.status ? res.status(e.status).json({ error: e.message }) : next(e));
app.get('/api/checklists', wrap(async (req, res) => res.json({ checklists: await listChecklists(req.user.id), templates: TEMPLATES })));
app.post('/api/checklists', async (req, res, next) => { try { res.status(201).json(await saveChecklist(req.user.id, req.body)); } catch (e) { sendErr(res, e, next); } });
app.put('/api/checklists/:cid', async (req, res, next) => { try { res.json(await saveChecklist(req.user.id, req.body, req.params.cid)); } catch (e) { sendErr(res, e, next); } });
app.delete('/api/checklists/:cid', wrap(async (req, res) => { await deleteChecklist(req.user.id, req.params.cid); res.json({ ok: true }); }));

const complianceJobs = new Map();
/** Mark the meeting "checking" and score it in the background. Returns the session with status 'checking'. */
async function startCompliance(userId, sessionId, checklistId) {
  const checklist = await getChecklist(userId, checklistId);
  if (!checklist) return null;
  if (complianceJobs.has(sessionId)) return store.getSession(sessionId);
  const marked = await store.updateSession(sessionId, (x) => { x.checklistId = checklist.id; x.compliance = { checklistId: checklist.id, name: checklist.name, status: 'checking' }; });
  const job = (async () => {
    const t0 = Date.now();
    try {
      const s = await store.getSession(sessionId);
      const segs = s.transcript?.length ? s.transcript : s.liveTranscript || [];
      if (!segs.length) throw new Error('This meeting has no transcript to check');
      if (!claudeEnabled()) throw new Error('Claude is off on the server');
      const verdict = await checkCompliance({ segments: segs, speakers: s.speakers, items: checklist.items, languages: s.languages, checklistName: checklist.name });
      const report = buildReport(checklist, verdict, s);
      await store.updateSession(sessionId, (x) => { x.compliance = report; });
      console.log(`  compliance for ${sessionId}: ${report.score}% (${report.verdict}) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    } catch (e) {
      console.warn('compliance check failed:', e.message);
      await store.updateSession(sessionId, (x) => { x.compliance = { checklistId: checklist.id, name: checklist.name, status: 'error', error: e.message }; });
    } finally { complianceJobs.delete(sessionId); }
  })();
  complianceJobs.set(sessionId, job);
  return marked;
}
// check (or re-check) a finished meeting against a checklist
app.post('/api/sessions/:id/compliance', wrap(async (req, res) => {
  const s = await loadOr404(req, res);
  if (!s) return;
  const cid = String(req.body?.checklistId || s.checklistId || '');
  if (!cid) return res.status(400).json({ error: 'Pick a checklist' });
  const out = await startCompliance(req.user.id, s.id, cid);
  if (!out) return res.status(404).json({ error: 'Checklist not found' });
  res.json(publicSession(req, out));
}));

// ---------------------------------------------------------------- Vinxa assistant (in-app chat over all meetings)
app.post('/api/assistant', wrap(async (req, res) => {
  const message = String(req.body?.message || '').trim();
  if (!message) return res.status(400).json({ error: 'Type a question' });
  if (!claudeEnabled()) return res.status(503).json({ error: 'Claude is off on the server' });
  const history = Array.isArray(req.body?.history) ? req.body.history.filter((m) => m && typeof m.content === 'string') : [];
  const t0 = Date.now();
  const out = await assistant.chat({ userId: req.user.id, userName: req.user.name, message, history });
  console.log(`  assistant: ${out.steps.join(', ') || 'no tools'} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  res.json(out);
}));

// ---------------------------------------------------------------- personal data (PII) check
// Layer 1 (pii.js) already masked the numbers. Layer 2: Claude reads the MASKED transcript and judges context.
const privacyJobs = new Map();
async function startPrivacy(sessionId) {
  if (privacyJobs.has(sessionId)) return store.getSession(sessionId);
  const marked = await store.updateSession(sessionId, (x) => { x.privacy = { status: 'checking' }; });
  const job = (async () => {
    const t0 = Date.now();
    try {
      const s = await store.getSession(sessionId);
      const segs = s.transcript?.length ? s.transcript : s.liveTranscript || [];
      const hits = s.piiHits || maskSegments(segs).hits;
      let findings = hits.map((h) => ({ ...h, owner: 'unknown', initiatedBy: 'unclear', verdict: h.severity === 'critical' ? 'violation' : 'risky', note: '' }));
      let summary = '';
      if (claudeEnabled() && !DEMO && segs.length) {
        const j = await judgePrivacy({ segments: segs, speakers: s.speakers, hits, languages: s.languages });
        summary = j.summary;
        const byRef = new Map(j.findings.filter((f) => f.ref !== 'new').map((f) => [Number(f.ref) - 1, f]));
        findings = findings.map((f, i) => (byRef.has(i) ? { ...f, owner: byRef.get(i).owner, initiatedBy: byRef.get(i).initiatedBy, verdict: byRef.get(i).verdict, note: byRef.get(i).note } : f));
        const SEV_NEW = { address: 'medium', health: 'high', financial: 'medium', family: 'low', other: 'low' };
        for (const f of j.findings.filter((x) => x.ref === 'new')) {
          const line = segs.find((g) => g.id === f.lineId);
          if (!line) continue;
          findings.push({ type: f.type, severity: SEV_NEW[f.type] || 'medium', masked: '', lineId: f.lineId, start: line.start, speaker: line.speaker, owner: f.owner, initiatedBy: f.initiatedBy, verdict: f.verdict, note: f.note, byAI: true });
        }
      }
      const rank = { violation: 3, risky: 2, ok: 1 };
      findings.sort((a, b) => rank[b.verdict] - rank[a.verdict] || SEVERITY[b.severity] - SEVERITY[a.severity] || a.start - b.start);
      const lineText = Object.fromEntries(segs.map((g) => [g.id, g.text]));
      findings = findings.map((f) => ({ ...f, line: lineText[f.lineId] || '' }));
      const counts = findings.reduce((c, f) => ({ ...c, [f.verdict]: (c[f.verdict] || 0) + 1 }), {});
      const status = counts.violation ? 'violation' : counts.risky ? 'risky' : 'clean';
      await store.updateSession(sessionId, (x) => { x.privacy = { status: 'ready', result: status, summary, findings, counts, masking: piiMaskingOn(), checkedAt: new Date().toISOString() }; });
      console.log(`  privacy for ${sessionId}: ${status} (${findings.length} findings) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    } catch (e) {
      console.warn('privacy check failed:', e.message);
      await store.updateSession(sessionId, (x) => { x.privacy = { status: 'error', error: e.message }; });
    } finally { privacyJobs.delete(sessionId); }
  })();
  privacyJobs.set(sessionId, job);
  return marked;
}
app.post('/api/sessions/:id/privacy', wrap(async (req, res) => {
  const s = await loadOr404(req, res);
  if (!s) return;
  res.json(publicSession(req, await startPrivacy(s.id)));
}));

// ---------------------------------------------------------------- team: Slack / Discord / webhooks
const teamErr = (res, e, next) => (e instanceof IntegrationError ? res.status(e.status).json({ error: e.message }) : next(e));
app.get('/api/integrations', wrap(async (req, res) => res.json(publicConfig(await getConfig(req.user.id)))));
app.put('/api/integrations', async (req, res, next) => {
  try { res.json(publicConfig(await saveConfig(req.user.id, req.body || {}))); } catch (e) { teamErr(res, e, next); }
});
app.post('/api/integrations/test', async (req, res, next) => {
  try {
    const target = String(req.body?.target || '');
    if (!TARGETS[target]) return res.status(400).json({ error: 'Unknown app' });
    const r = await send(await getConfig(req.user.id), [target], {
      kind: 'test', title: '👋 Vinxa is connected', body: `Meeting updates and task reminders from *${req.user.name}* will show up here.`, assignments: [],
    });
    if (!r.sent.length) return res.status(502).json({ error: r.failed[0]?.error || 'Could not send' });
    res.json(r);
  } catch (e) { teamErr(res, e, next); }
});

// the editable "important only" update for one meeting: a quick draft, plus the open tasks whose owners get @mentioned
app.get('/api/sessions/:id/team-update', wrap(async (req, res) => {
  const s = await loadOr404(req, res);
  if (!s) return;
  const cfg = await getConfig(req.user.id);
  res.json({
    text: quickDraft(s), ai: claudeEnabled(),
    actions: (s.notes?.actionItems || []).filter((a) => !a.done),
    connected: Object.keys(TARGETS).filter((t) => cfg[t]?.url),
    people: cfg.people || [],
    pushes: s.pushes || [],
  });
}));
// AI: write the update, or revise the current draft the way the person asked ("shorter", "add the pricing point")
app.post('/api/sessions/:id/team-update', wrap(async (req, res) => {
  const s = await loadOr404(req, res);
  if (!s) return;
  if (!claudeEnabled()) return res.json({ text: quickDraft(s), ai: false });
  const text = await draftTeamUpdate({ session: s, draft: String(req.body?.draft || ''), instruction: String(req.body?.instruction || '') });
  res.json({ text, ai: true });
}));
app.post('/api/sessions/:id/push', async (req, res, next) => {
  try {
    const s = await loadOr404(req, res);
    if (!s) return;
    const { text = '', targets, actionIds = [], notifyAssignees = true } = req.body || {};
    const body = String(text).trim().slice(0, 6000);
    const items = notifyAssignees ? (s.notes?.actionItems || []).filter((a) => actionIds.includes(a.id)) : [];
    if (!body && !items.length) return res.status(400).json({ error: 'Write something to send' });
    const r = await send(await getConfig(req.user.id), Array.isArray(targets) ? targets : null, {
      kind: 'meeting_update', title: s.notes?.title || s.title, meetingId: s.id, link: shareUrl(req, s.id), body,
      assignments: items.map(({ owner, task, due, priority }) => ({ owner, task, due, priority })),
    });
    if (!r.sent.length) return res.status(502).json({ error: r.failed.map((f) => `${TARGETS[f.target].label}: ${f.error}`).join('\n') });
    const done = await store.updateSession(s.id, (x) => { (x.pushes ||= []).push({ at: new Date().toISOString(), via: 'app', sent: r.sent, mentioned: r.mentioned }); });
    res.json({ ...r, pushes: done.pushes });
  } catch (e) { teamErr(res, e, next); }
});
// nudge people about unfinished tasks (all meetings, one meeting, or one person)
app.post('/api/actions/remind', async (req, res, next) => {
  try {
    const { targets, sessionId, owner } = req.body || {};
    const list = (await store.listSessions()).filter((x) => owns(req, x) && (!sessionId || x.id === sessionId));
    const msg = reminderMessage(list, (id) => shareUrl(req, id), owner);
    if (!msg) return res.json({ sent: [], failed: [], mentioned: [], nothing: true });
    const r = await send(await getConfig(req.user.id), Array.isArray(targets) ? targets : null, msg);
    if (!r.sent.length) return res.status(502).json({ error: r.failed.map((f) => `${TARGETS[f.target].label}: ${f.error}`).join('\n') });
    res.json({ ...r, count: msg.assignments.length });
  } catch (e) { teamErr(res, e, next); }
});

// ---------------------------------------------------------------- Vinxa agent in Slack
mountSlackBot(app, { linkFor: shareUrl, hooks: { interaction: announce.onSlackInteraction, threadMessage: announce.onSlackThreadMessage } });
app.get('/api/slack/agent', wrap(async (req, res) => res.json({ enabled: slackBotEnabled(), links: await slackLinksFor(req.user.id) })));
app.post('/api/slack/agent/code', wrap(async (req, res) => {
  if (!slackBotEnabled()) return res.status(503).json({ error: 'The Slack bot is not set up on this server yet (SLACK_BOT_TOKEN, SLACK_SIGNING_SECRET). See SLACK_BOT.md.' });
  res.json(await newLinkCode(req.user.id));
}));
app.delete('/api/slack/agent', wrap(async (req, res) => { await unlinkSlack(req.user.id); res.json({ ok: true }); }));

// ---------------------------------------------------------------- announcements: send a brief, then track it
const annErr = (res, e, next) => (e.status ? res.status(e.status).json({ error: e.message }) : next(e));
const myAnn = async (req, res) => { const a = await announce.getAnnouncement(req.params.aid); if (!a || a.ownerId !== req.user.id) { res.status(404).json({ error: 'Not found' }); return null; } return a; };
app.get('/api/announcements', wrap(async (req, res) => res.json(await announce.listFor(req.user.id))));
app.get('/api/announcements/:aid', wrap(async (req, res) => { const a = await myAnn(req, res); if (a) res.json(await announce.detail(a)); }));
app.post('/api/announcements', async (req, res, next) => {
  try { res.status(201).json(await announce.detail(await announce.createAnnouncement(req.user, req.body || {}, baseUrl(req)))); } catch (e) { annErr(res, e, next); }
});
app.post('/api/announcements/:aid/nudge', async (req, res, next) => {
  try { const a = await myAnn(req, res); if (a) res.json(await announce.detail(await announce.nudge(a.id))); } catch (e) { annErr(res, e, next); }
});
app.post('/api/announcements/:aid/cancel', async (req, res, next) => {
  try { res.json(await announce.detail(await announce.cancel(req.user.id, req.params.aid))); } catch (e) { annErr(res, e, next); }
});
app.delete('/api/announcements/:aid', wrap(async (req, res) => { await announce.remove(req.user.id, req.params.aid); res.json({ ok: true }); }));
app.get('/api/slack/channels', wrap(async (req, res) => {
  try { res.json({ enabled: slackBotEnabled(), channels: await announce.slackChannels() }); }
  catch (e) { res.json({ enabled: slackBotEnabled(), channels: [], error: e.message }); }
}));
app.post('/api/digest/send', async (req, res, next) => {
  try { res.json(await announce.sendDigest(req.user.id, await getConfig(req.user.id), baseUrl(req))); } catch (e) { teamErr(res, e, next); }
});

// ---------------------------------------------------------------- MCP: agents read meetings and post to the team
app.post('/mcp', mcpHandler({ userFromRequest, linkFor: shareUrl }));
app.all('/mcp', (_req, res) => res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Use POST' }, id: null }));

// ---------------------------------------------------------------- public share page
app.get('/s/:id', wrap(async (req, res) => {
  const s = await store.getSession(req.params.id);
  if (!s) return res.status(404).send('<h1 style="font-family:sans-serif">Notes not found</h1>');
  if (req.query.a) announce.recordOpen(String(req.query.a), s.id, req.get('user-agent') || '').catch(() => {});
  res.type('html').send(renderSharePage(s));
}));

// ---------------------------------------------------------------- projects
const projectUrl = (req, id) => `${baseUrl(req)}/p/${id}`;
const meetingSummary = (req, s) => ({
  id: s.id, title: s.notes?.title || s.title, createdAt: s.createdAt, durationMs: s.durationMs, status: s.status,
  tldr: s.notes?.tldr || '', openActions: (s.notes?.actionItems || []).filter((a) => !a.done).length,
  speakerCount: s.speakers?.length || 0, shareUrl: shareUrl(req, s.id),
});
async function projectMeetings(id, ownerId) {
  return (await store.listSessions()).filter((s) => s.projectId === id && (!ownerId || s.ownerId === ownerId)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
const publicProject = (req, p, meetings) => ({ ...p, shareUrl: projectUrl(req, p.id), meetings: meetings.map((s) => meetingSummary(req, s)) });

app.get('/api/projects', wrap(async (req, res) => {
  const [allProjects, sessions] = await Promise.all([store.listProjects(), store.listSessions()]);
  const projects = allProjects.filter((p) => owns(req, p));
  res.json(projects.map((p) => {
    const ms = sessions.filter((s) => s.projectId === p.id && owns(req, s));
    return {
      id: p.id, name: p.name, description: p.description || '', createdAt: p.createdAt, updatedAt: p.updatedAt,
      meetingCount: ms.length, openActions: ms.reduce((n, s) => n + (s.notes?.actionItems || []).filter((a) => !a.done).length, 0),
      lastMeetingAt: ms.map((s) => s.createdAt).sort().at(-1) || null, status: p.summary?.status || null, shareUrl: projectUrl(req, p.id),
    };
  }));
}));

app.post('/api/projects', wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 80);
  if (!name) return res.status(400).json({ error: 'Project name is required' });
  const now = new Date().toISOString();
  const p = await store.createProject({ id: nanoid(), ownerId: req.user.id, name, description: String(req.body?.description || '').slice(0, 400), createdAt: now, updatedAt: now, summary: null });
  res.status(201).json(publicProject(req, p, []));
}));

app.get('/api/projects/:id', wrap(async (req, res) => {
  const p = await store.getProject(req.params.id);
  if (!owns(req, p)) return res.status(404).json({ error: 'Project not found' });
  res.json(publicProject(req, p, await projectMeetings(p.id, p.ownerId)));
}));

app.patch('/api/projects/:id', wrap(async (req, res) => {
  const { name, description } = req.body || {};
  if (!owns(req, await store.getProject(req.params.id))) return res.status(404).json({ error: 'Project not found' });
  const p = await store.updateProject(req.params.id, (p) => {
    if (name?.trim()) p.name = String(name).trim().slice(0, 80);
    if (description !== undefined) p.description = String(description).slice(0, 400);
  });
  if (!p) return res.status(404).json({ error: 'Project not found' });
  res.json(publicProject(req, p, await projectMeetings(p.id, p.ownerId)));
}));

// deleting a project keeps its meetings (they just leave the project)
app.delete('/api/projects/:id', wrap(async (req, res) => {
  if (!owns(req, await store.getProject(req.params.id))) return res.status(404).json({ error: 'Project not found' });
  for (const s of await projectMeetings(req.params.id, req.user.id)) await store.updateSession(s.id, (x) => { x.projectId = null; });
  await store.deleteProject(req.params.id);
  res.json({ ok: true });
}));

// combined summary across the project's meetings (in the newest meeting's notes language)
app.post('/api/projects/:id/summary', wrap(async (req, res) => {
  const p = await store.getProject(req.params.id);
  if (!owns(req, p)) return res.status(404).json({ error: 'Project not found' });
  if (!claudeEnabled()) return res.status(503).json({ error: 'Claude is not configured' });
  const meetings = await projectMeetings(p.id, p.ownerId);
  const ready = meetings.filter((s) => s.notes);
  if (!ready.length) return res.status(400).json({ error: 'Record or add a finished meeting to this project first' });
  const languages = cleanLanguages(req.body?.languages) || [...ready].reverse().find((s) => s.languages)?.languages || null;
  const summary = await generateProjectSummary(p, ready, languages);
  summary.timeline = (summary.timeline || []).map((t) => ({ ...t, shareUrl: ready.some((s) => s.id === t.meetingId) ? shareUrl(req, t.meetingId) : undefined }));
  const done = await store.updateProject(p.id, (x) => {
    x.summary = { ...summary, generatedAt: new Date().toISOString(), meetingIds: ready.map((s) => s.id), languages };
  });
  res.json(publicProject(req, done, meetings));
}));

// ---------------------------------------------------------------- editable slide decks (.pptx)
const deckName = (t) => `${String(t || 'Vinxa').replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 60) || 'Vinxa'}.pptx`;
const sendDeck = (res, buf, title) => {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(deckName(title))}`);
  res.send(buf);
};
app.get('/api/sessions/:id/deck.pptx', wrap(async (req, res) => {
  const s = await loadOr404(req, res);
  if (!s) return;
  if (!s.notes) return res.status(400).json({ error: 'Notes are not ready yet' });
  sendDeck(res, await buildMeetingDeck(s), s.notes.title || s.title);
}));
app.get('/api/projects/:id/deck.pptx', wrap(async (req, res) => {
  const p = await store.getProject(req.params.id);
  if (!owns(req, p)) return res.status(404).json({ error: 'Project not found' });
  sendDeck(res, await buildProjectDeck(p, (await projectMeetings(p.id, p.ownerId)).map((s) => meetingSummary(req, s))), p.name);
}));

app.get('/p/:id', wrap(async (req, res) => {
  const p = await store.getProject(req.params.id);
  if (!p) return res.status(404).send('<h1 style="font-family:sans-serif">Project not found</h1>');
  res.type('html').send(renderProjectPage(p, (await projectMeetings(p.id, p.ownerId)).map((s) => meetingSummary(req, s))));
}));

app.get('/', (_req, res) => res.type('text').send('Vinxa API is running. Try GET /api/health'));

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: err.message || 'Server error' });
});

/** One-time: encrypt anything still stored as plaintext (data from before encryption at rest). */
async function migrateToEncrypted() {
  const D = store.DATA_DIR;
  let n = 0;
  const ls = (d) => fs.readdir(d).catch(() => []);
  const isTemp = (f) => /\.(clean|whisper|stt)\.|\.part$|^concat\.txt$|\.(wav|json)$/.test(f) && !f.endsWith('.enc');
  for (const id of await ls(path.join(D, 'sessions'))) {
    const dir = store.sessionDir(id);
    for (const f of await ls(dir)) {
      if (f === 'session.json' || /^(full|recap-[a-f0-9]+|recap)\.mp3$/.test(f)) { await vault.sealSessionFile(dir, id, path.join(dir, f)); n++; }
      else if (f === 'concat.txt') await fs.rm(path.join(dir, f), { force: true });
    }
    for (const f of await ls(store.chunksDir(id))) {
      const p = path.join(store.chunksDir(id), f);
      if (f.endsWith('.enc')) continue;
      if (isTemp(f)) { await fs.rm(p, { force: true }); continue; }
      await vault.sealSessionFile(dir, id, p, `chunks/${f}`); n++;
    }
  }
  for (const f of ['users.json', 'tokens.json', 'integrations.json', 'checklists.json', 'announcements.json', 'slack-links.json']) {
    const p = path.join(D, f);
    if (await fs.access(p).then(() => true, () => false)) { await vault.writeJson(p, await vault.readJson(p, null)); n++; }
  }
  for (const f of await ls(path.join(D, 'projects'))) {
    if (!f.endsWith('.json')) continue;
    const p = path.join(D, 'projects', f);
    await vault.writeJson(p, await vault.readJson(p, null)); n++;
  }
  for (const f of await ls(path.join(D, 'tts'))) {
    if (!f.endsWith('.mp3')) continue;
    const p = path.join(D, 'tts', f);
    await vault.writeBlob(p, await fs.readFile(p)); await fs.rm(p, { force: true }); n++;
  }
  await fs.rm(path.join(D, 'tmp'), { recursive: true, force: true }); // old upload folder
  if (n) console.log(`  🔐 Encrypted ${n} existing file${n > 1 ? 's' : ''} at rest`);
}

/** One-time: mask personal numbers in meetings stored before PII masking existed. */
async function migratePiiMasking() {
  if (!piiMaskingOn()) return;
  let n = 0;
  for (const s of await store.listSessions()) {
    if (s.piiMasked) continue;
    await store.updateSession(s.id, (x) => {
      const t = maskSegments(x.transcript || []);
      x.transcript = t.segments;
      x.piiHits = t.hits;
      x.liveTranscript = maskSegments(x.liveTranscript || []).segments;
      if (x.notes) x.notes = maskDeep(x.notes);
      if (x.notesByLang) x.notesByLang = maskDeep(x.notesByLang);
      x.piiMasked = true;
      if (t.hits.length) n++;
    });
  }
  if (n) console.log(`  🛡  Masked personal data in ${n} earlier meeting${n > 1 ? 's' : ''}`);
}

const keyFrom = vault.initKeys(store.DATA_DIR);
await vault.wipeWork();
await store.init();
await migrateToEncrypted();
await migratePiiMasking();
app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  Vinxa API  →  http://localhost:${PORT}`);
  console.log(`  Claude: ${claudeEnabled() ? 'on' : 'off'} · Speech-to-text: ${sttEnabled() ? sttLabel() : 'off'} · ElevenLabs voice: ${elevenEnabled() ? 'on' : 'off'}${DEMO ? ' · DEMO MODE' : ''}\n`);
  console.log(`  Encryption at rest → AES-256-GCM · key: ${keyFrom}`);
  console.log(`  MCP tools  →  POST http://localhost:${PORT}/mcp (Bearer token)`);
  console.log(`  Slack agent → ${slackBotEnabled() ? '/slack/events + /slack/commands' : 'off (set SLACK_BOT_TOKEN + SLACK_SIGNING_SECRET)'}\n`);
});
// daily pending-task nudges to Slack / Discord / webhooks
const BASE = (process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
announce.startAnnouncementLoop({ baseUrl: BASE });
startReminderLoop({
  sessionsFor: async (userId) => (await store.listSessions()).filter((x) => x.ownerId === userId),
  linkFor: (id) => `${BASE}/s/${id}`,
});
