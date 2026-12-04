// Private mode recorder using the phone's own on-device speech engine (Google on Android).
//   mic ──(Android's recognizer, offline only)──▶ live words on screen ──finished sentences (text only)──▶ server
// The audio is never stored or uploaded. Same return shape as useChunkedRecorder, so record.tsx can use either.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import type { RecordingInput } from 'expo-audio';
import { api } from './api';
import { cacheSession, dropPending, getProfile, savePending, setRecordingActive, type PendingTextChunk } from './storage';
import { draftSession } from './draftNotes';
import { GOOGLE_PKG, LOCALE_LABEL, speechLocale } from './googleSpeech';
import type { Segment } from './types';
import type { RecPhase, StopResult } from './useChunkedRecorder';

const LEVELS = 48;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// errors that restarting won't fix
const FATAL = new Set(['language-not-supported', 'not-allowed', 'service-not-allowed', 'audio-capture']);

export function useGoogleRecorder(opts: { template: string; context: string; title?: string; projectId?: string }) {
  const [phase, _setPhase] = useState<RecPhase>('idle');
  const phaseRef = useRef<RecPhase>('idle');
  const setPhase = (p: RecPhase) => { phaseRef.current = p; _setPhase(p); };

  const [segments, setSegments] = useState<Segment[]>([]);
  const [levels, setLevels] = useState<number[]>(() => Array(LEVELS).fill(0.04));
  const [queued, setQueued] = useState(0);
  const [offline, setOffline] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [markers, setMarkers] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [lowVolume, setLowVolume] = useState(false);

  const localId = useRef(`local_${Date.now()}`);
  const createdAt = useRef(new Date().toISOString());
  const sessionId = useRef<string | null>(null);
  const sessionPromise = useRef<Promise<string> | null>(null);
  const locale = useRef('en-IN');

  const index = useRef(0); // number of the sentence being heard now
  const utterStart = useRef<number | null>(null); // seconds into the meeting when it started
  const partialText = useRef('');
  const textQueue = useRef<PendingTextChunk[]>([]);
  const uploadPromise = useRef<Promise<void> | null>(null);
  const stopping = useRef(false);
  const listening = useRef(false); // recognizer session running
  const ended = useRef<(() => void) | null>(null);
  const restarts = useRef<number[]>([]);
  const accumulated = useRef(0);
  const activeSince = useRef(0);
  const segmentsRef = useRef<Segment[]>([]);
  segmentsRef.current = segments;
  const markersRef = useRef<number[]>([]);
  markersRef.current = markers;

  const elapsedSec = () => (accumulated.current + (phaseRef.current === 'recording' ? Date.now() - activeSince.current : 0)) / 1000;

  const persist = useCallback(() => {
    savePending({
      localId: localId.current, sessionId: sessionId.current || undefined, title: opts.title || 'Meeting', template: opts.template,
      context: opts.context, projectId: opts.projectId, createdAt: createdAt.current, durationMs: elapsedSec() * 1000,
      chunks: [], private: true, textChunks: [...textQueue.current], markers: markersRef.current,
    }).catch(() => {});
  }, [opts.title, opts.template, opts.context, opts.projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => setRecordingActive(localId.current, false), []);

  // ---------- session on the server (text only)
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
        setQueued(textQueue.current.length);
      }
    }
  }, [ensureSession, persist]);
  const upload = useCallback(() => {
    if (!uploadPromise.current) uploadPromise.current = runUpload().finally(() => (uploadPromise.current = null));
    return uploadPromise.current;
  }, [runUpload]);

  /** A finished sentence: keep it on screen and queue its text for the server. */
  const commit = useCallback((raw: string) => {
    const text = raw.trim();
    const i = index.current;
    const id = `live_${i}_0`;
    if (!text) {
      setSegments((prev) => prev.filter((s) => s.id !== id));
    } else {
      const end = elapsedSec();
      const start = Math.min(end, utterStart.current ?? Math.max(0, end - 2));
      setSegments((prev) => [...prev.filter((s) => s.id !== id), { id, speaker: 'L1', start, end, text, chunk: i }]);
      textQueue.current.push({ index: i, offsetMs: start * 1000, durationMs: (end - start) * 1000, lines: [{ id, start, end, text }] });
      setQueued(textQueue.current.length);
      persist();
      upload();
      index.current++;
    }
    utterStart.current = null;
    partialText.current = '';
  }, [persist, upload]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- recognizer
  const listen = useCallback(() => {
    listening.current = true;
    ExpoSpeechRecognitionModule.start({
      lang: locale.current,
      interimResults: true,
      continuous: true,
      requiresOnDeviceRecognition: true, // never fall back to the cloud
      addsPunctuation: true,
      maxAlternatives: 1,
      ...(Platform.OS === 'android' ? { androidRecognitionServicePackage: GOOGLE_PKG } : {}),
      volumeChangeEventOptions: { enabled: true, intervalMillis: 100 },
      iosTaskHint: 'dictation',
    });
  }, []);

  useSpeechRecognitionEvent('result', (e) => {
    const text = e.results?.[0]?.transcript || '';
    if (e.isFinal) return commit(text);
    if (!text.trim()) return;
    if (utterStart.current === null) utterStart.current = Math.max(0, elapsedSec() - 1);
    partialText.current = text;
    const i = index.current;
    const id = `live_${i}_0`;
    const start = utterStart.current;
    setSegments((prev) => [...prev.filter((s) => s.id !== id), { id, speaker: 'L1', start, end: elapsedSec(), text, chunk: i }]);
  });

  useSpeechRecognitionEvent('volumechange', (e) => {
    const v = Math.min(1, Math.max(0.04, (e.value + 2) / 12));
    setLevels((l) => [...l.slice(1), v]);
  });

  useSpeechRecognitionEvent('error', (e) => {
    console.log(`[vinxa] on-device speech error: ${e.error} – ${e.message}`);
    if (!FATAL.has(e.error)) return; // e.g. "no-speech": the "end" handler simply starts listening again
    stopping.current = true;
    const lang = LOCALE_LABEL[locale.current] || locale.current;
    setError(e.error === 'language-not-supported' || e.error === 'service-not-allowed'
      ? `The offline ${lang} speech pack isn't on this phone yet. Download it in Me → Private mode.`
      : e.error === 'not-allowed' ? 'Microphone permission is needed to record meetings.' : e.message || 'On-device speech stopped');
  });

  useSpeechRecognitionEvent('end', () => {
    listening.current = false;
    if (partialText.current) commit(partialText.current); // a sentence the recognizer never finalised
    const done = ended.current;
    ended.current = null;
    done?.();
    if (phaseRef.current !== 'recording' || stopping.current) {
      if (phaseRef.current === 'recording' && stopping.current) setPhase('error');
      return;
    }
    // the recognizer stops after long silences or hiccups – start again straight away (but don't spin)
    const now = Date.now();
    restarts.current = [...restarts.current.filter((t) => now - t < 10000), now];
    if (restarts.current.length > 6) {
      setError('On-device speech keeps stopping. Try again, or turn Private mode off.');
      setPhase('error');
      return;
    }
    setTimeout(() => { if (phaseRef.current === 'recording' && !listening.current) listen(); }, 150);
  });

  // speaker labels come from the server (Claude reads the conversation): fetch them every few seconds
  useEffect(() => {
    if (phase !== 'recording') return;
    const t = setInterval(() => {
      if (!sessionId.current) return;
      api.liveLabels(sessionId.current).then(({ relabel }) => {
        setSegments((prev) => (prev.some((x) => relabel[x.id] && relabel[x.id] !== x.speaker)
          ? prev.map((x) => (relabel[x.id] && relabel[x.id] !== x.speaker ? { ...x, speaker: relabel[x.id] } : x))
          : prev));
      }).catch(() => {});
    }, 5000);
    return () => clearInterval(t);
  }, [phase]);

  /** Stop the recognizer and wait until it has delivered its last words. */
  const halt = useCallback(async () => {
    if (!listening.current) return;
    await new Promise<void>((resolve) => {
      ended.current = resolve;
      try { ExpoSpeechRecognitionModule.stop(); } catch { resolve(); }
      setTimeout(resolve, 3000);
    });
  }, []);

  useEffect(() => {
    if (phase !== 'recording' || elapsedMs < 5000) return setLowVolume(false);
    setLowVolume(Math.max(...levels.slice(-40)) < 0.22);
  }, [levels, phase, elapsedMs]);

  useEffect(() => {
    if (phase !== 'recording') return;
    const t = setInterval(() => setElapsedMs(accumulated.current + (Date.now() - activeSince.current)), 250);
    return () => clearInterval(t);
  }, [phase]);

  // ---------- controls
  const start = useCallback(async () => {
    if (phaseRef.current !== 'idle') return;
    setPhase('starting');
    try {
      const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (!perm.granted) throw new Error('Microphone permission is needed to record meetings.');
      const p = await getProfile();
      locale.current = speechLocale(p.languages);
      setRecordingActive(localId.current, true);
      ensureSession().catch(() => setOffline(true));
      activeSince.current = Date.now();
      setPhase('recording');
      listen();
    } catch (e: any) {
      setError(e?.message || 'Could not start recording');
      setPhase('error');
    }
  }, [ensureSession, listen]);

  const pause = useCallback(async () => {
    if (phaseRef.current !== 'recording') return;
    accumulated.current += Date.now() - activeSince.current;
    setElapsedMs(accumulated.current);
    setPhase('paused');
    await halt();
  }, [halt]);

  const resume = useCallback(async () => {
    if (phaseRef.current !== 'paused') return;
    activeSince.current = Date.now();
    restarts.current = [];
    setPhase('recording');
    listen();
  }, [listen]);

  const mark = useCallback(() => {
    const sec = elapsedSec();
    setMarkers((m) => [...m, sec]);
    return sec;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const stop = useCallback(async (): Promise<StopResult> => {
    if (phaseRef.current === 'recording') accumulated.current += Date.now() - activeSince.current;
    setElapsedMs(accumulated.current);
    stopping.current = true;
    setPhase('stopping');
    await halt();
    if (partialText.current) commit(partialText.current);
    await upload();
    const total = accumulated.current;

    if (!textQueue.current.length && sessionId.current) {
      setPhase('processing');
      try {
        const s = await api.finalize(sessionId.current, total, markersRef.current);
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
      localId: localId.current, sessionId: sessionId.current || undefined, title: opts.title || 'Meeting', template: opts.template,
      context: opts.context, projectId: opts.projectId, createdAt: createdAt.current, durationMs: total,
      chunks: [], private: true, textChunks: textQueue.current, markers: markersRef.current,
    });
    const profile = await getProfile().catch(() => null);
    await cacheSession(draftSession(localId.current, segmentsRef.current, {
      template: opts.template, title: opts.title, createdAt: createdAt.current, durationMs: total, myName: profile?.name, isPrivate: true,
    })).catch(() => {});
    setRecordingActive(localId.current, false);
    setPhase('done');
    return { pending: true, localId: localId.current };
  }, [commit, halt, opts.context, opts.projectId, opts.template, opts.title, upload]);

  const discard = useCallback(async () => {
    stopping.current = true;
    textQueue.current = [];
    partialText.current = '';
    try { ExpoSpeechRecognitionModule.abort(); } catch {}
    if (sessionId.current) api.deleteSession(sessionId.current).catch(() => {});
    dropPending(localId.current).catch(() => {});
    setRecordingActive(localId.current, false);
    setPhase('done');
  }, []);

  useEffect(() => () => { try { ExpoSpeechRecognitionModule.abort(); } catch {} }, []);

  return {
    phase, segments, levels, queued, offline, transcribing: false, elapsedMs, markers, error,
    start, pause, resume, stop, discard, mark,
    inputs: [] as RecordingInput[],
    currentInput: null as RecordingInput | null,
    nextInput: () => null as RecordingInput | null,
    lowVolume,
    isIOS: Platform.OS === 'ios',
  };
}
