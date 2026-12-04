// Local session storage – notes stay readable offline, and recordings made
// without a network are queued here and synced when the connection returns.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { api } from './api';
import type { Session, SessionSummary } from './types';
import type { LanguagePrefs } from './languages';
import type { ModelId } from './onDevice';

const SESSIONS = 'vinxa.sessions.v1';
const PENDING = 'vinxa.pending.v1';
const PROFILE = 'vinxa.profile.v1';
const SYNCED = 'vinxa.synced.v1'; // offline draft id → real session id, once synced
const CRM_QUEUE = 'vinxa.crm.v1'; // "Send to Vinxa" taps made while offline

export type PendingChunk = { uri: string; index: number; offsetMs: number; durationMs: number };
/** Private mode: text transcribed on the phone (no audio). Times are seconds from meeting start. */
export type PendingTextChunk = { index: number; offsetMs: number; durationMs: number; lines: { id: string; start: number; end: number; text: string }[] };
export type PendingSync = {
  localId: string;
  sessionId?: string;
  title: string;
  template: string;
  context: string;
  projectId?: string;
  createdAt: string;
  durationMs: number;
  chunks: PendingChunk[]; // chunks not yet uploaded
  private?: boolean; // recorded in Private mode – only text is synced
  textChunks?: PendingTextChunk[];
  markers?: number[]; // "flag moment" taps, in seconds
};

export type Profile = {
  name: string;
  /** e.g. "Sales lead at Calquors" – lets Claude write notes for you (your to-dos, your follow-up email) */
  role?: string;
  autoPlayRecap: boolean;
  noiseSuppression?: boolean;
  languages?: LanguagePrefs;
  /** Private mode: transcribe on the phone with whisper.rn; audio never leaves the device */
  privateMode?: boolean;
  privateModel?: ModelId;
  /** Which on-device engine Private mode uses: the phone's own (Google) recognizer, or whisper.rn. Default: google */
  privateEngine?: 'google' | 'whisper';
};

async function readJSON<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

// ---------- cached sessions
export async function cacheSession(s: Session) {
  const all = await readJSON<Record<string, Session>>(SESSIONS, {});
  all[s.id] = s;
  await AsyncStorage.setItem(SESSIONS, JSON.stringify(all));
}
export async function getCachedSession(id: string) {
  return (await readJSON<Record<string, Session>>(SESSIONS, {}))[id] || null;
}
export async function removeCachedSession(id: string) {
  const all = await readJSON<Record<string, Session>>(SESSIONS, {});
  delete all[id];
  await AsyncStorage.setItem(SESSIONS, JSON.stringify(all));
}
export async function getCachedSummaries(): Promise<SessionSummary[]> {
  const all = Object.values(await readJSON<Record<string, Session>>(SESSIONS, {})).filter((s) => !s.draft);
  return all
    .map((s) => ({
      id: s.id,
      title: s.notes?.title || s.title,
      template: s.template,
      createdAt: s.createdAt,
      durationMs: s.durationMs,
      status: s.status,
      tldr: s.notes?.tldr || '',
      topics: s.notes?.topics || [],
      speakerCount: s.speakers?.length || 0,
      openActions: (s.notes?.actionItems || []).filter((a) => !a.done).length,
      shareUrl: s.shareUrl,
    }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

// ---------- offline queue
export async function getPending() {
  return readJSON<PendingSync[]>(PENDING, []);
}
export async function savePending(p: PendingSync) {
  const all = (await getPending()).filter((x) => x.localId !== p.localId);
  all.push(p);
  await AsyncStorage.setItem(PENDING, JSON.stringify(all));
}
export async function dropPending(localId: string) {
  const all = (await getPending()).filter((x) => x.localId !== localId);
  await AsyncStorage.setItem(PENDING, JSON.stringify(all));
}

// ---------- recordings still in progress (their queue is saved after every chunk, but they sync themselves)
const active = new Set<string>();
export function setRecordingActive(localId: string, on: boolean) {
  if (on) active.add(localId);
  else active.delete(localId);
}

// ---------- tell screens when an offline recording has turned into real notes
type SyncedListener = (e: { localId: string; sessionId: string; title: string }) => void;
const listeners = new Set<SyncedListener>();
export function onSynced(cb: SyncedListener) {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}
export async function getSyncedId(localId: string) {
  return (await readJSON<Record<string, string>>(SYNCED, {}))[localId] || null;
}
async function markSynced(localId: string, sessionId: string) {
  const all = await readJSON<Record<string, string>>(SYNCED, {});
  all[localId] = sessionId;
  await AsyncStorage.setItem(SYNCED, JSON.stringify(all));
}

// ---------- "Send to Vinxa" while offline
export type QueuedCrm = { sessionId: string; customer: string; queuedAt: string };
export async function queueCrm(sessionId: string, customer: string) {
  const all = (await readJSON<QueuedCrm[]>(CRM_QUEUE, [])).filter((x) => x.sessionId !== sessionId);
  all.push({ sessionId, customer, queuedAt: new Date().toISOString() });
  await AsyncStorage.setItem(CRM_QUEUE, JSON.stringify(all));
}
export async function getQueuedCrm() {
  return readJSON<QueuedCrm[]>(CRM_QUEUE, []);
}
async function flushCrm() {
  const left: QueuedCrm[] = [];
  for (const c of await getQueuedCrm()) {
    try {
      const r = await api.sendToCrm(c.sessionId, c.customer);
      const cached = await getCachedSession(c.sessionId);
      if (cached) await cacheSession({ ...cached, crm: r.crm });
    } catch (e: any) {
      // network still down → keep it; a real error from the server (e.g. 404) → drop it
      if (isNetworkError(e)) left.push(c);
    }
  }
  await AsyncStorage.setItem(CRM_QUEUE, JSON.stringify(left));
}

/** True when the request never reached the server (offline, timeout) – as opposed to an error it sent back. */
export function isNetworkError(e: any) {
  return !e?.status && /network|failed to fetch|took too long|timed? ?out|unreachable|offline|connect/i.test(String(e?.message || e));
}

let syncing = false;
/** Upload any queued recordings and generate their notes; then send queued CRM updates. Returns the number synced. */
export async function syncPending(): Promise<number> {
  if (syncing) return 0;
  syncing = true;
  let synced = 0;
  try {
    for (const p of await getPending()) {
      if (active.has(p.localId)) continue; // still being recorded – that recorder uploads it itself
      try {
        if (!p.sessionId) {
          const s = await api.createSession({ title: p.title, template: p.template, context: p.context, languages: (await getProfile()).languages, projectId: p.projectId, private: p.private });
          p.sessionId = s.id;
          await savePending(p);
        }
        while (p.textChunks?.length) {
          await api.uploadText(p.sessionId!, p.textChunks[0]);
          p.textChunks.shift();
          await savePending(p);
        }
        while (p.chunks.length) {
          await api.uploadChunk(p.sessionId!, p.chunks[0]);
          p.chunks.shift();
          await savePending(p);
        }
        const done = await api.finalize(p.sessionId!, p.durationMs, p.markers || []);
        await cacheSession(done);
        await removeCachedSession(p.localId); // the offline draft is replaced by the real notes
        await markSynced(p.localId, done.id);
        await dropPending(p.localId);
        synced++;
        listeners.forEach((cb) => cb({ localId: p.localId, sessionId: done.id, title: done.notes?.title || done.title }));
      } catch {
        // still offline – try again later
      }
    }
    await flushCrm().catch(() => {});
  } finally {
    syncing = false;
  }
  return synced;
}

/** Signing out: remove this account's meetings, drafts and queues from the phone. */
export async function clearLocalData() {
  await AsyncStorage.multiRemove([SESSIONS, PENDING, SYNCED, CRM_QUEUE]);
}

// ---------- profile
export async function getProfile(): Promise<Profile> {
  return readJSON<Profile>(PROFILE, { name: '', autoPlayRecap: false });
}
export async function saveProfile(p: Profile) {
  await AsyncStorage.setItem(PROFILE, JSON.stringify(p));
}
