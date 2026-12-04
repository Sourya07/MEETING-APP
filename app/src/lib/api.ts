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

export type AssistantMeeting = { id: string; title: string; when: string };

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

/** Audio links point at the same server the app talks to, whatever address the server thinks it has. */
async function onOurServer(url: string, path?: string) {
  const base = (await getApiBase()).replace(/\/$/, '');
  const p = path || url.replace(/^https?:\/\/[^/]+/, '');
  return `${base}${p}`;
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

/** Checklist to score the next recorded meeting against (picked on the "Ready to go live?" screen). */
let nextChecklistId: string | null = null;
export const setNextChecklist = (id: string | null) => { nextChecklistId = id; };
export const getNextChecklist = () => nextChecklistId;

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
    req<Session>('/api/sessions', { method: 'POST', body: JSON.stringify({ ...body, checklistId: nextChecklistId || undefined }), timeoutMs: 10000 })
      .then((s) => { nextChecklistId = null; return s; }),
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

  recapAudio: async (id: string) => {
    const r = await req<{ url: string; path?: string; text: string }>(`/api/sessions/${id}/recap-audio`, { method: 'POST', timeoutMs: 90000 });
    return { ...r, url: await onOurServer(r.url, r.path) };
  },
  tts: async (text: string) => {
    const r = await req<{ url: string; path?: string }>('/api/tts', { method: 'POST', body: JSON.stringify({ text }), timeoutMs: 90000 });
    return { url: await onOurServer(r.url, r.path) };
  },
  sendToCrm: (id: string, customer: string) =>
    req<{ ok: boolean; delivered: boolean; crm: Session['crm'] }>(`/api/sessions/${id}/crm`, { method: 'POST', body: JSON.stringify({ customer }) }),

  // Vinxa agent in Slack
  slackAgent: () => req<{ enabled: boolean; links: { slack: string; at: string }[] }>('/api/slack/agent'),
  slackAgentCode: () => req<{ code: string; expiresAt: string }>('/api/slack/agent/code', { method: 'POST' }),
  slackAgentUnlink: () => req<{ ok: boolean }>('/api/slack/agent', { method: 'DELETE' }),

  // compliance checklists
  checklists: () => req<{ checklists: Checklist[]; templates: ChecklistTemplate[] }>('/api/checklists'),
  saveChecklist: (c: { id?: string; name: string; icon?: string; items: Partial<ChecklistItem>[] }) =>
    c.id ? req<Checklist>(`/api/checklists/${c.id}`, { method: 'PUT', body: JSON.stringify(c) }) : req<Checklist>('/api/checklists', { method: 'POST', body: JSON.stringify(c) }),
  deleteChecklist: (id: string) => req<{ ok: boolean }>(`/api/checklists/${id}`, { method: 'DELETE' }),
  runCompliance: (sessionId: string, checklistId: string) =>
    req<Session>(`/api/sessions/${sessionId}/compliance`, { method: 'POST', body: JSON.stringify({ checklistId }) }),
  // Vinxa assistant: chat over all meetings
  assistant: (message: string, history: { role: 'user' | 'assistant'; content: string }[]) =>
    req<{ reply: string; meetings: AssistantMeeting[] }>('/api/assistant', { method: 'POST', body: JSON.stringify({ message, history }), timeoutMs: 120000 }),
  runPrivacy: (sessionId: string) => req<Session>(`/api/sessions/${sessionId}/privacy`, { method: 'POST' }),

  // team: Slack / Discord / any webhook
  integrations: () => req<Integrations>('/api/integrations'),
  saveIntegrations: (body: Partial<{ slack: HookInput | null; discord: HookInput | null; custom: HookInput | null; teams: HookInput | null; email: HookInput | null; people: Person[]; reminders: { enabled: boolean; hour: number }; digest: Partial<Integrations['digest']> }>) =>
    req<Integrations>('/api/integrations', { method: 'PUT', body: JSON.stringify(body) }),
  testIntegration: (target: TeamTarget) => req<SendResult>('/api/integrations/test', { method: 'POST', body: JSON.stringify({ target }), timeoutMs: 30000 }),
  teamUpdate: (id: string) => req<TeamUpdate>(`/api/sessions/${id}/team-update`),
  draftTeamUpdate: (id: string, draft = '', instruction = '') =>
    req<{ text: string; ai: boolean }>(`/api/sessions/${id}/team-update`, { method: 'POST', body: JSON.stringify({ draft, instruction }), timeoutMs: 90000 }),
  pushToTeam: (id: string, body: { text: string; targets: TeamTarget[]; actionIds: string[]; notifyAssignees: boolean }) =>
    req<SendResult>(`/api/sessions/${id}/push`, { method: 'POST', body: JSON.stringify(body), timeoutMs: 40000 }),
  // announcements: send a brief, then track acknowledgements, opens, tasks and questions
  announcements: () => req<AnnouncementSummary[]>('/api/announcements'),
  announcement: (id: string) => req<AnnouncementDetail>(`/api/announcements/${id}`),
  createAnnouncement: (body: NewAnnouncement) => req<AnnouncementDetail>('/api/announcements', { method: 'POST', body: JSON.stringify(body), timeoutMs: 120000 }),
  nudgeAnnouncement: (id: string) => req<AnnouncementDetail>(`/api/announcements/${id}/nudge`, { method: 'POST', timeoutMs: 60000 }),
  cancelAnnouncement: (id: string) => req<AnnouncementDetail>(`/api/announcements/${id}/cancel`, { method: 'POST' }),
  deleteAnnouncement: (id: string) => req<{ ok: boolean }>(`/api/announcements/${id}`, { method: 'DELETE' }),
  slackChannels: () => req<{ enabled: boolean; channels: SlackChannel[]; error?: string }>('/api/slack/channels', { timeoutMs: 30000 }),
  sendDigest: () => req<{ sent: string[]; nothing?: boolean }>('/api/digest/send', { method: 'POST', timeoutMs: 120000 }),
  remindTasks: (body: { targets?: TeamTarget[]; sessionId?: string; owner?: string } = {}) =>
    req<SendResult & { count?: number; nothing?: boolean }>('/api/actions/remind', { method: 'POST', body: JSON.stringify(body), timeoutMs: 40000 }),
};

export type TeamTarget = 'slack' | 'discord' | 'teams' | 'email' | 'custom';
export const TEAM_TARGETS: { key: TeamTarget; label: string; icon: string; color: string }[] = [
  { key: 'slack', label: 'Slack', icon: 'logo-slack', color: '#E01E5A' },
  { key: 'discord', label: 'Discord', icon: 'logo-discord', color: '#5865F2' },
  { key: 'teams', label: 'Teams', icon: 'logo-microsoft', color: '#7B83EB' },
  { key: 'email', label: 'Email', icon: 'mail', color: '#FFAD1F' },
  { key: 'custom', label: 'Webhook', icon: 'git-network-outline', color: '#00BA7C' },
];
export type SlackChannel = { id: string; name: string; private: boolean; member: boolean; members: number };
export type Destination = { type: 'slackbot' | TeamTarget; channel?: string; channelName?: string; lang?: string | null };
export type NewAnnouncement = {
  sessionId?: string; title?: string; text: string; actionIds: string[]; destinations: Destination[];
  ackRequired: boolean; nudgeAfterHours: number; scheduleAt?: string | null; approver?: { name: string; slack: string } | null;
};
export type AnnouncementStatus = 'pending_approval' | 'scheduled' | 'sending' | 'sent' | 'failed' | 'rejected' | 'cancelled';
export type AnnouncementSummary = {
  id: string; title: string; sessionId: string | null; status: AnnouncementStatus; createdAt: string; sentAt: string | null; scheduleAt: string | null;
  channels: string[]; ackRequired: boolean; acked: number; audience: number; opens: number; tasksDone: number; tasks: number; questions: number;
  approval: { name: string; decision: 'pending' | 'approved' | 'rejected' } | null;
};
export type AnnouncementDetail = AnnouncementSummary & {
  text: string; nudgeAfterHours: number; lastOpenAt: string | null;
  deliveries: { type: string; channel?: string; channelName?: string; lang?: string | null; ok: boolean; error?: string; permalink?: string }[];
  acknowledged: { id: string; name: string; at: string }[]; pending: { id: string; name: string }[];
  taskList: { actionId: string; owner: string; task: string; due?: string; priority: string; done: boolean }[];
  questionsList: { user: string; name: string; text: string; answer: string; at: string }[];
  nudges: { at: string; count: number; auto: boolean }[];
};
export type HookInput = { url?: string; name?: string };
export type Person = { name: string; slack?: string; discord?: string; email?: string };
export type Hook = { connected: boolean; name: string; hint: string | null };
export type Integrations = {
  slack: Hook; discord: Hook; custom: Hook; teams: Hook; email: Hook & { available: boolean }; people: Person[];
  reminders: { enabled: boolean; hour: number; lastSent: string | null };
  digest: { enabled: boolean; day: number; hour: number; slackChannel: string; lastSent: string | null };
};
export type Push = { at: string; via: 'app' | 'mcp' | 'announcement'; sent: TeamTarget[]; mentioned?: string[] };
export type TeamUpdate = { text: string; ai: boolean; actions: ActionItem[]; connected: TeamTarget[]; people: Person[]; pushes: Push[] };
export type SendResult = { sent: TeamTarget[]; failed: { target: TeamTarget; error: string }[]; mentioned: string[]; pushes?: Push[] };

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

export type ChecklistItem = { id: string; text: string; hint?: string; kind: 'must' | 'must_not' };
export type Checklist = { id: string; name: string; icon?: string; items: ChecklistItem[]; createdAt: string };
export type ChecklistTemplate = { key: string; name: string; icon: string; items: Omit<ChecklistItem, 'id'>[] };
