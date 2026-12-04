// Regression test: public share pages (/s/:id and /p/:id) are reachable by anyone with the link,
// so every piece of meeting text (titles, notes, transcript, speaker names) must be HTML-escaped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderSharePage, renderProjectPage } from '../src/sharePage.js';

const XSS = '<script>alert("x")</script>';
const ESCAPED = '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;';

test('regression: meeting share page escapes user content and renders key sections', () => {
  const html = renderSharePage({
    title: XSS,
    createdAt: '2026-12-01T10:00:00Z',
    durationMs: 125_000,
    speakers: [{ id: 'S1', name: `Raj ${XSS}` }, { id: 'S2', name: "O'Brien" }],
    transcript: [
      { speaker: 'S1', start: 0, text: `Hi ${XSS}` },
      { speaker: 'S2', start: 61, text: 'Tom & Jerry' },
    ],
    notes: {
      tldr: XSS,
      topics: [XSS],
      actionItems: [{ task: 'Send quote', owner: 'Raj', due: 'Fri', priority: 'high', done: false }],
      decisions: [{ text: 'Go with plan B', decidedBy: XSS }],
    },
  });

  assert.ok(!html.includes(XSS), 'raw <script> from user content leaked into the page');
  assert.ok(html.includes(`<title>${ESCAPED}`));
  assert.ok(html.includes(`og:description" content="${ESCAPED}"`));
  assert.ok(html.includes('O&#39;Brien'));
  assert.ok(html.includes('Tom &amp; Jerry'));

  // structure that the app links people to
  assert.ok(html.includes('2:05'), 'duration chip');
  assert.ok(html.includes('2 speakers'), 'speaker count chip');
  assert.ok(html.includes('1:01'), 'transcript timestamp');
  assert.ok(html.includes('Send quote') && html.includes('due Fri'), 'action item');
  assert.equal((html.match(/<script/g) || []).length, 0, 'page must not contain any script tag');
});

test('regression: empty meeting and project pages render without crashing', () => {
  const html = renderSharePage({ title: 'Standup', createdAt: '2026-12-01T10:00:00Z' });
  assert.ok(html.includes('Notes are still being generated.'));
  assert.ok(html.includes('No transcript.'));
  assert.ok(html.includes('0 speakers'));

  const proj = renderProjectPage(
    { name: XSS, description: XSS, summary: { status: 'at_risk', overview: 'ok', risks: [XSS] } },
    [{ title: XSS, tldr: XSS, shareUrl: 'javascript:"><img src=x>', createdAt: '2026-12-01T10:00:00Z' }],
  );
  assert.ok(!proj.includes(XSS));
  assert.ok(!proj.includes('"><img'), 'shareUrl attribute must be escaped');
  assert.ok(proj.includes('At risk'));
  assert.match(proj, /1 meeting[^s]/, 'singular meeting count');
});