export type Segment = { id: string; speaker: string; start: number; end: number; text: string; chunk?: number; translation?: string };
export type Speaker = { id: string; name: string; role?: string };

export type Highlight = { text: string; time?: number; importance: 'critical' | 'high' | 'normal' };
export type Decision = { text: string; decidedBy?: string };
export type ActionItem = { id: string; task: string; owner: string; due?: string; priority: 'high' | 'medium' | 'low'; done: boolean };
export type QA = { question: string; askedBy?: string; answer: string; answeredBy?: string; time?: number };

export type Notes = {
  title: string;
  tldr: string;
  spokenRecap: string;
  highlights: Highlight[];
  keyPoints: string[];
  decisions: Decision[];
  actionItems: ActionItem[];
  qa: QA[];
  openQuestions: string[];
  topics: string[];
  sentiment: { label: 'positive' | 'neutral' | 'mixed' | 'negative'; score: number; note: string };
  speakers: Speaker[];
  followUpEmail: { subject: string; body: string };
  /** Written for the person who recorded (from their name/role and their earlier meetings). Missing in offline drafts. */
  forYou?: ForYou;
};

export type ForYou = {
  youAre: string; // speaker id of the person recording, or ''
  myActionItems: { task: string; due?: string; priority: 'high' | 'medium' | 'low' }[];
  sinceLastTime: string; // what changed since the related earlier meeting, or ''
  earlierFollowUps: { task: string; status: 'done' | 'still_open' | 'changed'; note?: string }[];
  prepForNext: string[];
  tip: string;
};

export type Session = {
  id: string;
  title: string;
  template: string;
  context?: string;
  status: 'recording' | 'processing' | 'ready' | 'error';
  createdAt: string;
  durationMs: number;
  liveTranscript: Segment[];
  transcript: Segment[];
  speakers: Speaker[];
  notes: Notes | null;
  shareUrl: string;
  crm?: { customer: string; sentAt: string; status: string };
  error?: string;
  languages?: { notes: string; spoken: string[] };
  projectId?: string | null;
  /** recorded in Private mode: transcribed on the phone, no audio on the server */
  private?: boolean;
  /** offline draft made on the phone; replaced by the real session when it syncs */
  draft?: boolean;
  checklistId?: string | null;
  compliance?: Compliance | null;
  privacy?: Privacy | null;
};

export type PrivacyFinding = {
  type: string; severity: 'critical' | 'high' | 'medium' | 'low'; masked: string; requested?: boolean; byAI?: boolean;
  lineId: string; start: number; speaker: string; line: string;
  owner: 'customer' | 'employee' | 'third_party' | 'unknown'; initiatedBy: 'asked_by_employee' | 'volunteered' | 'unclear';
  verdict: 'violation' | 'risky' | 'ok'; note: string;
};
export type Privacy = {
  status: 'checking' | 'ready' | 'error'; error?: string; result?: 'clean' | 'risky' | 'violation';
  summary?: string; findings?: PrivacyFinding[]; counts?: Partial<Record<PrivacyFinding['verdict'], number>>; masking?: boolean; checkedAt?: string;
};

export type ComplianceStatus = 'covered' | 'partial' | 'missed' | 'clear' | 'violated';
export type Compliance = {
  checklistId: string; name: string; status: 'checking' | 'ready' | 'error'; error?: string;
  score?: number; verdict?: 'pass' | 'pass_with_notes' | 'needs_review' | 'fail';
  counts?: { total: number; missed: number; violated: number; partial: number };
  summary?: string; checkedAt?: string;
  items?: { id: string; text: string; kind: 'must' | 'must_not'; status: ComplianceStatus; note: string; evidence: { lineId: string; start: number; speaker: string; text: string; translation?: string }[] }[];
};

export type SessionSummary = {
  id: string;
  title: string;
  template: string;
  createdAt: string;
  durationMs: number;
  status: Session['status'];
  tldr: string;
  topics: string[];
  speakerCount: number;
  openActions: number;
  shareUrl: string;
  pendingSync?: boolean;
  hasDraft?: boolean;
  projectId?: string | null;
  compliance?: { score?: number; verdict?: Compliance['verdict']; status: Compliance['status']; name: string } | null;
  privacy?: { status: Privacy['status']; violations?: number; risky?: number; total?: number } | null;
};

export type GlobalAction = ActionItem & { sessionId: string; sessionTitle: string; createdAt: string };

export type ChatMsg = { id: string; role: 'user' | 'assistant'; content: string };

export type Template = { id: string; label: string; icon: string; context: string; color: string };
