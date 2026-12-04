// Tiny file store, encrypted at rest (see crypto.js). One folder per session:
//   data/sessions/<id>/key.bin              – this meeting's data key, wrapped by the master key
//   data/sessions/<id>/session.json.enc     – metadata, transcript, notes
//   data/sessions/<id>/chunks/NNNNN.m4a.enc – raw audio chunks from the phone
//   data/sessions/<id>/full.mp3.enc         – stitched recording
//   data/sessions/<id>/recap-<hash>.mp3.enc – ElevenLabs spoken recap
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSessionFile, writeSessionFile, readJson, writeJson, forgetSessionKey } from './crypto.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.resolve(__dirname, '..', 'data');
const SESSIONS_DIR = path.join(DATA_DIR, 'sessions');

export const sessionDir = (id) => path.join(SESSIONS_DIR, id);
export const chunksDir = (id) => path.join(sessionDir(id), 'chunks');

// serialize writes per session so concurrent chunk uploads don't clobber each other
const locks = new Map();
function withLock(id, fn) {
  const prev = locks.get(id) || Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(id, next.catch(() => {}));
  return next;
}

export async function init() {
  await fs.mkdir(SESSIONS_DIR, { recursive: true });
  await fs.mkdir(path.join(DATA_DIR, 'tts'), { recursive: true });
}

export async function createSession(session) {
  await fs.mkdir(chunksDir(session.id), { recursive: true });
  await writeSessionFile(sessionDir(session.id), session.id, 'session.json', Buffer.from(JSON.stringify(session)));
  return session;
}

export async function getSession(id) {
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(id)) return null;
  try {
    return JSON.parse((await readSessionFile(sessionDir(id), id, 'session.json')).toString('utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn(`could not read meeting ${id}: ${e.message}`);
    return null;
  }
}

export function updateSession(id, mutator) {
  return withLock(id, async () => {
    const s = await getSession(id);
    if (!s) return null;
    const next = (await mutator(s)) || s;
    next.updatedAt = new Date().toISOString();
    await writeSessionFile(sessionDir(id), id, 'session.json', Buffer.from(JSON.stringify(next)));
    return next;
  });
}

/** Delete a meeting and its key: nothing of it can be decrypted afterwards. */
export async function deleteSession(id) {
  forgetSessionKey(id);
  await fs.rm(sessionDir(id), { recursive: true, force: true });
}

export async function listSessions() {
  const ids = await fs.readdir(SESSIONS_DIR).catch(() => []);
  const all = await Promise.all(ids.map(getSession));
  return all
    .filter(Boolean)
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

// ---------- projects: data/projects/<id>.json – a named group of related meetings (sessions carry projectId)
const PROJECTS_DIR = path.join(DATA_DIR, 'projects');
const projectFile = (id) => path.join(PROJECTS_DIR, `${id}.json`);

export async function createProject(p) {
  await fs.mkdir(PROJECTS_DIR, { recursive: true });
  await writeJson(projectFile(p.id), p);
  return p;
}
export async function getProject(id) {
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(id)) return null;
  return readJson(projectFile(id), null);
}
export function updateProject(id, mutator) {
  return withLock(`project:${id}`, async () => {
    const p = await getProject(id);
    if (!p) return null;
    const next = (await mutator(p)) || p;
    next.updatedAt = new Date().toISOString();
    await writeJson(projectFile(id), next);
    return next;
  });
}
export async function deleteProject(id) {
  await fs.rm(projectFile(id), { force: true });
  await fs.rm(`${projectFile(id)}.enc`, { force: true });
}
export async function listProjects() {
  const files = await fs.readdir(PROJECTS_DIR).catch(() => []);
  const ids = [...new Set(files.map((f) => f.match(/^(.+)\.json(\.enc)?$/)?.[1]).filter(Boolean))];
  const all = await Promise.all(ids.map(getProject));
  return all.filter(Boolean).sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''));
}
