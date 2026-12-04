// Records from the phone mic in ~5 s chunks. Each finished chunk is uploaded right away
// and transcribed by ElevenLabs Scribe on the server, so the transcript appears live.
// If the network drops, chunks queue up and are synced later (see storage.syncPending).
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import {
  AudioQuality,
  RecordingPresets,
  type RecordingInput,
  type RecordingOptions,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import { api } from './api';
import { cacheSession, dropPending, getProfile, savePending, setRecordingActive, type PendingChunk } from './storage';
import { draftSession } from './draftNotes';
import type { Segment, Session } from './types';

export const CHUNK_MS = 5000;

/**
 * Mic tuned for speech in a meeting room:
 * - mono 48 kHz AAC @128 kbps (stereo adds nothing for one phone mic; the bits go to clarity instead)
 * - iOS: max encoder quality
 * - Android: VOICE_RECOGNITION source (tuned for speech, no aggressive gain pumping) or
 *   VOICE_COMMUNICATION when "noise suppression" is on (hardware echo-cancel + noise suppression)
 * The server then de-noises and levels each chunk (ffmpeg) before ElevenLabs Scribe.
 */
export function meetingMic(noiseSuppression: boolean): RecordingOptions {
  const hq = RecordingPresets.HIGH_QUALITY;
  return {
    ...hq,
    isMeteringEnabled: true,
    directory: 'document',
    sampleRate: 48000,
    numberOfChannels: 1,
    bitRate: 128000,
    android: { ...hq.android, sampleRate: 48000, audioSource: noiseSuppression ? 'voice_communication' : 'voice_recognition' },
    ios: { ...hq.ios, sampleRate: 48000, audioQuality: AudioQuality.MAX },
    web: { mimeType: 'audio/webm', bitsPerSecond: 128000 },
  };
}

const EXTERNAL_MIC = /bluetooth|airpods|headset|headphone|wired|usb|external|lavalier|lapel|rode|shure|dji/i;
const LEVELS = 48;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type RecPhase = 'idle' | 'starting' | 'recording' | 'paused' | 'stopping' | 'processing' | 'done' | 'error';
export type StopResult = { session: Session } | { pending: true; localId: string };

export function useChunkedRecorder(opts: { template: string; context: string; title?: string; noiseSuppression?: boolean; projectId?: string }) {
  const recorder = useAudioRecorder(meetingMic(!!opts.noiseSuppression));
  const rstate = useAudioRecorderState(recorder, 100);

  const [phase, _setPhase] = useState<RecPhase>('idle');
  const phaseRef = useRef<RecPhase>('idle');
  const setPhase = (p: RecPhase) => {
    phaseRef.current = p;
    _setPhase(p);
  };

  const [segments, setSegments] = useState<Segment[]>([]);
  const [levels, setLevels] = useState<number[]>(() => Array(LEVELS).fill(0.04));
  const [queued, setQueued] = useState(0);
  const [offline, setOffline] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [markers, setMarkers] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [inputs, setInputs] = useState<RecordingInput[]>([]);
  const [inputUid, setInputUid] = useState<string | null>(null);
  const [lowVolume, setLowVolume] = useState(false);

  const localId = useRef(`local_${Date.now()}`);
  const createdAt = useRef(new Date().toISOString());
  const sessionId = useRef<string | null>(null);
  const sessionPromise = useRef<Promise<string> | null>(null);
  const queue = useRef<PendingChunk[]>([]);
  const chunkIndex = useRef(0);
  const offsetMs = useRef(0);
  const accumulated = useRef(0);
  const activeSince = useRef(0);
  const rotating = useRef(false);
  const stopping = useRef(false);
  const pumpPromise = useRef<Promise<void> | null>(null);
  const segmentsRef = useRef<Segment[]>([]);
  segmentsRef.current = segments;
  const markersRef = useRef<number[]>([]);
  markersRef.current = markers;

  /** Save what hasn't reached the server yet after every chunk, so a crash or a closed app loses nothing. */
  const persist = useCallback(() => {
    savePending({
      localId: localId.current, sessionId: sessionId.current || undefined, title: opts.title || 'Meeting', template: opts.template,
      context: opts.context, projectId: opts.projectId, createdAt: createdAt.current, durationMs: offsetMs.current,
      chunks: [...queue.current], markers: markersRef.current,
    }).catch(() => {});
  }, [opts.title, opts.template, opts.context, opts.projectId]);
  useEffect(() => () => setRecordingActive(localId.current, false), []);

  // ---------- live audio level → waveform
  useEffect(() => {
    if (phase !== 'recording' || rstate.metering == null) return;
    const db = rstate.metering; // -160 … 0
    const v = Math.min(1, Math.max(0.04, (db + 55) / 50));
    setLevels((l) => [...l.slice(1), v]);
  }, [rstate.metering, rstate.durationMillis, phase]);

  // "too quiet" hint: the loudest moments of the last ~4 s are still faint
  useEffect(() => {
    if (phase !== 'recording' || elapsedMs < 5000) return setLowVolume(false);
    const recent = levels.slice(-40);
    const peak = Math.max(...recent);
    setLowVolume(peak < 0.22);
  }, [levels, phase, elapsedMs]);

  // ---------- session on the server (created lazily, retried if offline)
  const ensureSession = useCallback(async () => {
    if (sessionId.current) return sessionId.current;
    if (!sessionPromise.current) {
      sessionPromise.current = getProfile()
        .then((p) => api.createSession({ title: opts.title, template: opts.template, context: opts.context, languages: p.languages, projectId: opts.projectId, me: { name: p.name, role: p.role } }))
        .then((s) => (sessionId.current = s.id))
        .catch((e) => {
          sessionPromise.current = null;
          throw e;
        });
    }
    return sessionPromise.current;
  }, [opts.title, opts.template, opts.context]);

  // ---------- upload worker (sequential, retries forever while recording)
  const runPump = useCallback(async () => {
    let failures = 0;
    while (queue.current.length) {
      const c = queue.current[0];
      setTranscribing(true);
      try {
        const id = await ensureSession();
        const res = await api.uploadChunk(id, c);
        queue.current.shift();
        persist();
        failures = 0;
        setOffline(false);
        if (res.segments?.length || res.relabel) {
          // server re-clusters voices after every chunk: apply corrected speaker labels to earlier lines too
          const relabel = res.relabel || {};
          setSegments((prev) =>
            [...prev.filter((s) => s.chunk !== c.index), ...(res.segments || [])]
              .map((s) => (relabel[s.id] && relabel[s.id] !== s.speaker ? { ...s, speaker: relabel[s.id] } : s))
              .sort((a, b) => a.start - b.start),
          );
        }
      } catch (e: any) {
        console.warn(`[vinxa] chunk ${c.index} upload failed:`, e?.message || e);
        failures++;
        setOffline(true);
        if (stopping.current && failures >= 2) break;
        await sleep(Math.min(8000, 1500 * failures));
      } finally {
        setQueued(queue.current.length);
      }
    }
    setTranscribing(false);
  }, [ensureSession, persist]);

  const pump = useCallback(() => {
    if (!pumpPromise.current) pumpPromise.current = runPump().finally(() => (pumpPromise.current = null));
    return pumpPromise.current;
  }, [runPump]);

  // ---------- chunk management
  const openChunk = useCallback(async () => {
    await recorder.prepareToRecordAsync();
    recorder.record();
  }, [recorder]);

  const closeChunk = useCallback(async () => {
    const dur = recorder.getStatus().durationMillis || 0;
    await recorder.stop();
    const uri = recorder.uri;
    if (uri && dur > 400) {
      queue.current.push({ uri, index: chunkIndex.current++, offsetMs: offsetMs.current, durationMs: dur });
      setQueued(queue.current.length);
    }
    offsetMs.current += dur;
    persist();
  }, [recorder, persist]);

  const rotate = useCallback(async () => {
    if (rotating.current || phaseRef.current !== 'recording') return;
    rotating.current = true;
    try {
      await closeChunk();
      if (phaseRef.current === 'recording') await openChunk();
      pump();
    } catch (e: any) {
      setError(e?.message || 'Recorder error');
    } finally {
      rotating.current = false;
    }
  }, [closeChunk, openChunk, pump]);

  // clock + chunk rotation
  useEffect(() => {
    if (phase !== 'recording') return;
    const t = setInterval(() => {
      setElapsedMs(accumulated.current + (Date.now() - activeSince.current));
      try {
        if (recorder.getStatus().durationMillis >= CHUNK_MS) rotate();
      } catch {}
    }, 250);
    return () => clearInterval(t);
  }, [phase, recorder, rotate]);

  // ---------- public controls
  const start = useCallback(async () => {
    if (phaseRef.current !== 'idle') return;
    setPhase('starting');
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) throw new Error('Microphone permission is needed to record meetings.');
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
        allowsBackgroundRecording: true,
        shouldPlayInBackground: true,
      });
      setRecordingActive(localId.current, true);
      ensureSession().catch(() => setOffline(true));
      await openChunk();
      // prefer an external / Bluetooth / lapel mic if one is connected
      try {
        const list = recorder.getAvailableInputs();
        setInputs(list);
        const ext = list.find((i) => EXTERNAL_MIC.test(`${i.name} ${i.type}`));
        if (ext) { recorder.setInput(ext.uid); setInputUid(ext.uid); }
        else {
          const cur = await recorder.getCurrentInput().catch(() => null);
          setInputUid(cur?.uid || list[0]?.uid || null);
        }
      } catch {}
      activeSince.current = Date.now();
      setPhase('recording');
    } catch (e: any) {
      setError(e?.message || 'Could not start recording');
      setPhase('error');
    }
  }, [ensureSession, openChunk]);

  const pause = useCallback(async () => {
    if (phaseRef.current !== 'recording') return;
    while (rotating.current) await sleep(50);
    accumulated.current += Date.now() - activeSince.current;
    setElapsedMs(accumulated.current);
    setPhase('paused');
    await closeChunk();
    pump();
  }, [closeChunk, pump]);

  const resume = useCallback(async () => {
    if (phaseRef.current !== 'paused') return;
    await openChunk();
    activeSince.current = Date.now();
    setPhase('recording');
  }, [openChunk]);

  /** Cycle to the next available microphone (built-in → AirPods → lapel …). */
  const nextInput = useCallback(() => {
    if (inputs.length < 2) return null;
    const i = inputs.findIndex((x) => x.uid === inputUid);
    const next = inputs[(i + 1) % inputs.length];
    try { recorder.setInput(next.uid); setInputUid(next.uid); } catch {}
    return next;
  }, [inputs, inputUid, recorder]);

  const mark = useCallback(() => {
    const sec = (accumulated.current + (phaseRef.current === 'recording' ? Date.now() - activeSince.current : 0)) / 1000;
    setMarkers((m) => [...m, sec]);
    return sec;
  }, []);

  /** Stop, flush remaining chunks, then build the final transcript + notes. */
  const stop = useCallback(async (): Promise<StopResult> => {
    const wasRecording = phaseRef.current === 'recording';
    while (rotating.current) await sleep(50);
    if (wasRecording) accumulated.current += Date.now() - activeSince.current;
    setElapsedMs(accumulated.current);
    setPhase('stopping');
    stopping.current = true;
    if (wasRecording) await closeChunk().catch(() => {});
    // route playback back to the loudspeaker for the spoken recap
    setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true, allowsBackgroundRecording: false }).catch(() => {});

    await pump();
    const total = Math.max(accumulated.current, offsetMs.current);

    if (!queue.current.length && sessionId.current) {
      setPhase('processing');
      try {
        const s = await api.finalize(sessionId.current, total, markers);
        await cacheSession(s);
        await dropPending(localId.current);
        setRecordingActive(localId.current, false);
        setPhase('done');
        return { session: s };
      } catch (e: any) {
        // fall through to the offline queue – finalize will be retried later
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
      chunks: queue.current,
      markers,
    });
    // offline: draft notes on the phone from whatever was transcribed before the network dropped
    const profile = await getProfile().catch(() => null);
    await cacheSession(draftSession(localId.current, segmentsRef.current, {
      template: opts.template, title: opts.title, createdAt: createdAt.current, durationMs: total,
      untranscribedMs: queue.current.reduce((a, c) => a + c.durationMs, 0), myName: profile?.name,
    })).catch(() => {});
    setRecordingActive(localId.current, false);
    setPhase('done');
    return { pending: true, localId: localId.current };
  }, [closeChunk, pump, markers, opts.title, opts.template, opts.context, opts.projectId]);

  const discard = useCallback(async () => {
    stopping.current = true;
    queue.current = [];
    try {
      if (phaseRef.current === 'recording') await recorder.stop();
    } catch {}
    setAudioModeAsync({ allowsRecording: false }).catch(() => {});
    if (sessionId.current) api.deleteSession(sessionId.current).catch(() => {});
    dropPending(localId.current).catch(() => {});
    setRecordingActive(localId.current, false);
    setPhase('done');
  }, [recorder]);

  return {
    phase,
    segments,
    levels,
    queued,
    offline,
    transcribing,
    elapsedMs,
    markers,
    error,
    start,
    pause,
    resume,
    stop,
    discard,
    mark,
    inputs,
    currentInput: inputs.find((i) => i.uid === inputUid) || null,
    nextInput,
    lowVolume,
    isIOS: Platform.OS === 'ios',
  };
}
