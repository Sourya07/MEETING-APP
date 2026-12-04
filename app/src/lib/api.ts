import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { File } from 'expo-file-system';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { LanguagePrefs } from './languages';
import type { PendingTextChunk } from './storage';
import { getAuth, setAuth, type User } from './auth';
import type { GlobalAction, Session, SessionSummary, ActionItem, Speaker, ChatMsg } from './types';

const KEY = 'vinxa.apiBase';
let cachedBase: string | null = null;

/** Default: EXPO_PUBLIC_API_URL, else the same machine that serves the Expo bundle, port 4000. */
export function defaultApiBase() {
  if (process.env.EXPO_PUBLIC_API_URL) return process.env.EXPO_PUBLIC_API_URL.replace(/\/$/, '');
  const host = Constants.expoConfig?.hostUri?.split(':')[0];
  return host ? `http://${host}:4000` : 'http://localhost:4000';
}

export async function getApiBase() {
  if (cachedBase) return cachedBase;
  cachedBase = ((await AsyncStorage.getItem(KEY)) || defaultApiBase()).replace(/\/$/, '');
  return cachedBase as string;
}

export async function setApiBase(url: string) {
  const clean = url.trim().replace(/\/$/, '');
  cachedBase = clean || defaultApiBase();
  if (clean) await AsyncStorage.setItem(KEY, clean);
  else await AsyncStorage.removeItem(KEY);
}

async function req<T>(path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const base = await getApiBase();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), init.timeoutMs ?? 20000);
  try {
    const isForm = typeof FormData !== 'undefined' && init.body instanceof FormData;
    const auth = await getAuth();
    const authHeader: Record<string, string> = auth ? { Authorization: `Bearer ${auth.token}` } : {};
    const res = await fetch(`${base}${path}`, {
      ...init,
      signal: ctrl.signal,
      headers: isForm ? { ...authHeader, ...((init.headers as any) || {}) } : { 'Content-Type': 'application/json', ...authHeader, ...((init.headers as any) || {}) },
    });
    // token no longer valid (signed out elsewhere, server reset) → back to the sign-in screen
    if (res.status === 401 && auth && !path.startsWith('/api/auth/')) await setAuth(null);
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const err: Error & { status?: number } = new Error(data?.error || `Request failed (${res.status})`);
      err.status = res.status; // the server answered – not a network problem
      throw err;
    }
    return data as T;
  } catch (e: any) {
    if (e?.name === 'AbortError') throw new Error('The server took too long to respond');
    throw e;
  } finally {
    clearTimeout(t);
  }
}

type AuthResult = { token: string; user: User; adopted?: number };

export const api = {
  register: (body: { email: string; password: string; name?: string }) => req<AuthResult>('/api/auth/register', { method: 'POST', body: JSON.stringify(body), timeoutMs: 15000 }),
  login: (body: { email: string; password: string }) => req<AuthResult>('/api/auth/login', { method: 'POST', body: JSON.stringify(body), timeoutMs: 15000 }),
  logout: () => req<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  me: () => req<{ user: User; meetings: number; projects: number }>('/api/auth/me'),

  health: () => req<{ ok: boolean; demo: boolean; claude: boolean; elevenlabs: boolean; model: string }>('/api/health', { timeoutMs: 6000 }),
  listSessions: () => req<SessionSummary[]>('/api/sessions'),
  listActions: () => req<GlobalAction[]>('/api/actions'),
  getSession: (id: string) => req<Session>(`/api/sessions/${id}`),
  createSession: (body: { title?: string; template?: string; context?: string; languages?: LanguagePrefs; projectId?: string; private?: boolean; me?: { name?: string; role?: string } }) =>
    req<Session>('/api/sessions', { method: 'POST', body: JSON.stringify(body), timeoutMs: 10000 }),
  deleteSession: (id: string) => req<{ ok: boolean }>(`/api/sessions/${id}`, { method: 'DELETE' }),

  uploadChunk: async (id: string, chunk: { uri: string; index: number; offsetMs: number; durationMs: number }) => {
    const form = new FormData();
    if (Platform.OS === 'web') {
      // web recorder gives a blob: URL
      const blob = await (await fetch(chunk.uri)).blob();
      const ext = blob.type.includes('mp4') ? 'm4a' : 'webm';
      form.append('audio', blob, `chunk-${chunk.index}.${ext}`);
    } else {
      // Expo SDK 58 replaces global fetch with expo/fetch, which rejects RN-style { uri, name, type } parts
      // ("Unsupported FormDataPart"). expo-file-system's File implements Blob (.bytes()), which it accepts.
      form.append('audio', new File(chunk.uri) as any);
    }
    form.append('index', String(chunk.index));
    form.append('offsetMs', String(Math.round(chunk.offsetMs)));
    form.append('durationMs', String(Math.round(chunk.durationMs)));
    return req<{ index: number; segments: Session['liveTranscript']; relabel?: Record<string, string> }>(`/api/sessions/${id}/chunks`, { method: 'POST', body: form, timeoutMs: 30000 });
  },

  /** Private mode: send lines transcribed on the phone (text only, no audio). Returns updated speaker labels. */
  uploadText: (id: string, chunk: PendingTextChunk) =>
    req<{ index: number; relabel?: Record<string, string> }>(`/api/sessions/${id}/text-chunks`, { method: 'POST', body: JSON.stringify(chunk), timeoutMs: 20000 }),

  news: (id: string, refresh = false) => req<MeetingNews>(`/api/sessions/${id}/news${refresh ? '?refresh=1' : ''}`, { timeoutMs: 15000 }),

  // projects: related meetings grouped together, with a combined summary
  listProjects: () => req<ProjectSummary[]>('/api/projects'),
  createProject: (body: { name: string; description?: string }) => req<Project>('/api/projects', { method: 'POST', body: JSON.stringify(body) }),
  getProject: (id: string) => req<Project>(`/api/projects/${id}`),
  updateProject: (id: string, body: { name?: string; description?: string }) => req<Project>(`/api/projects/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteProject: (id: string) => req<{ ok: boolean }>(`/api/projects/${id}`, { method: 'DELETE' }),
  summarizeProject: (id: string, languages?: LanguagePrefs) =>
    req<Project>(`/api/projects/${id}/summary`, { method: 'POST', body: JSON.stringify({ languages }), timeoutMs: 180000 }),
  setMeetingProject: (sessionId: string, projectId: string | null) =>
    req<Session>(`/api/sessions/${sessionId}`, { method: 'PATCH', body: JSON.stringify({ projectId }) }),

  finalize: (id: string, durationMs: number, markers: number[] = []) =>
    req<Session>(`/api/sessions/${id}/finalize`, { method: 'POST', body: JSON.stringify({ durationMs, markers }), timeoutMs: 180000 }),

  patch: (id: string, body: { title?: string; speakers?: Partial<Speaker>[]; actionItems?: Partial<ActionItem>[] }) =>
    req<Session>(`/api/sessions/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),

  /** Latest speaker labels of a private meeting being recorded. */
  liveLabels: (id: string) => req<{ relabel: Record<string, string> }>(`/api/sessions/${id}/labels`, { timeoutMs: 8000 }),

  /** Rewrite a finished meeting's notes, recap and translation in another language (kept once written). */
  setNotesLanguage: (id: string, notes: string) =>
    req<Session>(`/api/sessions/${id}/language`, { method: 'POST', body: JSON.stringify({ notes }), timeoutMs: 180000 }),

  ask: (id: string, question: string, history: ChatMsg[]) =>
    req<{ answer: string }>(`/api/sessions/${id}/ask`, {
      method: 'POST',
      body: JSON.stringify({ question, history: history.map(({ role, content }) => ({ role, content })) }),
      timeoutMs: 45000,
    }),

  recapAudio: (id: string) => req<{ url: string; text: string }>(`/api/sessions/${id}/recap-audio`, { method: 'POST', timeoutMs: 45000 }),
  tts: (text: string) => req<{ url: string }>('/api/tts', { method: 'POST', body: JSON.stringify({ text }), timeoutMs: 45000 }),
  sendToCrm: (id: string, customer: string) =>
    req<{ ok: boolean; delivered: boolean; crm: Session['crm'] }>(`/api/sessions/${id}/crm`, { method: 'POST', body: JSON.stringify({ customer }) }),
};

export type NewsItem = { headline: string; summary: string; whyItMatters: string; url: string; source: string; date: string };
export type MeetingNews = { status: 'loading' | 'waiting' | 'ready' | 'error'; items: NewsItem[]; fetchedAt?: string; error?: string };

export type ProjectMeeting = { id: string; title: string; createdAt: string; durationMs: number; status: string; tldr: string; openActions: number; speakerCount: number; shareUrl: string };
export type ProjectRollup = {
  overview: string; status: 'on_track' | 'at_risk' | 'blocked' | 'done'; statusNote: string;
  timeline: { meetingId: string; date: string; title: string; summary: string }[];
  keyDecisions: { text: string; meeting: string }[];
  openActionItems: { task: string; owner: string; due?: string; priority: 'high' | 'medium' | 'low'; meeting: string }[];
  progress: string[]; risks: string[]; openQuestions: string[]; nextSteps: string[]; spokenRecap: string;
  generatedAt: string; meetingIds: string[];
};
export type Project = { id: string; name: string; description: string; createdAt: string; updatedAt: string; shareUrl: string; meetings: ProjectMeeting[]; summary: ProjectRollup | null };
export type ProjectSummary = { id: string; name: string; description: string; createdAt: string; updatedAt: string; meetingCount: number; openActions: number; lastMeetingAt: string | null; status: ProjectRollup['status'] | null; shareUrl: string };
