// Compliance checklists: what must (or must never) be said in a meeting, scored after the call with transcript proof.
// Built for regulated selling (insurance, loans, investments) where a missed disclosure means mis-selling.
// Stored per account in data/checklists.json.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './store.js';
import { readJson, writeJson } from './crypto.js';

const FILE = path.join(DATA_DIR, 'checklists.json');
let chain = Promise.resolve();
const locked = (fn) => (chain = chain.then(fn, fn));
const readAll = () => readJson(FILE, {});
const newId = (p) => `${p}_${crypto.randomBytes(5).toString('hex')}`;

// Starter templates: generic disclosure points, to edit to your own policy. Not legal advice.
export const TEMPLATES = [
  {
    key: 'insurance', name: 'Insurance sale', icon: 'umbrella',
    items: [
      { text: 'Lock-in period explained', hint: 'how many years money cannot be withdrawn' },
      { text: 'All charges disclosed', hint: 'premium allocation, policy admin, fund management or other charges' },
      { text: 'Market risk explained', hint: 'returns are not guaranteed / linked to market' },
      { text: 'Surrender or early-exit penalty explained' },
      { text: 'Premium paying term and policy term stated' },
      { text: 'Free-look period mentioned', hint: 'customer can cancel within the free-look window' },
      { text: 'Main exclusions explained', hint: 'what is not covered' },
      { text: 'Promised guaranteed or assured returns', kind: 'must_not' },
      { text: 'Pressured the customer to decide today', kind: 'must_not' },
      { text: 'Asked the customer for an OTP, PIN, CVV or password', kind: 'must_not' },
    ],
  },
  {
    key: 'loan', name: 'Loan / credit', icon: 'cash',
    items: [
      { text: 'Interest rate and whether it is fixed or floating' },
      { text: 'Processing fee and other one-time charges' },
      { text: 'EMI amount and tenure' },
      { text: 'Prepayment / foreclosure charges' },
      { text: 'Late payment penalty' },
      { text: 'Consent taken for credit bureau check' },
      { text: 'Said approval is guaranteed', kind: 'must_not' },
      { text: 'Asked the customer for an OTP, PIN, CVV or password', kind: 'must_not' },
    ],
  },
  {
    key: 'investment', name: 'Investment advice', icon: 'trending-up',
    items: [
      { text: 'Customer risk profile / goals asked', hint: 'suitability' },
      { text: 'Market risk disclaimer given' },
      { text: 'Exit load or lock-in explained, if any' },
      { text: 'Expense ratio or fees mentioned' },
      { text: 'Product risk level explained' },
      { text: 'Promised fixed or guaranteed returns', kind: 'must_not' },
      { text: 'Asked the customer for an OTP, PIN, CVV or password', kind: 'must_not' },
    ],
  },
  {
    key: 'discovery', name: 'Sales discovery call', icon: 'search',
    items: [
      { text: 'Customer budget discussed' },
      { text: 'Timeline discussed' },
      { text: 'Decision maker identified' },
      { text: 'Current solution / pain points asked' },
      { text: 'Next step agreed with a date' },
    ],
  },
];

const cleanItems = (items) => (Array.isArray(items) ? items : [])
  .map((it) => ({
    id: /^it_[a-f0-9]{10}$/.test(it?.id) ? it.id : newId('it'),
    text: String(it?.text || '').trim().slice(0, 200),
    hint: String(it?.hint || '').trim().slice(0, 200),
    kind: it?.kind === 'must_not' ? 'must_not' : 'must',
  }))
  .filter((it) => it.text)
  .slice(0, 40);

export async function listChecklists(userId) { return (await readAll())[userId] || []; }
export async function getChecklist(userId, id) { return (await listChecklists(userId)).find((c) => c.id === id) || null; }

export function saveChecklist(userId, body, id = null) {
  return locked(async () => {
    const all = await readAll();
    const list = all[userId] || [];
    const name = String(body?.name || '').trim().slice(0, 80);
    const items = cleanItems(body?.items);
    if (!name) throw Object.assign(new Error('Give the checklist a name'), { status: 400 });
    if (!items.length) throw Object.assign(new Error('Add at least one item'), { status: 400 });
    let c;
    if (id) {
      c = list.find((x) => x.id === id);
      if (!c) throw Object.assign(new Error('Checklist not found'), { status: 404 });
      Object.assign(c, { name, items, updatedAt: new Date().toISOString() });
    } else {
      c = { id: newId('cl'), name, icon: String(body?.icon || 'shield-checkmark').slice(0, 40), items, createdAt: new Date().toISOString() };
      list.unshift(c);
    }
    all[userId] = list;
    await writeJson(FILE, all);
    return c;
  });
}

export function deleteChecklist(userId, id) {
  return locked(async () => {
    const all = await readAll();
    all[userId] = (all[userId] || []).filter((c) => c.id !== id);
    await writeJson(FILE, all);
  });
}

const POINTS = { covered: 1, clear: 1, partial: 0.5, missed: 0, violated: 0 };
/** Join Claude's verdicts with the checklist and the exact transcript lines (proof), and score it. */
export function buildReport(checklist, verdict, session) {
  const segs = session.transcript?.length ? session.transcript : session.liveTranscript || [];
  const byId = new Map(segs.map((g, i) => [g.id || `l${i}`, g]));
  const name = (id) => (session.speakers || []).find((x) => x.id === id)?.name || id;
  const items = checklist.items.map((it) => {
    const v = verdict.items.find((x) => x.id === it.id);
    const ok = it.kind === 'must_not' ? ['clear', 'violated'] : ['covered', 'partial', 'missed'];
    const status = v && ok.includes(v.status) ? v.status : it.kind === 'must_not' ? 'clear' : 'missed';
    const evidence = (v?.lineIds || []).map((lid) => byId.get(lid)).filter(Boolean).slice(0, 3)
      .map((g) => ({ lineId: g.id, start: g.start, speaker: name(g.speaker), text: g.text, translation: g.translation }));
    // a "covered" with no real line behind it is not proven → partial
    const proven = (status === 'covered' || status === 'partial' || status === 'violated') && !evidence.length ? (status === 'violated' ? 'violated' : 'partial') : status;
    return { id: it.id, text: it.text, kind: it.kind, status: proven, note: v?.note || '', evidence };
  });
  const score = Math.round((100 * items.reduce((n, it) => n + POINTS[it.status], 0)) / Math.max(1, items.length));
  const missed = items.filter((it) => it.status === 'missed').length;
  const violated = items.filter((it) => it.status === 'violated').length;
  const partial = items.filter((it) => it.status === 'partial').length;
  return {
    checklistId: checklist.id, name: checklist.name, status: 'ready', score,
    verdict: violated ? 'fail' : missed ? 'needs_review' : partial ? 'pass_with_notes' : 'pass',
    counts: { total: items.length, missed, violated, partial },
    summary: verdict.summary || '', items, checkedAt: new Date().toISOString(),
  };
}
