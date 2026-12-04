// Tiny JSON-file store. One folder per session:
//   data/sessions/<id>/session.json   – metadata, transcript, notes
//   data/sessions/<id>/chunks/NNNN.m4a – raw audio chunks from the phone
//   data/sessions/<id>/full.mp3        – stitched recording
//   data/sessions/<id>/recap.mp3       – ElevenLabs spoken recap
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.resolve(__dirname, '..', 'data');
const SESSIONS_DIR = path.join(DATA_DIR, 'sessions');

export const sessionDir = (id) => path.join(SESSIONS_DIR, id);
export const chunksDir = (id) => path.join(sessionDir(id), 'chunks');
const sessionFile = (id) => path.join(sessionDir(id), 'session.json');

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
  await fs.writeFile(sessionFile(session.id), JSON.stringify(session, null, 2));
  return session;
}

export async function getSession(id) {
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(id)) return null;
  try {
    return JSON.parse(await fs.readFile(sessionFile(id), 'utf8'));
  } catch {
    return null;
  }
}

export function updateSession(id, mutator) {
  return withLock(id, async () => {
    const s = await getSession(id);
    if (!s) return null;
    const next = (await mutator(s)) || s;
    next.updatedAt = new Date().toISOString();
    await fs.writeFile(sessionFile(id), JSON.stringify(next, null, 2));
    return next;
  });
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
  await fs.writeFile(projectFile(p.id), JSON.stringify(p, null, 2));
  return p;
}
export async function getProject(id) {
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(id)) return null;
  try { return JSON.parse(await fs.readFile(projectFile(id), 'utf8')); } catch { return null; }
}
export function updateProject(id, mutator) {
  return withLock(`project:${id}`, async () => {
    const p = await getProject(id);
    if (!p) return null;
    const next = (await mutator(p)) || p;
    next.updatedAt = new Date().toISOString();
    await fs.writeFile(projectFile(id), JSON.stringify(next, null, 2));
    return next;
  });
}
export async function deleteProject(id) {
  await fs.rm(projectFile(id), { force: true });
}
export async function listProjects() {
  const files = await fs.readdir(PROJECTS_DIR).catch(() => []);
  const all = await Promise.all(files.filter((f) => f.endsWith('.json')).map((f) => getProject(f.slice(0, -5))));
  return all.filter(Boolean).sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''));
}
