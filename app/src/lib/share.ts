import { Linking, Share } from 'react-native';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import * as Clipboard from 'expo-clipboard';
import type { Session } from './types';
import { fmtDate, fmtDuration, fmtTs } from './format';

const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function speakerName(s: Session, id: string) {
  return s.speakers.find((x) => x.id === id)?.name || s.notes?.speakers.find((x) => x.id === id)?.name || id;
}

/** Plain-text notes for SMS / WhatsApp / Slack */
export function notesAsText(s: Session, opts: { includeLink?: boolean } = {}) {
  const n = s.notes;
  if (!n) return s.title;
  const lines = [
    `📝 ${n.title}`,
    `${fmtDate(s.createdAt)} · ${fmtDuration(s.durationMs)}`,
    '',
    n.tldr,
  ];
  if (n.highlights.length) lines.push('', '⭐ Top moments', ...n.highlights.map((h) => `• ${h.text}`));
  if (n.decisions.length) lines.push('', '✅ Decisions', ...n.decisions.map((d) => `• ${d.text}`));
  if (n.actionItems.length)
    lines.push('', '📌 Action items', ...n.actionItems.map((a) => `${a.done ? '☑' : '☐'} ${a.task} — ${a.owner}${a.due ? ` (${a.due})` : ''}`));
  if (n.openQuestions.length) lines.push('', '⚠️ Open questions', ...n.openQuestions.map((q) => `• ${q}`));
  if (opts.includeLink !== false && s.shareUrl) lines.push('', `Full notes & transcript: ${s.shareUrl}`);
  return lines.join('\n');
}

export async function shareMessage(s: Session) {
  await Share.share({ message: notesAsText(s), title: s.notes?.title || s.title });
}

export async function shareLink(s: Session) {
  await Share.share({ message: `${s.notes?.title || s.title} – meeting notes\n${s.shareUrl}`, url: s.shareUrl });
}

export async function copyLink(s: Session) {
  await Clipboard.setStringAsync(s.shareUrl);
}

export async function copyText(text: string) {
  await Clipboard.setStringAsync(text);
}

export async function emailFollowUp(s: Session) {
  const e = s.notes?.followUpEmail;
  if (!e) return;
  const url = `mailto:?subject=${encodeURIComponent(e.subject)}&body=${encodeURIComponent(`${e.body}\n\n${s.shareUrl}`)}`;
  if (await Linking.canOpenURL(url)) await Linking.openURL(url);
  else await Share.share({ message: `${e.subject}\n\n${e.body}` });
}

export async function sharePdf(s: Session) {
  const { uri } = await Print.printToFileAsync({ html: pdfHtml(s) });
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf', dialogTitle: s.notes?.title || s.title });
  } else {
    await Share.share({ url: uri, message: s.notes?.title || s.title });
  }
}

function pdfHtml(s: Session) {
  const n = s.notes!;
  const section = (title: string, body: string) => (body ? `<h2>${title}</h2>${body}` : '');
  const ul = (items: string[]) => (items.length ? `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>` : '');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"/><style>
  @page { margin: 36px 40px; }
  body { font-family: -apple-system, Helvetica, Arial, sans-serif; color: #12131A; font-size: 12.5px; line-height: 1.5; }
  .brand { color: #5560F0; font-weight: 800; letter-spacing: .04em; font-size: 11px; text-transform: uppercase; }
  h1 { font-size: 26px; margin: 6px 0 4px; letter-spacing: -.02em; }
  .meta { color: #6B6F85; font-size: 12px; margin-bottom: 18px; }
  .tldr { background: #EEF0FF; border-left: 4px solid #5560F0; padding: 12px 14px; border-radius: 8px; font-size: 14px; }
  h2 { font-size: 15px; margin: 22px 0 8px; border-bottom: 1px solid #E6E7EE; padding-bottom: 4px; }
  ul { margin: 0; padding-left: 18px; } li { margin: 3px 0; }
  table { width: 100%; border-collapse: collapse; } td, th { text-align: left; padding: 6px 8px; border-bottom: 1px solid #EEE; vertical-align: top; }
  th { font-size: 11px; color: #6B6F85; text-transform: uppercase; letter-spacing: .05em; }
  .p { font-weight: 700; font-size: 10px; text-transform: uppercase; } .high { color: #D6336C; } .medium { color: #E8590C; } .low { color: #2B8A3E; }
  .q { font-weight: 600; } .a { color: #444; margin: 2px 0 10px; }
  .t { display: flex; gap: 10px; margin: 4px 0; } .ts { color: #999; width: 40px; flex: none; font-variant-numeric: tabular-nums; } .who { font-weight: 700; }
  </style></head><body>
  <div class="brand">Vinxa · Meeting notes</div>
  <h1>${esc(n.title)}</h1>
  <div class="meta">${esc(fmtDate(s.createdAt))} · ${fmtDuration(s.durationMs)} · ${s.speakers.length} speakers · ${esc(n.sentiment.label)} (${Math.round(n.sentiment.score)}/100)</div>
  <div class="tldr">${esc(n.tldr)}</div>
  ${section('Top moments', ul(n.highlights.map((h) => `${esc(h.text)}${h.time != null ? ` <span style="color:#999">(${fmtTs(h.time)})</span>` : ''}`)))}
  ${section('Decisions', ul(n.decisions.map((d) => `${esc(d.text)}${d.decidedBy ? ` — <i>${esc(d.decidedBy)}</i>` : ''}`)))}
  ${section('Action items', n.actionItems.length ? `<table><tr><th>Task</th><th>Owner</th><th>Due</th><th>Priority</th></tr>${n.actionItems.map((a) => `<tr><td>${a.done ? '☑' : '☐'} ${esc(a.task)}</td><td>${esc(a.owner)}</td><td>${esc(a.due || '—')}</td><td class="p ${a.priority}">${a.priority}</td></tr>`).join('')}</table>` : '')}
  ${section('Questions & answers', n.qa.map((q) => `<div class="q">Q: ${esc(q.question)}</div><div class="a">A: ${esc(q.answer)}</div>`).join(''))}
  ${section('Open questions & risks', ul(n.openQuestions.map(esc)))}
  ${section('Key points', ul(n.keyPoints.map(esc)))}
  ${section('Transcript', s.transcript.map((t) => `<div class="t"><span class="ts">${fmtTs(t.start)}</span><div><span class="who">${esc(speakerName(s, t.speaker))}:</span> ${esc(t.text)}</div></div>`).join(''))}
  <p style="margin-top:28px;color:#999;font-size:11px">Shared link: ${esc(s.shareUrl)}</p>
  </body></html>`;
}
