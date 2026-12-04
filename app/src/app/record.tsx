import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Animated, BackHandler, FlatList, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack } from '../lib/nav';
import { useKeepAwake } from 'expo-keep-awake';
import * as Haptics from 'expo-haptics';
import { Button, Chip, IconButton, PulseDot, T, TypingDots, Waveform } from '../components/ui';
import { colors, font, recordGradient, speakerColor } from '../lib/theme';
import { fmtClock, fmtTs } from '../lib/format';
import { templateById } from '../lib/templates';
import { useChunkedRecorder } from '../lib/useChunkedRecorder';
import { usePrivateRecorder } from '../lib/usePrivateRecorder';
import { useGoogleRecorder } from '../lib/useGoogleRecorder';
import { LOCALE_LABEL, speechLocale } from '../lib/googleSpeech';
import { MODELS, isModelReady, type ModelId } from '../lib/onDevice';
import type { Segment, Template } from '../lib/types';
import { getProfile, type Profile } from '../lib/storage';
import { api, setNextChecklist, type Checklist } from '../lib/api';
import { langLabel, spokenLangs } from '../lib/languages';
import { Appear, Breathe, Pop, PressScale, PulseRings, layout } from '../components/motion';
import Reanimated, { FadeInDown, ZoomIn } from 'react-native-reanimated';

export default function Record() {
  useKeepAwake();
  const { template: tplId, projectId } = useLocalSearchParams<{ template?: string; projectId?: string }>();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => { getProfile().then(setProfile); }, []);
  if (!profile) return <View style={{ flex: 1, backgroundColor: colors.bg }} />;
  // ask first – recording only starts after the user says they're ready
  if (!ready) return <ReadyCheck tplId={tplId} projectId={projectId} profile={profile} onGo={() => setReady(true)} />;
  const tpl = templateById(tplId);
  if (profile.privateMode && (profile.privateEngine || 'google') === 'google') return <GoogleRecorder tpl={tpl} projectId={projectId} />;
  if (profile.privateMode) return <PrivateRecorder tpl={tpl} projectId={projectId} model={profile.privateModel || 'base'} />;
  return <CloudRecorder tpl={tpl} projectId={projectId} noiseSuppression={!!profile.noiseSuppression} />;
}

// Two recorders with the same interface: cloud (audio → server → ElevenLabs Scribe) or
// private (whisper.rn on the phone, only text leaves the device). Hooks can't be swapped mid-render,
// so each gets its own small component.
function CloudRecorder({ tpl, projectId, noiseSuppression }: { tpl: Template; projectId?: string; noiseSuppression: boolean }) {
  const rec = useChunkedRecorder({ template: tpl.id, context: tpl.context, noiseSuppression, projectId });
  return <Recorder tpl={tpl} rec={rec} privateMode={false} />;
}
function PrivateRecorder({ tpl, projectId, model }: { tpl: Template; projectId?: string; model: ModelId }) {
  const rec = usePrivateRecorder({ template: tpl.id, context: tpl.context, projectId, model });
  return <Recorder tpl={tpl} rec={rec} privateMode />;
}
function GoogleRecorder({ tpl, projectId }: { tpl: Template; projectId?: string }) {
  const rec = useGoogleRecorder({ template: tpl.id, context: tpl.context, projectId });
  return <Recorder tpl={tpl} rec={rec} privateMode />;
}
type Rec = ReturnType<typeof useChunkedRecorder>;

/** "Ready to go live?" – shows what's about to be recorded, then a 3-2-1 countdown. */
function ReadyCheck({ tplId, projectId, profile, onGo }: { tplId?: string; projectId?: string; profile: Profile; onGo: () => void }) {
  const tpl = templateById(tplId);
  const [projectName, setProjectName] = useState<string | null>(null);
  const [count, setCount] = useState<number | null>(null);
  // compliance: score this meeting against a checklist once the notes are ready
  const [lists, setLists] = useState<Checklist[]>([]);
  const [checklist, setChecklist] = useState<Checklist | null>(null);
  useEffect(() => { setNextChecklist(null); api.checklists().then((r) => setLists(r.checklists)).catch(() => {}); }, []);
  const pickChecklist = () => {
    Alert.alert('Compliance check', 'Score this meeting against a checklist after it ends:', [
      ...lists.map((l) => ({ text: l.name, onPress: () => { setChecklist(l); setNextChecklist(l.id); } })),
      { text: 'No check', onPress: () => { setChecklist(null); setNextChecklist(null); } },
      { text: 'Manage checklists…', onPress: () => router.push('/checklists') },
    ]);
  };
  useEffect(() => { if (projectId) api.getProject(projectId).then((p) => setProjectName(p.name)).catch(() => {}); }, [projectId]);
  useEffect(() => {
    if (count === null) return;
    if (count === 0) { onGo(); return; }
    Haptics.impactAsync(count === 1 ? Haptics.ImpactFeedbackStyle.Heavy : Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    const t = setTimeout(() => setCount((c) => (c ?? 1) - 1), 800);
    return () => clearTimeout(t);
  }, [count]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (count !== null) { setCount(null); return true; }
      return false;
    });
    return () => sub.remove();
  }, [count]);

  const langs = profile.languages ? spokenLangs(profile.languages).map(langLabel).join(' + ') : 'Auto-detect';
  const rows: { icon: any; label: string; value: string }[] = [
    { icon: 'albums-outline', label: 'Meeting type', value: tpl.label },
    ...(projectId ? [{ icon: 'folder-open-outline', label: 'Project', value: projectName || '…' }] : []),
    { icon: 'language-outline', label: 'Languages', value: langs },
    { icon: 'document-text-outline', label: 'Notes in', value: langLabel(profile.languages?.notes) },
    profile.privateMode
      ? { icon: 'lock-closed-outline', label: 'Transcription', value: (profile.privateEngine || 'google') === 'google' ? `On this phone · Google · ${LOCALE_LABEL[speechLocale(profile.languages)]}` : `On this phone · ${MODELS[profile.privateModel || 'base'].label}` }
      : { icon: 'mic-outline', label: 'Noise suppression', value: profile.noiseSuppression ? 'On' : 'Off' },
  ];
  const needsModel = !!profile.privateMode && profile.privateEngine === 'whisper' && !isModelReady(profile.privateModel || 'base');

  return (
    <LinearGradient colors={recordGradient} style={{ flex: 1 }}>
      <SafeAreaView style={{ flex: 1 }}>
        <View style={{ flexDirection: 'row', paddingHorizontal: 20, paddingTop: 8 }}>
          <IconButton name="close" onPress={() => goBack('/')} size={48} bg="rgba(255,255,255,0.1)" />
        </View>
        {count !== null ? (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
            <T v="eyebrow" style={{ marginBottom: 18 }}>Going live in</T>
            <Reanimated.View key={count} entering={ZoomIn.springify().damping(12)}>
              <T style={{ fontFamily: font.heavy, fontSize: 120, color: '#fff', lineHeight: 130 }}>{count}</T>
            </Reanimated.View>
            <Button kind="ghost" label="Cancel" onPress={() => setCount(null)} style={{ marginTop: 30 }} />
          </View>
        ) : (
          <View style={{ flex: 1, paddingHorizontal: 22, justifyContent: 'center' }}>
            <Appear i={0} style={{ alignItems: 'center' }}>
              <Breathe><View style={s.readyMic}><Ionicons name="mic" size={44} color="#fff" /></View></Breathe>
              <T v="h1" style={{ color: '#fff', marginTop: 22, textAlign: 'center' }}>Ready to go live?</T>
              <T style={{ color: 'rgba(255,255,255,0.75)', marginTop: 8, textAlign: 'center', lineHeight: 22 }}>
                Recording starts after a 3-second countdown. Put the phone between the speakers and let everyone know they're being recorded.
              </T>
            </Appear>
            <Appear i={1}>
              <View style={s.readyCard}>
                {rows.map((r, i) => (
                  <View key={r.label} style={[s.readyRow, i > 0 && { borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.08)' }]}>
                    <Ionicons name={r.icon} size={18} color="rgba(255,255,255,0.7)" />
                    <T style={{ color: 'rgba(255,255,255,0.7)', flex: 1 }}>{r.label}</T>
                    <T style={{ color: '#fff', fontFamily: font.semibold, maxWidth: '55%', textAlign: 'right' }} numberOfLines={1}>{r.value}</T>
                  </View>
                ))}
                <Pressable onPress={pickChecklist} style={[s.readyRow, { borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.08)' }]}>
                  <Ionicons name="shield-checkmark-outline" size={18} color={checklist ? '#4AB3F4' : 'rgba(255,255,255,0.7)'} />
                  <T style={{ color: 'rgba(255,255,255,0.7)', flex: 1 }}>Compliance check</T>
                  <T style={{ color: checklist ? '#4AB3F4' : '#fff', fontFamily: font.semibold, maxWidth: '55%', textAlign: 'right' }} numberOfLines={1}>{checklist ? checklist.name : lists.length ? 'Off · tap to pick' : 'Set up'}</T>
                  <Ionicons name="chevron-forward" size={14} color="rgba(255,255,255,0.5)" />
                </Pressable>
              </View>
            </Appear>
          </View>
        )}
        {count === null && (
          <View style={{ padding: 20, gap: 10 }}>
            {needsModel ? (
              <>
                <T style={{ color: 'rgba(255,255,255,0.8)', textAlign: 'center' }}>Private mode needs the on-device speech model first.</T>
                <Button label="Download model in Me" icon="download" onPress={() => router.replace('/me')} />
              </>
            ) : (
              <Button label="Yes, start recording" icon="radio-button-on" onPress={() => setCount(3)} />
            )}
            <Button kind="ghost" label="Not now" onPress={() => goBack('/')} />
          </View>
        )}
      </SafeAreaView>
    </LinearGradient>
  );
}

function Recorder({ tpl, rec, privateMode }: { tpl: Template; rec: Rec; privateMode: boolean }) {
  const listRef = useRef<FlatList<Segment>>(null);
  const [savedOffline, setSavedOffline] = useState(false);

  // start as soon as the user confirmed on the ready screen
  useEffect(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
    rec.start();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const busy = rec.phase === 'stopping' || rec.phase === 'processing';
  const live = rec.phase === 'recording';

  const confirmDiscard = () => {
    if (busy) return true;
    Alert.alert('Discard recording?', 'The audio and transcript from this meeting will be deleted.', [
      { text: 'Keep recording', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: async () => { await rec.discard(); goBack('/'); } },
    ]);
    return true;
  };

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', confirmDiscard);
    return () => sub.remove();
  });

  const onStop = async () => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    const res = await rec.stop();
    if ('session' in res) router.replace(`/meeting/${res.session.id}?fresh=1`);
    else setSavedOffline(true);
  };

  const onMark = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    rec.mark();
  };

  const speakerOrder = useMemo(() => [...new Set(rec.segments.map((s) => s.speaker))], [rec.segments]);

  useEffect(() => {
    if (rec.segments.length) setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 80);
  }, [rec.segments.length]);

  if (savedOffline) return <OfflineSaved />;
  if (busy) return <Processing phase={rec.phase} queued={rec.queued} offline={rec.offline} privateMode={privateMode} />;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <LinearGradient colors={live ? [...recordGradient.slice(0, 2), colors.bg] as any : ['#16181C', '#0A0A0A', colors.bg]} style={[StyleSheet.absoluteFill, { height: 460 }]} />
      <SafeAreaView style={{ flex: 1 }}>
        {/* top bar */}
        <View style={s.top}>
          <IconButton name="close" onPress={confirmDiscard} bg="rgba(255,255,255,0.1)" size={46} />
          <View style={s.recPill}>
            <PulseDot active={live} />
            <T v="title" style={{ fontFamily: font.bold, letterSpacing: 1 }}>{live ? 'REC' : rec.phase === 'paused' ? 'PAUSED' : 'STARTING'}</T>
          </View>
          <View style={[s.syncPill, rec.offline && { backgroundColor: colors.amberSoft }]}>
            <Ionicons name={rec.offline ? 'cloud-offline' : privateMode ? 'lock-closed' : rec.queued ? 'cloud-upload' : 'cloud-done'} size={15} color={rec.offline ? colors.amber : colors.green} />
            <T v="tiny" style={{ color: rec.offline ? colors.amber : colors.textDim, fontFamily: font.semibold }}>
              {rec.offline ? `Offline · ${rec.queued}` : privateMode ? (rec.queued ? `On-device · ${rec.queued}` : 'On-device') : rec.queued ? `${rec.queued} syncing` : 'Live'}
            </T>
          </View>
        </View>

        {/* clock + waveform */}
        <Appear i={0} style={{ alignItems: 'center', marginTop: 18 }}>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Chip icon={tpl.icon as any} label={tpl.label} color={tpl.color} bg="rgba(255,255,255,0.08)" />
            {rec.currentInput && (
              <Pressable onPress={() => { if (rec.inputs.length > 1) { Haptics.selectionAsync().catch(() => {}); rec.nextInput(); } }}>
                <Chip
                  icon={/bluetooth|airpods|headset|headphone/i.test(rec.currentInput.name + rec.currentInput.type) ? 'headset' : 'mic'}
                  label={`${rec.currentInput.name.slice(0, 18)}${rec.inputs.length > 1 ? '  ⇄' : ''}`}
                  color={colors.textDim}
                  bg="rgba(255,255,255,0.08)"
                />
              </Pressable>
            )}
          </View>
          <T style={s.clock}>{fmtClock(rec.elapsedMs)}</T>
          <Waveform levels={rec.levels} height={70} dim={!live} />
          {rec.lowVolume && (
            <Reanimated.View entering={FadeInDown.springify()} style={{ marginTop: 10 }}>
              <Chip icon="volume-low" label="Quiet – put the phone between speakers, mic facing up" color={colors.amber} bg={colors.amberSoft} />
            </Reanimated.View>
          )}
          {rec.markers.length > 0 && (
            <View style={{ flexDirection: 'row', gap: 6, marginTop: 10, flexWrap: 'wrap', justifyContent: 'center', paddingHorizontal: 20 }}>
              {rec.markers.slice(-4).map((m) => (
                <Reanimated.View key={m} entering={ZoomIn.springify().damping(10)}>
                  <Chip icon="flag" label={fmtTs(m)} color={colors.gold} bg="rgba(245,196,81,0.14)" style={{ paddingVertical: 4 }} />
                </Reanimated.View>
              ))}
            </View>
          )}
        </Appear>

        {/* live transcript */}
        <Appear i={2} style={s.transcript}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
            <T v="h3">Live transcript</T>
            {rec.transcribing && <TypingDots color={colors.accentBright} />}
          </View>
          <FlatList
            ref={listRef}
            data={rec.segments}
            keyExtractor={(x) => x.id}
            extraData={speakerOrder}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: 20 }}
            renderItem={({ item }) => <Line seg={item} order={speakerOrder} />}
            ListEmptyComponent={
              <View style={{ paddingVertical: 28, alignItems: 'center', gap: 10 }}>
                <Ionicons name="chatbubbles-outline" size={28} color={colors.textMute} />
                <T v="dim" style={{ textAlign: 'center', maxWidth: 260 }}>
                  {rec.error ? rec.error : 'Start talking – words appear here every few seconds, with speakers and timestamps.'}
                </T>
              </View>
            }
          />
        </Appear>

        {/* controls */}
        <Appear i={3} style={s.controls}>
          <View style={{ alignItems: 'center', gap: 6 }}>
            <IconButton name="flag" onPress={onMark} size={60} bg={colors.surface2} color={colors.gold} />
            <T v="tiny">Flag moment</T>
          </View>
          <View style={{ alignItems: 'center', gap: 8 }}>
            <View style={{ alignItems: 'center', justifyContent: 'center' }}>
              <PulseRings active={live} size={92} />
              <PressScale onPress={onStop} disabled={rec.phase === 'starting'} scaleTo={0.9} style={s.stopOuter}>
                <Breathe active={live} to={1.05} duration={900}>
                  <LinearGradient colors={['#FF5A7A', '#E0364F']} style={s.stopInner}>
                    <View style={s.stopSquare} />
                  </LinearGradient>
                </Breathe>
              </PressScale>
            </View>
            <T v="small" onPress={onStop} style={{ color: colors.text, fontFamily: font.semibold }}>Stop & summarize</T>
          </View>
          <View style={{ alignItems: 'center', gap: 6 }}>
            <IconButton name={rec.phase === 'paused' ? 'play' : 'pause'} onPress={rec.phase === 'paused' ? rec.resume : rec.pause} size={60} bg={colors.surface2} />
            <T v="tiny">{rec.phase === 'paused' ? 'Resume' : 'Pause'}</T>
          </View>
        </Appear>
      </SafeAreaView>
    </View>
  );
}

function Line({ seg, order }: { seg: Segment; order: string[] }) {
  const c = speakerColor(seg.speaker, order);
  const n = order.indexOf(seg.speaker) + 1 || 1;
  return (
    <Reanimated.View entering={FadeInDown.springify().damping(16)} layout={layout} style={{ flexDirection: 'row', gap: 12, paddingVertical: 10 }}>
      <View style={{ width: 4, borderRadius: 2, backgroundColor: c, opacity: 0.8 }} />
      <View style={{ flex: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 3 }}>
          <T style={{ color: c, fontFamily: font.bold, fontSize: 13 }}>Speaker {n}</T>
          <T v="tiny" style={{ fontVariant: ['tabular-nums'] }}>{fmtTs(seg.start)}</T>
        </View>
        <T v="body" style={{ fontSize: 16, lineHeight: 23 }}>{seg.text}</T>
      </View>
    </Reanimated.View>
  );
}

const STEPS = [
  { icon: 'cloud-upload', label: 'Saving the last seconds of audio' },
  { icon: 'people', label: 'Labeling speakers with ElevenLabs Scribe' },
  { icon: 'sparkles', label: 'Writing recap, decisions & action items' },
] as const;
const PRIVATE_STEPS = [
  { icon: 'phone-portrait', label: 'Transcribing the last seconds on this phone' },
  { icon: 'people', label: 'Working out who said what' },
  { icon: 'sparkles', label: 'Writing recap, decisions & action items' },
] as const;

function Processing({ phase, queued, offline, privateMode }: { phase: string; queued: number; offline: boolean; privateMode?: boolean }) {
  const steps = privateMode ? PRIVATE_STEPS : STEPS;
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (phase === 'processing') {
      setStep(1);
      const t = setTimeout(() => setStep(2), 4500);
      return () => clearTimeout(t);
    }
  }, [phase]);
  const spin = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.timing(spin, { toValue: 1, duration: 2400, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [spin]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <LinearGradient colors={['#16181C', '#0A0A0A', colors.bg]} style={[StyleSheet.absoluteFill, { height: 520 }]} />
      <SafeAreaView style={{ flex: 1, justifyContent: 'center', paddingHorizontal: 28 }}>
        <Animated.View style={{ alignSelf: 'center', marginBottom: 34, transform: [{ rotate: spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }}>
          <LinearGradient colors={['#FFFFFF', '#71767B', '#FFFFFF']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ width: 96, height: 96, borderRadius: 48, alignItems: 'center', justifyContent: 'center' }}>
            <View style={{ width: 84, height: 84, borderRadius: 42, backgroundColor: colors.black, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name="sparkles" size={34} color="#fff" />
            </View>
          </LinearGradient>
        </Animated.View>
        <Appear i={0}><T v="h1" style={{ textAlign: 'center' }}>Writing your notes</T></Appear>
        <T v="dim" style={{ textAlign: 'center', marginTop: 8, marginBottom: 34 }}>
          {offline ? 'Waiting for the network…' : queued ? (privateMode ? `Finishing ${queued} chunk${queued > 1 ? 's' : ''} on this phone…` : `Uploading ${queued} audio chunk${queued > 1 ? 's' : ''}…`) : privateMode ? 'Audio stayed on this phone. Only text is used for the notes.' : 'Usually ready in under 20 seconds.'}
        </T>
        {steps.map((st, i) => {
          const done = i < step;
          const active = i === step;
          return (
            <Appear key={st.label} i={i} delay={200} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, opacity: done || active ? 1 : 0.4 }}>
              <Pop trigger={done}><View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: done ? colors.greenSoft : active ? colors.accentSoft : colors.surface2, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name={done ? 'checkmark' : (st.icon as any)} size={19} color={done ? colors.green : active ? colors.accentBright : colors.textMute} />
              </View></Pop>
              <T v="title" style={{ flex: 1, fontSize: 15 }}>{st.label}</T>
              {active && <TypingDots color={colors.accentBright} />}
            </Appear>
          );
        })}
      </SafeAreaView>
    </View>
  );
}

function OfflineSaved() {
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg, justifyContent: 'center', padding: 28, gap: 14 }}>
      <Reanimated.View entering={ZoomIn.springify().damping(11)} style={{ width: 84, height: 84, borderRadius: 42, backgroundColor: colors.amberSoft, alignItems: 'center', justifyContent: 'center', alignSelf: 'center' }}>
        <Ionicons name="cloud-offline" size={36} color={colors.amber} />
      </Reanimated.View>
      <T v="h1" style={{ textAlign: 'center' }}>Saved on your phone</T>
      <T v="dim" style={{ textAlign: 'center' }}>
        No connection right now. The recording is safe and Vinxa will transcribe it and write the notes as soon as you're back online.
      </T>
      <Button label="Back to home" onPress={() => router.replace('/')} style={{ marginTop: 18 }} />
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  readyMic: { width: 96, height: 96, borderRadius: 48, backgroundColor: colors.red, alignItems: 'center', justifyContent: 'center' },
  readyCard: { marginTop: 28, backgroundColor: 'rgba(255,255,255,0.07)', borderRadius: 22, paddingHorizontal: 16 },
  readyRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18, paddingTop: 6 },
  recPill: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: 'rgba(0,0,0,0.35)', paddingHorizontal: 16, height: 40, borderRadius: 20 },
  syncPill: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(0,0,0,0.35)', paddingHorizontal: 12, height: 34, borderRadius: 17, minWidth: 46 },
  clock: { fontFamily: font.heavy, fontSize: 64, lineHeight: 76, letterSpacing: -2, color: colors.text, marginTop: 12, marginBottom: 6, fontVariant: ['tabular-nums'] },
  transcript: { flex: 1, marginTop: 22, marginHorizontal: 16, backgroundColor: 'rgba(15,15,16,0.94)', borderRadius: 28, paddingHorizontal: 18, paddingTop: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  controls: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-evenly', paddingTop: 18, paddingBottom: 8 },
  stopOuter: { width: 92, height: 92, borderRadius: 46, borderWidth: 4, borderColor: 'rgba(255,77,109,0.35)', alignItems: 'center', justifyContent: 'center' },
  stopInner: { width: 76, height: 76, borderRadius: 38, alignItems: 'center', justifyContent: 'center' },
  stopSquare: { width: 26, height: 26, borderRadius: 7, backgroundColor: '#fff' },
});
