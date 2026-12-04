// Private mode recorder: the audio never leaves the phone.
//   mic ──raw 16 kHz PCM (expo-audio AudioStream)──▶ memory buffer ──~5 s, cut at a pause──▶ whisper.rn on the phone
//        ──text lines only──▶ server (speaker labels by Claude from the conversation, then notes)
// Same return shape as useChunkedRecorder, so record.tsx can use either.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { requestRecordingPermissionsAsync, setAudioModeAsync, useAudioStream, type AudioStreamBuffer, type RecordingInput } from 'expo-audio';
import { api } from './api';
import { cacheSession, dropPending, getProfile, savePending, setRecordingActive, type PendingTextChunk } from './storage';
import { draftSession } from './draftNotes';
import { SAMPLE_RATE, getWhisper, level, peakDb, quietestCut, toWhisperRate, transcribePcm, whisperHints, type ModelId } from './onDevice';
import type { Segment } from './types';
import type { RecPhase, StopResult } from './useChunkedRecorder';

const LEVELS = 48;
// whisper always works on a 30 s window, so a 5 s piece costs about as much as a 28 s one. Instead of fixed-size
// pieces (which queue up and fall further behind on slower phones), we hand whisper everything heard since its
// last pass as soon as it is free: on a fast phone pieces stay ~5 s, on a slow one they grow and it keeps up.
const MIN_CHUNK = 4.5 * SAMPLE_RATE; // don't start whisper on less than this …
const MAX_CHUNK = 28 * SAMPLE_RATE; //  … and never give it more than fits its 30 s window
const CUT_SEARCH = 1.5 * SAMPLE_RATE; // look this far back from the end for a pause to cut at
const SILENCE_DB = -50; // a piece whose loudest 100 ms is below this has no speech: skip it (saves time, no "Thank you." ghosts)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type PcmChunk = { index: number; offsetMs: number; pcm: Int16Array };

export function usePrivateRecorder(opts: { template: string; context: string; title?: string; projectId?: string; model: ModelId }) {
  const { stream } = useAudioStream({ sampleRate: SAMPLE_RATE, channels: 1, encoding: 'int16', onBuffer: (b) => onBufferRef.current(b) });

  const [phase, _setPhase] = useState<RecPhase>('idle');
  const phaseRef = useRef<RecPhase>('idle');
  const setPhase = (p: RecPhase) => { phaseRef.current = p; _setPhase(p); };

  const [segments, setSegments] = useState<Segment[]>([]);
  const [levels, setLevels] = useState<number[]>(() => Array(LEVELS).fill(0.04));
  const [queued, setQueued] = useState(0);
  const [offline, setOffline] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [markers, setMarkers] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [lowVolume, setLowVolume] = useState(false);

  const localId = useRef(`local_${Date.now()}`);
  const createdAt = useRef(new Date().toISOString());
  const sessionId = useRef<string | null>(null);
  const sessionPromise = useRef<Promise<string> | null>(null);
  const hints = useRef<{ language: string; prompt?: string }>({ language: 'auto' });

  // audio buffer (16 kHz int16) not yet cut into a chunk
  const pending = useRef<Int16Array[]>([]);
  const pendingLen = useRef(0);
  const samplesCut = useRef(0); // samples already handed to whisper → offset of the next chunk
  const chunkIndex = useRef(0);
  const lastLevelAt = useRef(0);

  const pcmQueue = useRef<PcmChunk[]>([]); // waiting for on-device whisper
  const lastText = useRef('');
  const textQueue = useRef<PendingTextChunk[]>([]); // waiting for upload
  const asrPromise = useRef<Promise<void> | null>(null);
  const uploadPromise = useRef<Promise<void> | null>(null);
  const stopping = useRef(false);
  const accumulated = useRef(0);
  const activeSince = useRef(0);
  const segmentsRef = useRef<Segment[]>([]);
  segmentsRef.current = segments;
  const markersRef = useRef<number[]>([]);
  markersRef.current = markers;

  /** Save the text not yet on the server after every chunk (the audio itself is never stored). */
  const persist = useCallback(() => {
    savePending({
      localId: localId.current, sessionId: sessionId.current || undefined, title: opts.title || 'Meeting', template: opts.template,
      context: opts.context, projectId: opts.projectId, createdAt: createdAt.current, durationMs: (samplesCut.current / SAMPLE_RATE) * 1000,
      chunks: [], private: true, textChunks: [...textQueue.current], markers: markersRef.current,
    }).catch(() => {});
  }, [opts.title, opts.template, opts.context, opts.projectId]);
  useEffect(() => () => setRecordingActive(localId.current, false), []);

  // ---------- mic buffers → memory + waveform
  const onBufferRef = useRef<(b: AudioStreamBuffer) => void>(() => {});
  onBufferRef.current = (b: AudioStreamBuffer) => {
    if (phaseRef.current !== 'recording') return;
    let pcm: Int16Array = new Int16Array(b.data);
    if (b.channels > 1) {
      const mono = new Int16Array(Math.floor(pcm.length / b.channels));
      for (let i = 0; i < mono.length; i++) { let s = 0; for (let c = 0; c < b.channels; c++) s += pcm[i * b.channels + c]; mono[i] = s / b.channels; }
      pcm = mono;
    }
    pcm = toWhisperRate(pcm, b.sampleRate);
    pending.current.push(pcm);
    pendingLen.current += pcm.length;
    const now = Date.now();
    if (now - lastLevelAt.current > 90) {
      lastLevelAt.current = now;
      const v = level(pcm);
      setLevels((l) => [...l.slice(1), v]);
    }
  };

  useEffect(() => {
    if (phase !== 'recording' || elapsedMs < 5000) return setLowVolume(false);
    setLowVolume(Math.max(...levels.slice(-40)) < 0.22);
  }, [levels, phase, elapsedMs]);

  // ---------- session on the server (text-only)
  const ensureSession = useCallback(async () => {
    if (sessionId.current) return sessionId.current;
    if (!sessionPromise.current) {
      sessionPromise.current = getProfile()
        .then((p) => api.createSession({ title: opts.title, template: opts.template, context: opts.context, languages: p.languages, projectId: opts.projectId, private: true, me: { name: p.name, role: p.role } }))
        .then((s) => (sessionId.current = s.id))
        .catch((e) => { sessionPromise.current = null; throw e; });
    }
    return sessionPromise.current;
  }, [opts.title, opts.template, opts.context, opts.projectId]);

  // ---------- upload worker: text lines only
  const runUpload = useCallback(async () => {
    let failures = 0;
    while (textQueue.current.length) {
      const c = textQueue.current[0];
      try {
        const id = await ensureSession();
        const res = await api.uploadText(id, c);
        textQueue.current.shift();
        persist();
        failures = 0;
        setOffline(false);
        const relabel = res.relabel || {};
        if (Object.keys(relabel).length) setSegments((prev) => prev.map((s) => (relabel[s.id] && relabel[s.id] !== s.speaker ? { ...s, speaker: relabel[s.id] } : s)));
      } catch (e: any) {
        console.warn(`[vinxa] text chunk ${c.index} upload failed:`, e?.message || e);
        failures++;
        setOffline(true);
        if (stopping.current && failures >= 2) break;
        await sleep(Math.min(8000, 1500 * failures));
      } finally {
        setQueued(textQueue.current.length + pcmQueue.current.length);
      }
    }
  }, [ensureSession, persist]);
  const upload = useCallback(() => {
    if (!uploadPromise.current) uploadPromise.current = runUpload().finally(() => (uploadPromise.current = null));
    return uploadPromise.current;
  }, [runUpload]);

  // ---------- on-device whisper worker (one chunk at a time)
  const runAsr = useCallback(async () => {
    setTranscribing(true);
    while (pcmQueue.current.length) {
      const c = pcmQueue.current.shift()!;
      try {
        if (peakDb(c.pcm) < SILENCE_DB) continue;
        // the end of the previous line, so whisper keeps names and the sentence going across pieces
        const prev = lastText.current.slice(-120);
        const prompt = [hints.current.prompt, prev].filter(Boolean).join(' ') || undefined;
        const t0 = Date.now();
        const lines = await transcribePcm(opts.model, c.pcm, { ...hints.current, prompt });
        console.log(`[vinxa] on-device ${opts.model}: ${(c.pcm.length / SAMPLE_RATE).toFixed(1)}s audio in ${((Date.now() - t0) / 1000).toFixed(1)}s, ${lines.length} lines`);
        if (lines.length) lastText.current = lines[lines.length - 1].text;
        const off = c.offsetMs / 1000;
        const segs: Segment[] = lines.map((l, i) => ({ id: `live_${c.index}_${i}`, speaker: 'L1', start: l.start + off, end: l.end + off, text: l.text, chunk: c.index }));
        if (segs.length) {
          setSegments((prev) => [...prev.filter((s) => s.chunk !== c.index), ...segs].sort((a, b) => a.start - b.start));
          textQueue.current.push({ index: c.index, offsetMs: c.offsetMs, durationMs: (c.pcm.length / SAMPLE_RATE) * 1000, lines: segs.map(({ id, start, end, text }) => ({ id, start, end, text })) });
          persist();
          upload();
        }
      } catch (e: any) {
        setError(e?.message || 'On-device transcription failed');
      } finally {
        setQueued(textQueue.current.length + pcmQueue.current.length);
      }
    }
    setTranscribing(false);
  }, [opts.model, upload, persist]);
  const asr = useCallback(() => {
    if (!asrPromise.current) asrPromise.current = runAsr().finally(() => (asrPromise.current = null));
    return asrPromise.current;
  }, [runAsr]);

  /** Take `n` samples off the front of the buffer and queue them for whisper. */
  const cut = useCallback((all: Int16Array, n: number) => {
    const pcm = all.slice(0, n);
    const rest = all.slice(n);
    pending.current = rest.length ? [rest] : [];
    pendingLen.current = rest.length;
    if (pcm.length > SAMPLE_RATE * 0.4) {
      pcmQueue.current.push({ index: chunkIndex.current++, offsetMs: (samplesCut.current / SAMPLE_RATE) * 1000, pcm });
      setQueued(textQueue.current.length + pcmQueue.current.length);
      asr();
    }
    samplesCut.current += pcm.length;
  }, [asr]);

  const joined = () => {
    const all = new Int16Array(pendingLen.current);
    let o = 0;
    for (const p of pending.current) { all.set(p, o); o += p.length; }
    return all;
  };

  // clock + chunking
  useEffect(() => {
    if (phase !== 'recording') return;
    const t = setInterval(() => {
      setElapsedMs(accumulated.current + (Date.now() - activeSince.current));
      const len = pendingLen.current;
      const idle = !asrPromise.current && !pcmQueue.current.length;
      if (len >= MAX_CHUNK) {
        // whisper is still busy and the buffer is full: cut a full window at a pause
        const all = joined();
        cut(all, quietestCut(all, MAX_CHUNK - 4 * SAMPLE_RATE, MAX_CHUNK));
      } else if (idle && len >= MIN_CHUNK) {
        // whisper is free: give it everything so far, cut at a pause near the end so no word is split
        const all = joined();
        cut(all, quietestCut(all, Math.max(MIN_CHUNK - CUT_SEARCH, len - CUT_SEARCH), len));
      }
    }, 250);
    return () => clearInterval(t);
  }, [phase, cut]);

  // send whatever is left, in pieces that fit whisper's window
  const flush = useCallback(() => {
    while (pendingLen.current) {
      const all = joined();
      cut(all, all.length > MAX_CHUNK ? quietestCut(all, MAX_CHUNK - 4 * SAMPLE_RATE, MAX_CHUNK) : all.length);
    }
  }, [cut]);

  // ---------- controls
  const start = useCallback(async () => {
    if (phaseRef.current !== 'idle') return;
    setPhase('starting');
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) throw new Error('Microphone permission is needed to record meetings.');
      const p = await getProfile();
      hints.current = whisperHints(p.languages);
      await getWhisper(opts.model); // load the model before the clock starts
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, allowsBackgroundRecording: true, shouldPlayInBackground: true });
      setRecordingActive(localId.current, true);
      ensureSession().catch(() => setOffline(true));
      await stream.start();
      activeSince.current = Date.now();
      setPhase('recording');
    } catch (e: any) {
      setError(e?.message || 'Could not start recording');
      setPhase('error');
    }
  }, [ensureSession, opts.model, stream]);

  const pause = useCallback(async () => {
    if (phaseRef.current !== 'recording') return;
    accumulated.current += Date.now() - activeSince.current;
    setElapsedMs(accumulated.current);
    setPhase('paused');
    try { stream.stop(); } catch {}
    flush();
  }, [flush, stream]);

  const resume = useCallback(async () => {
    if (phaseRef.current !== 'paused') return;
    await stream.start();
    activeSince.current = Date.now();
    setPhase('recording');
  }, [stream]);

  const mark = useCallback(() => {
    const sec = (accumulated.current + (phaseRef.current === 'recording' ? Date.now() - activeSince.current : 0)) / 1000;
    setMarkers((m) => [...m, sec]);
    return sec;
  }, []);

  const stop = useCallback(async (): Promise<StopResult> => {
    const wasRecording = phaseRef.current === 'recording';
    if (wasRecording) accumulated.current += Date.now() - activeSince.current;
    setElapsedMs(accumulated.current);
    setPhase('stopping');
    stopping.current = true;
    try { stream.stop(); } catch {}
    flush();
    setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true, allowsBackgroundRecording: false }).catch(() => {});

    await asr(); // finish transcribing on the phone
    await upload();
    const total = Math.max(accumulated.current, (samplesCut.current / SAMPLE_RATE) * 1000);

    if (!textQueue.current.length && sessionId.current) {
      setPhase('processing');
      try {
        const s = await api.finalize(sessionId.current, total, markers);
        await cacheSession(s);
        await dropPending(localId.current);
        setRecordingActive(localId.current, false);
        setPhase('done');
        return { session: s };
      } catch (e: any) {
        setError(e?.message || 'Could not finish notes');
      }
    }
    await savePending({
      localId: localId.current,
      sessionId: sessionId.current || undefined,
      title: opts.title || 'Meeting',
      template: opts.template,
      context: opts.context,
      projectId: opts.projectId,
      createdAt: createdAt.current,
      durationMs: total,
      chunks: [],
      private: true,
      textChunks: textQueue.current,
      markers,
    });
    // offline: the whole transcript is already on the phone, so the draft covers the full meeting
    const profile = await getProfile().catch(() => null);
    await cacheSession(draftSession(localId.current, segmentsRef.current, {
      template: opts.template, title: opts.title, createdAt: createdAt.current, durationMs: total, myName: profile?.name, isPrivate: true,
    })).catch(() => {});
    setRecordingActive(localId.current, false);
    setPhase('done');
    return { pending: true, localId: localId.current };
  }, [asr, flush, markers, opts.context, opts.projectId, opts.template, opts.title, stream, upload]);

  const discard = useCallback(async () => {
    stopping.current = true;
    pcmQueue.current = [];
    textQueue.current = [];
    pending.current = [];
    pendingLen.current = 0;
    try { stream.stop(); } catch {}
    setAudioModeAsync({ allowsRecording: false }).catch(() => {});
    if (sessionId.current) api.deleteSession(sessionId.current).catch(() => {});
    dropPending(localId.current).catch(() => {});
    setRecordingActive(localId.current, false);
    setPhase('done');
  }, [stream]);

  return {
    phase, segments, levels, queued, offline, transcribing, elapsedMs, markers, error,
    start, pause, resume, stop, discard, mark,
    inputs: [] as RecordingInput[],
    currentInput: null as RecordingInput | null,
    nextInput: () => null as RecordingInput | null,
    lowVolume,
    isIOS: Platform.OS === 'ios',
  };
}
