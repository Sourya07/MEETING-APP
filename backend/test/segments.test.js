// Regression test: transcript pipeline used by /finalize
//   ElevenLabs Scribe words -> wordsToSegments -> mergeAdjacent -> normalizeSpeakers -> transcriptToText
// Pins down speaker splits, pause splits, audio events, chunk offsets and speaker numbering.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wordsToSegments, mergeAdjacent, normalizeSpeakers, transcriptToText, fmtTime } from '../src/segments.js';

const w = (text, start, end, speaker_id = 'speaker_0', type = 'word') => ({ text, start, end, speaker_id, type });
const sp = () => ({ type: 'spacing', text: ' ' });

test('regression: Scribe words become speaker-labelled transcript lines', () => {
  const words = [
    w('Hello', 0.0, 0.4, 'speaker_3'), sp(), w('team.', 0.5, 0.9, 'speaker_3'),
    w('Hi', 1.0, 1.2, 'speaker_7'), sp(), w('there.', 1.3, 1.6, 'speaker_7'),
    { type: 'audio_event', text: '(laughter)', start: 1.7, end: 2.0, speaker_id: 'speaker_3' },
    w('Ship', 5.0, 5.3, 'speaker_7'), sp(), w('Friday.', 5.4, 5.8, 'speaker_7'), // 3 s pause -> new line
  ];

  // offsetSec shifts every timestamp (chunks are placed on the meeting timeline)
  const raw = wordsToSegments(words, 10);
  assert.deepEqual(
    raw.map(({ speaker, start, end, text }) => ({ speaker, start, end, text })),
    [
      { speaker: 'speaker_3', start: 10, end: 10.9, text: 'Hello team.' },
      // an audio event never forces a speaker change; parentheses are not doubled
      { speaker: 'speaker_7', start: 11, end: 12, text: 'Hi there. (laughter)' },
      { speaker: 'speaker_7', start: 15, end: 15.8, text: 'Ship Friday.' },
    ],
  );

  // same speaker within 2 s gets merged, but the 3 s gap above must stay split
  const merged = mergeAdjacent(raw);
  assert.equal(merged.length, 3);
  assert.notStrictEqual(merged[0], raw[0], 'mergeAdjacent must not mutate its input');

  // speakers renumbered S1, S2... in order of first appearance, ids are stable
  const { segments, speakers } = normalizeSpeakers(merged);
  assert.deepEqual(speakers, [{ id: 'S1', name: 'Speaker 1' }, { id: 'S2', name: 'Speaker 2' }]);
  assert.deepEqual(segments.map((s) => [s.id, s.speaker]), [['seg_0', 'S1'], ['seg_1', 'S2'], ['seg_2', 'S2']]);

  assert.equal(
    transcriptToText(segments, speakers),
    '[0:10] Speaker 1: Hello team.\n[0:11] Speaker 2: Hi there. (laughter)\n[0:15] Speaker 2: Ship Friday.',
  );
});

test('regression: merge limits and time formatting edge cases', () => {
  const segs = [
    { speaker: 'A', start: 0, end: 1, text: 'one' },
    { speaker: 'A', start: 1.5, end: 2, text: 'two' },       // merged (0.5 s gap)
    { speaker: 'A', start: 10, end: 11, text: 'three' },     // too far apart
    { speaker: 'A', start: 11.2, end: 12, text: 'x'.repeat(400) }, // too long to merge
  ];
  const out = mergeAdjacent(segs);
  assert.deepEqual(out.map((s) => s.text.slice(0, 5)), ['one t', 'three', 'xxxxx']);
  assert.equal(out[0].end, 2);

  assert.deepEqual(wordsToSegments([]), []);
  assert.deepEqual(wordsToSegments([sp(), sp()]), [], 'spacing alone must not create empty lines');

  assert.equal(fmtTime(0), '0:00');
  assert.equal(fmtTime(-5), '0:00');
  assert.equal(fmtTime(59.9), '0:59');
  assert.equal(fmtTime(3725), '1:02:05');
});