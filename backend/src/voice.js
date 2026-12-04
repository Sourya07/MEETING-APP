// Voice-based speaker labels. A speaker-embedding model (WeSpeaker ResNet34, ONNX via sherpa-onnx) turns each
// transcript line into a "voiceprint". Lines are then grouped into speakers by clustering ALL of the meeting's
// voiceprints together (re-run after every live chunk), so earlier labels get corrected as evidence builds up.
//
// Why not a fixed similarity cutoff: on one phone mic every voice shares the same channel/room colouring, so raw
// similarities are all high (same person ≈ 0.90–0.96, different people ≈ 0.60–0.85 on real recordings).
// So we (1) subtract the meeting's average voiceprint (removes the shared phone/room component) and cluster on
// what's left, then (2) merge groups whose raw voices are about as alike *between* them as *within* them –
// which keeps one person from being split while two real people stay apart.
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODEL = path.resolve(ROOT, process.env.VOICE_MODEL || 'models/wespeaker_en_voxceleb_resnet34_LM.onnx');
const CENTERED_TH = () => Number(process.env.VOICE_SPLIT_THRESHOLD || 0); // stop merging when centered similarity < this
const MERGE_MARGIN = () => Number(process.env.VOICE_MERGE_MARGIN || 0.04); // tuned on real phone recordings // merge if between ≥ min(within) − margin
const RAW_SAME = Number(process.env.VOICE_RAW_SAME || 0.87); // with < 3 lines: same person if raw cosine ≥ this
const MAX_SPEAKERS = Number(process.env.VOICE_MAX_SPEAKERS || 6);
// how alike two groups must sound (between) vs. how consistent each group is (within) to be the same person
function mergeBar(wa, wb) {
  const rule = process.env.VOICE_MERGE_RULE || 'mean';
  const real = [wa, wb].filter((w) => w < 1); // singletons have no within-score
  if (!real.length) return RAW_SAME;
  const w = rule === 'max' ? Math.max(...real) : rule === 'min' ? Math.min(...real) : real.reduce((a, b) => a + b, 0) / real.length;
  return w - MERGE_MARGIN();
}
const MAX_ITEMS = 500;
const MIN_FOR_CENTERING = 6; // fewer voiced lines than this: no channel subtraction yet (avoids early flicker)
const MIN_SPEAKER_SEC = Number(process.env.VOICE_MIN_SPEAKER_SEC || 3); // groups with less speech are folded in // live re-clustering window (older lines keep their labels)
const MIN_SEC = 0.7; // shorter lines ("Okay.") are too short to fingerprint – they inherit the previous speaker

let sherpa, extractor;
export const voiceEnabled = () => existsSync(MODEL) && process.env.VOICE_DIARIZE !== '0';

function getExtractor() {
  sherpa ??= require('sherpa-onnx-node');
  extractor ??= new sherpa.SpeakerEmbeddingExtractor({ model: MODEL, numThreads: 2, debug: false });
  return extractor;
}

export function readWav(file) {
  sherpa ??= require('sherpa-onnx-node');
  return sherpa.readWave(file); // { samples: Float32Array, sampleRate }
}

function normalize(v) {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return v.map((x) => x / n);
}
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

function embed(samples, sampleRate) {
  const ex = getExtractor();
  const stream = ex.createStream();
  stream.acceptWaveform({ samples, sampleRate });
  stream.inputFinished();
  if (!ex.isReady(stream)) return null;
  return normalize(Array.from(ex.compute(stream)));
}

/** Voiceprint per line (null for lines too short). words[].start/end are seconds within this audio. */
export function embedLines(words, { samples, sampleRate }) {
  return words.map((w) => {
    const dur = (w.end ?? 0) - (w.start ?? 0);
    if (dur < MIN_SEC) return null;
    const a = Math.max(0, Math.floor(w.start * sampleRate));
    const b = Math.min(samples.length, Math.ceil(w.end * sampleRate));
    return b - a > sampleRate * MIN_SEC ? embed(samples.subarray(a, b), sampleRate) : null;
  });
}

/**
 * Cluster voiceprints into speakers. items: [{ v, dur }]. Returns 0-based labels numbered by first appearance.
 * Average linkage with Lance–Williams updates on two matrices (centered + raw similarity).
 */
export function clusterVoices(items) {
  const n = items.length;
  if (!n) return [];
  if (n < MIN_FOR_CENTERING) {
    // too few lines to estimate the shared phone/room sound – compare raw voiceprints to each group's average
    const groups = []; // { sum, n }
    return items.map((it) => {
      let bi = -1, bs = -Infinity;
      groups.forEach((g, i) => { const sim = dot(it.v, normalize(g.sum)); if (sim > bs) { bs = sim; bi = i; } });
      if (bi < 0 || bs < RAW_SAME) { groups.push({ sum: [...it.v] }); return groups.length - 1; }
      groups[bi].sum = groups[bi].sum.map((x, k) => x + it.v[k]);
      return bi;
    });
  }
  const dim = items[0].v.length;
  const mean = new Array(dim).fill(0);
  for (const it of items) for (let k = 0; k < dim; k++) mean[k] += it.v[k] / n;
  const cen = items.map((it) => normalize(it.v.map((x, k) => x - mean[k])));

  // pairwise similarity matrices
  const C = [], R = [];
  for (let i = 0; i < n; i++) { C.push(new Float64Array(n)); R.push(new Float64Array(n)); }
  for (let i = 0; i < n; i++) for (let j = i; j < n; j++) {
    C[i][j] = C[j][i] = dot(cen[i], cen[j]);
    R[i][j] = R[j][i] = dot(items[i].v, items[j].v);
  }
  // clusters: members, size, within-raw (avg pairwise, 1 for singletons)
  let clusters = items.map((_, i) => ({ id: i, m: [i], w: 1 }));
  const alive = new Set(clusters.map((c) => c.id));
  const size = (id) => clusters[id].m.length;
  const merge = (a, b) => {
    const na = size(a), nb = size(b);
    // within-raw of merged cluster: (pairs in a + pairs in b + cross pairs) / all pairs
    const pa = (na * (na - 1)) / 2, pb = (nb * (nb - 1)) / 2, pc = na * nb;
    const wa = na > 1 ? clusters[a].w : 0, wb = nb > 1 ? clusters[b].w : 0;
    clusters[a].w = (wa * pa + wb * pb + R[a][b] * pc) / (pa + pb + pc);
    for (const c of alive) {
      if (c === a || c === b) continue;
      C[a][c] = C[c][a] = (na * C[a][c] + nb * C[b][c]) / (na + nb);
      R[a][c] = R[c][a] = (na * R[a][c] + nb * R[b][c]) / (na + nb);
    }
    clusters[a].m.push(...clusters[b].m);
    alive.delete(b);
  };
  const best = (M, ok) => {
    let bi = -1, bj = -1, bs = -Infinity;
    const ids = [...alive];
    for (let x = 0; x < ids.length; x++) for (let y = x + 1; y < ids.length; y++) {
      const i = ids[x], j = ids[y];
      if (M[i][j] > bs && (!ok || ok(i, j))) { bs = M[i][j]; bi = i; bj = j; }
    }
    return { bi, bj, bs };
  };

  // 1) centered agglomerative clustering
  for (;;) {
    if (alive.size <= 1) break;
    const { bi, bj, bs } = best(C);
    if (bs < CENTERED_TH()) break;
    merge(bi, bj);
  }
  // 2) merge groups that sound as alike between them as within them (same person, different moods/languages)
  const within = (id) => (size(id) > 1 ? clusters[id].w : 1);
  for (;;) {
    if (alive.size <= 1) break;
    const { bi, bj } = best(R, (i, j) => R[i][j] >= mergeBar(within(i), within(j)));
    if (bi < 0) break;
    merge(bi, bj);
  }
  // 3) fold groups with too little speech (a cough, a stray word, one odd line) into the most similar real one
  const speech = (id) => clusters[id].m.reduce((s, i) => s + (items[i].dur || 0), 0);
  for (const id of [...alive]) {
    if (alive.size <= 1) break;
    if (speech(id) >= MIN_SPEAKER_SEC) continue;
    let target = -1, ts = -Infinity;
    for (const o of alive) if (o !== id && speech(o) >= MIN_SPEAKER_SEC && R[id][o] > ts) { ts = R[id][o]; target = o; }
    if (target >= 0) merge(target, id);
  }
  // 4) cap the number of speakers
  while (alive.size > MAX_SPEAKERS) { const { bi, bj } = best(R); merge(bi, bj); }

  // number by first appearance
  const groups = [...alive].map((id) => clusters[id].m).sort((a, b) => Math.min(...a) - Math.min(...b));
  const labels = new Array(n);
  groups.forEach((g, k) => g.forEach((i) => (labels[i] = k)));
  return labels;
}

/** Give every line a speaker from the clustered voiceprints; lines without one inherit the previous line's. */
function applyLabels(lines, vecs, durs) {
  const idx = [], items = [];
  vecs.forEach((v, i) => { if (v) { idx.push(i); items.push({ v, dur: durs[i] }); } });
  const labels = clusterVoices(items);
  const out = new Array(lines.length);
  let last = 0, k = 0;
  for (let i = 0; i < lines.length; i++) {
    if (k < idx.length && idx[k] === i) last = labels[k++];
    out[i] = last;
  }
  return { out, count: new Set(labels).size || 1 };
}

/**
 * Live: add this chunk's lines (with voiceprints) to the session's store and re-cluster the whole meeting.
 * state = { items: [{ id, v, dur }] } (persisted per session). newLines = [{ id, v, dur }].
 * Returns { state, labels: { [lineId]: 0-based speaker } } covering the re-clustered window.
 */
export function relabelLive(state = {}, newLines = []) {
  state.items = [...(state.items || []), ...newLines.map((l) => ({ id: l.id, dur: l.dur, v: l.v ? l.v.map((x) => Math.round(x * 1e4) / 1e4) : null }))];
  const win = state.items.slice(-MAX_ITEMS);
  const { out } = applyLabels(win, win.map((x) => x.v), win.map((x) => x.dur));
  const labels = {};
  win.forEach((x, i) => (labels[x.id] = out[i]));
  return { state, labels };
}

/** Final pass over a whole recording: label words[] in place. Returns the speaker count. */
export function clusterByVoice(words, audio) {
  const vecs = embedLines(words, audio);
  const { out, count } = applyLabels(words, vecs, words.map((w) => (w.end ?? 0) - (w.start ?? 0)));
  words.forEach((w, i) => (w.speaker_id = `speaker_${out[i]}`));
  return count;
}
