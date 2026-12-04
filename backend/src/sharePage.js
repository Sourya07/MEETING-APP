// Public "shared notes" page served at /s/:id – same dark look as the app.
import { fmtTime } from './segments.js';

const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CSS = `
*{box-sizing:border-box}body{margin:0;background:#000000;color:#E7E9EA;font-family:Inter,system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:720px;margin:0 auto;padding:32px 20px 80px}
.eyebrow{color:#71767B;font-size:14px;margin:0 0 4px}.h1{font-size:34px;font-weight:800;letter-spacing:-.02em;margin:0 0 12px;line-height:1.1}
.meta{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:24px}.chip{background:#16181C;border:1px solid #2F3336;border-radius:999px;padding:6px 12px;font-size:13px;color:#C9CCDA}
.hero{background:linear-gradient(160deg,#202327 0%,#16181C 55%,#0A0A0A 100%);border:1px solid #2F3336;border-radius:24px;padding:22px;margin-bottom:22px}
.hero .k{font-size:11px;letter-spacing:.14em;font-weight:700;color:#9BA1A6;opacity:.85}.hero p{font-size:18px;line-height:1.5;margin:8px 0 0;font-weight:500}
h2{font-size:19px;margin:30px 0 12px;font-weight:700}.card{background:#0F0F10;border:1px solid #2F3336;border-radius:18px;padding:14px 16px;margin-bottom:10px}
.row{display:flex;gap:12px;align-items:flex-start}.dot{width:8px;height:8px;border-radius:9px;margin-top:8px;flex:none}
.muted{color:#71767B}.small{font-size:13px}.tag{font-size:11px;font-weight:700;padding:3px 8px;border-radius:999px;text-transform:uppercase;letter-spacing:.06em}
.high,.critical{background:#3A1D2A;color:#FF8FB1}.medium{background:#3A2E1A;color:#FFC772}.low,.normal{background:#1C2E2A;color:#62E0B5}
.q{font-weight:600}.a{color:#C9CCDA;margin-top:6px}.line{display:flex;gap:10px;padding:10px 0;border-bottom:1px solid #2F3336}
.who{font-weight:700;font-size:13px}.ts{font-size:12px;color:#71767B;font-variant-numeric:tabular-nums}
pre{white-space:pre-wrap;font-family:inherit;margin:0;color:#C9CCDA;line-height:1.55}
.foot{margin-top:40px;color:#71767B;font-size:13px;text-align:center}.brand{color:#1D9BF0;font-weight:800}
`;
const COLORS = ['#FFFFFF', '#1D9BF0', '#00BA7C', '#FFD400', '#F91880', '#A78BFA'];

export function renderSharePage(s) {
  const n = s.notes || {};
  const speakers = n.speakers?.length ? n.speakers : s.speakers || [];
  const sp = (id) => speakers.find((x) => x.id === id) || { name: id };
  const color = (id) => COLORS[Math.max(0, speakers.findIndex((x) => x.id === id)) % COLORS.length];
  const date = new Date(s.createdAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
  const list = (items, fn) => (items?.length ? items.map(fn).join('') : '<p class="muted">Nothing captured.</p>');

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${esc(n.title || s.title)} · Vinxa notes</title>
<meta property="og:title" content="${esc(n.title || s.title)}"/>
<meta property="og:description" content="${esc(n.tldr || '')}"/>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>${CSS}</style></head><body><div class="wrap">
<p class="eyebrow">Meeting notes · ${esc(date)}</p>
<div class="h1">${esc(n.title || s.title)}</div>
<div class="meta">
  <span class="chip">⏱ ${fmtTime((s.durationMs || 0) / 1000)}</span>
  <span class="chip">👥 ${speakers.length} speaker${speakers.length === 1 ? '' : 's'}</span>
  ${n.sentiment ? `<span class="chip">${esc(n.sentiment.label)} · ${Math.round(n.sentiment.score)}/100</span>` : ''}
  ${(n.topics || []).map((t) => `<span class="chip">#${esc(t)}</span>`).join('')}
</div>
<div class="hero"><div class="k">TL;DR</div><p>${esc(n.tldr || 'Notes are still being generated.')}</p></div>

<h2>Top moments</h2>
${list(n.highlights, (h) => `<div class="card row"><span class="dot" style="background:${h.importance === 'critical' ? '#FF7AA8' : h.importance === 'high' ? '#FFB86B' : '#1D9BF0'}"></span><div>${esc(h.text)}${h.time != null ? ` <span class="ts">${fmtTime(h.time)}</span>` : ''}</div></div>`)}

<h2>Decisions</h2>
${list(n.decisions, (d) => `<div class="card">✅ ${esc(d.text)}${d.decidedBy ? ` <span class="muted small">— ${esc(d.decidedBy)}</span>` : ''}</div>`)}

<h2>Action items</h2>
${list(n.actionItems, (a) => `<div class="card row"><div style="flex:1"><div>${a.done ? '☑️' : '⬜️'} ${esc(a.task)}</div><div class="muted small" style="margin-top:4px">${esc(a.owner || 'Unassigned')}${a.due ? ` · due ${esc(a.due)}` : ''}</div></div><span class="tag ${esc(a.priority)}">${esc(a.priority)}</span></div>`)}

<h2>Questions & answers</h2>
${list(n.qa, (q) => `<div class="card"><div class="q">${esc(q.question)}${q.askedBy ? ` <span class="muted small">— ${esc(q.askedBy)}</span>` : ''}</div><div class="a">${esc(q.answer)}${q.answeredBy ? ` <span class="muted small">— ${esc(q.answeredBy)}</span>` : ''}</div></div>`)}

${n.openQuestions?.length ? `<h2>Open questions & risks</h2>${list(n.openQuestions, (o) => `<div class="card">⚠️ ${esc(o)}</div>`)}` : ''}

${n.keyPoints?.length ? `<h2>Key points</h2>${list(n.keyPoints, (k) => `<div class="card">${esc(k)}</div>`)}` : ''}

<h2>Transcript</h2>
<div class="card">
${(s.transcript || []).map((t) => `<div class="line"><span class="ts" style="min-width:42px">${fmtTime(t.start)}</span><div><div class="who" style="color:${color(t.speaker)}">${esc(sp(t.speaker).name)}</div><div>${esc(t.text)}</div></div></div>`).join('') || '<p class="muted">No transcript.</p>'}
</div>
<div class="foot">Captured on a phone with <span class="brand">Vinxa</span> — the meeting fits in your pocket.</div>
</div></body></html>`;
}

// Public project page served at /p/:id – the roll-up across all meetings in a project.
const STATUS = { on_track: ['On track', '#38D9A9'], at_risk: ['At risk', '#FFB86B'], blocked: ['Blocked', '#FF7AA8'], done: ['Done', '#1D9BF0'] };
export function renderProjectPage(p, meetings) {
  const sum = p.summary || {};
  const list = (items, fn) => (items?.length ? items.map(fn).join('') : '<p class="muted">Nothing yet.</p>');
  const [label, color] = STATUS[sum.status] || ['', '#71767B'];
  const date = (d) => (d ? new Date(d).toLocaleDateString('en-US', { dateStyle: 'medium' }) : '');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${esc(p.name)} · Vinxa project</title>
<meta property="og:title" content="${esc(p.name)}"/>
<meta property="og:description" content="${esc(sum.overview || p.description || '')}"/>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>${CSS} a{color:#9AA3FF;text-decoration:none} .status{display:inline-block;border-radius:999px;padding:5px 12px;font-weight:700;font-size:13px}</style></head><body><div class="wrap">
<p class="eyebrow">Project · ${meetings.length} meeting${meetings.length === 1 ? '' : 's'}${sum.generatedAt ? ` · summary ${date(sum.generatedAt)}` : ''}</p>
<h1 class="h1">${esc(p.name)}</h1>
${p.description ? `<p class="muted">${esc(p.description)}</p>` : ''}
${label ? `<div class="meta"><span class="status" style="background:${color}22;color:${color}">${label}</span>${sum.statusNote ? `<span class="chip">${esc(sum.statusNote)}</span>` : ''}</div>` : ''}
<div class="hero"><div class="k">OVERVIEW</div><p>${esc(sum.overview || 'No project summary yet – generate one in the Vinxa app.')}</p></div>

${sum.timeline?.length ? `<h2>Timeline</h2>${list(sum.timeline, (t, i) => `<div class="card"><div class="muted small">Meeting ${i + 1} · ${esc(t.date)}</div><div style="font-weight:700;margin:4px 0">${t.shareUrl ? `<a href="${esc(t.shareUrl)}">${esc(t.title)} →</a>` : esc(t.title)}</div><div>${esc(t.summary)}</div></div>`)}` : ''}

${sum.progress?.length ? `<h2>Progress</h2>${list(sum.progress, (x) => `<div class="card">✔︎ ${esc(x)}</div>`)}` : ''}

<h2>Open action items</h2>
${list(sum.openActionItems, (a) => `<div class="card row"><div style="flex:1"><div>⬜️ ${esc(a.task)}</div><div class="muted small" style="margin-top:4px">${esc(a.owner || 'Unassigned')}${a.due ? ` · due ${esc(a.due)}` : ''} · ${esc(a.meeting)}</div></div><span class="tag ${esc(a.priority)}">${esc(a.priority)}</span></div>`)}

<h2>Key decisions</h2>
${list(sum.keyDecisions, (d) => `<div class="card">✅ ${esc(d.text)} <span class="muted small">— ${esc(d.meeting)}</span></div>`)}

${sum.risks?.length ? `<h2>Risks</h2>${list(sum.risks, (r) => `<div class="card">⚠️ ${esc(r)}</div>`)}` : ''}
${sum.openQuestions?.length ? `<h2>Open questions</h2>${list(sum.openQuestions, (q) => `<div class="card">❓ ${esc(q)}</div>`)}` : ''}
${sum.nextSteps?.length ? `<h2>Next steps</h2>${list(sum.nextSteps, (x) => `<div class="card">→ ${esc(x)}</div>`)}` : ''}

<h2>Meetings</h2>
${list(meetings, (m, i) => `<div class="card"><div class="muted small">Meeting ${i + 1} · ${date(m.createdAt)}</div><div style="font-weight:700;margin:4px 0"><a href="${esc(m.shareUrl)}">${esc(m.title)} →</a></div><div class="muted">${esc(m.tldr)}</div></div>`)}
<div class="foot">Shared from <span class="brand">Vinxa</span> — the meeting fits in your pocket.</div>
</div></body></html>`;
}
