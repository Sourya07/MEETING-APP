import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { goBack, useHardwareBackFallback } from '../../lib/nav';
import * as Haptics from 'expo-haptics';
import { Avatar, Button, Card, Chip, Empty, HeroCard, IconButton, Pills, PriorityTag, T, TypingDots, tap } from '../../components/ui';
import { ShareSheet } from '../../components/ShareSheet';
import { ComplianceTab } from '../../components/ComplianceTab';
import { PrivacyTab } from '../../components/PrivacyTab';
import { NewsTab } from '../../components/NewsTab';
import { ProjectPicker } from '../../components/ProjectBits';
import { AnimatedBar, Appear, CountUp, Pop } from '../../components/motion';
import Reanimated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { colors, font, radius, speakerColor } from '../../lib/theme';
import { fmtDate, fmtDuration, fmtTs } from '../../lib/format';
import { api } from '../../lib/api';
import { cacheSession, dropPending, getCachedSession, getProfile, getSyncedId, onSynced, removeCachedSession } from '../../lib/storage';
import { copyText, emailFollowUp, speakerName } from '../../lib/share';
import { useVoice } from '../../lib/useVoice';
import { cachedVoice } from '../../lib/voiceCache';
import type { ChatMsg, ForYou, Session } from '../../lib/types';
import { LANGUAGES, langLabel } from '../../lib/languages';

type Tab = 'recap' | 'actions' | 'check' | 'privacy' | 'qa' | 'news' | 'transcript' | 'ask';

const SENTIMENT = {
  positive: { color: colors.green, icon: 'happy' },
  neutral: { color: colors.accentBright, icon: 'remove-circle' },
  mixed: { color: colors.amber, icon: 'swap-horizontal' },
  negative: { color: colors.pink, icon: 'sad' },
} as const;

export default function Meeting() {
  const { id, tab: tabParam, fresh, upgraded } = useLocalSearchParams<{ id: string; tab?: Tab; fresh?: string; upgraded?: string }>();
  const isLocal = String(id).startsWith('local_');
  // an offline draft: jump to the real notes as soon as this recording syncs (or if it already has)
  useEffect(() => {
    if (!isLocal) return;
    getSyncedId(id).then((real) => { if (real) router.replace(`/meeting/${real}?upgraded=1`); });
    return onSynced((e) => { if (e.localId === id) router.replace(`/meeting/${e.sessionId}?upgraded=1`); });
  }, [id, isLocal]);
  const insets = useSafeAreaInsets();
  useHardwareBackFallback('/(tabs)/meetings');
  const [s, setS] = useState<Session | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(tabParam || 'recap');
  const [showOriginal, setShowOriginal] = useState(false);
  const [pickProject, setPickProject] = useState(false);
  const [projectName, setProjectName] = useState<string | null>(null);
  // coming back from "New project" (which may have moved this meeting) – refresh which project it's in
  useFocusEffect(useCallback(() => { if (isLocal) return; api.getSession(id).then((x) => setS((cur) => (cur ? { ...cur, projectId: x.projectId } : cur))).catch(() => {}); }, [id, isLocal]));
  useEffect(() => {
    if (!s?.projectId) return setProjectName(null);
    api.getProject(s.projectId).then((p) => setProjectName(p.name)).catch(() => setProjectName(null));
  }, [s?.projectId]);
  const [shareOpen, setShareOpen] = useState(false);
  const [rename, setRename] = useState<{ id: string; name: string } | null>(null);
  const voice = useVoice();
  const autoPlayed = useRef(false);

  // chat
  const [msgs, setMsgs] = useState<ChatMsg[]>([]);
  const [q, setQ] = useState('');
  const [asking, setAsking] = useState(false);
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);

  const save = useCallback((next: Session) => {
    setS(next);
    cacheSession(next);
  }, []);

  // notes language: rewrite this meeting's notes, recap and translation in another language
  const [langBusy, setLangBusy] = useState<string | null>(null);
  const chooseLanguage = useCallback(() => {
    if (!s) return;
    const cur = s.languages?.notes || 'en';
    Alert.alert('Notes language', 'Show this meeting\'s notes, recap and transcript translation in:', [
      ...LANGUAGES.filter((l) => l.code !== cur).map((l) => ({
        text: `${l.flag}  ${l.label}`,
        onPress: async () => {
          voice.stop();
          setLangBusy(l.label);
          try { save(await api.setNotesLanguage(s.id, l.code)); }
          catch (e: any) { Alert.alert('Could not change language', e?.message || 'Try again'); }
          finally { setLangBusy(null); }
        },
      })),
      { text: 'Cancel', style: 'cancel' as const },
    ]);
  }, [s, save, voice]);

  useEffect(() => {
    let alive = true;
    (async () => {
      const cached = await getCachedSession(id);
      if (cached && alive) setS(cached);
      if (String(id).startsWith('local_')) { if (!cached && alive) setLoadErr('This recording is still waiting to sync.'); return; }
      try {
        const fresh = await api.getSession(id);
        if (alive) save(fresh);
      } catch (e: any) {
        if (!cached && alive) setLoadErr(e?.message || 'Could not load meeting');
      }
    })();
    return () => { alive = false; };
  }, [id, save]);

  // poll while the server is still writing notes
  useEffect(() => {
    if (!s || s.status !== 'processing') return;
    const t = setInterval(() => api.getSession(id).then(save).catch(() => {}), 3000);
    return () => clearInterval(t);
  }, [s?.status, id, save]); // eslint-disable-line react-hooks/exhaustive-deps

  const playRecap = useCallback(() => {
    if (!s) return;
    const text = s.notes?.spokenRecap || s.notes?.tldr || '';
    voice.toggle('recap', () => cachedVoice(`recap-${s.id}`, text, async () => (await api.recapAudio(s.id)).url));
  }, [s, voice]);

  useEffect(() => {
    if (!fresh || autoPlayed.current || !s?.notes) return;
    autoPlayed.current = true;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    getProfile().then((p) => p.autoPlayRecap && playRecap());
  }, [fresh, s?.notes, playRecap]);

  const order = useMemo(() => (s?.speakers || []).map((x) => x.id), [s?.speakers]);

  if (!s) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
        {loadErr ? <Empty icon="alert-circle-outline" title="Couldn't open meeting" body={loadErr} action="Go back" onAction={() => goBack('/(tabs)/meetings')} /> : <ActivityIndicator color={colors.textDim} />}
      </SafeAreaView>
    );
  }

  const n = s.notes;
  const openActions = n?.actionItems.filter((a) => !a.done).length || 0;

  const toggleAction = (aid: string) => {
    if (!n) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    const items = n.actionItems.map((a) => (a.id === aid ? { ...a, done: !a.done } : a));
    save({ ...s, notes: { ...n, actionItems: items } });
    const changed = items.find((a) => a.id === aid)!;
    api.patch(s.id, { actionItems: [{ id: aid, done: changed.done }] }).catch(() => {});
  };

  const saveSpeaker = async () => {
    if (!rename) return;
    const speakers = s.speakers.map((x) => (x.id === rename.id ? { ...x, name: rename.name.trim() || x.name } : x));
    save({ ...s, speakers, notes: n ? { ...n, speakers: n.speakers.map((x) => (x.id === rename.id ? { ...x, name: rename.name.trim() || x.name } : x)) } : n });
    setRename(null);
    api.patch(s.id, { speakers: [{ id: rename.id, name: rename.name.trim() }] }).catch(() => {});
  };

  const ask = async (question: string) => {
    const text = question.trim();
    if (!text || asking) return;
    tap();
    const userMsg: ChatMsg = { id: `u${Date.now()}`, role: 'user', content: text };
    const history = msgs;
    setMsgs((m) => [...m, userMsg]);
    setQ('');
    setAsking(true);
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 60);
    try {
      const { answer } = await api.ask(s.id, text, history);
      setMsgs((m) => [...m, { id: `a${Date.now()}`, role: 'assistant', content: answer }]);
    } catch (e: any) {
      setMsgs((m) => [...m, { id: `e${Date.now()}`, role: 'assistant', content: `Sorry – ${e?.message || 'something went wrong'}.` }]);
    } finally {
      setAsking(false);
      setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 60);
    }
  };

  const del = () =>
    Alert.alert('Delete meeting?', 'Notes, transcript and the shared link will be removed.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive',
        onPress: async () => {
          if (s.draft) await dropPending(s.id);
          else await api.deleteSession(s.id).catch(() => {});
          await removeCachedSession(s.id);
          goBack('/(tabs)/meetings');
        },
      },
    ]);

  const sentiment = n ? SENTIMENT[n.sentiment.label] || SENTIMENT.neutral : SENTIMENT.neutral;

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.bg }} behavior="padding">
      <SafeAreaView edges={['top']} style={{ flex: 1 }}>
        {/* header */}
        <View style={st.header}>
          <IconButton name="chevron-back" onPress={() => (router.canGoBack() ? goBack('/(tabs)/meetings') : goBack('/(tabs)/meetings'))} size={46} />
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <IconButton name="trash-outline" onPress={del} size={46} color={colors.textDim} />
            {!s.draft && <IconButton name="share-outline" onPress={() => setShareOpen(true)} size={46} bg={colors.accent} />}
          </View>
        </View>

        <ScrollView ref={scrollRef} contentContainerStyle={{ paddingBottom: tab === 'ask' ? 24 : 60 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {/* title block */}
          <Appear i={0} style={{ paddingHorizontal: 20, paddingTop: 6 }}>
            <T v="greet" style={{ fontSize: 14 }}>{fmtDate(s.createdAt)}</T>
            <T v="h1" style={{ marginTop: 4 }}>{n?.title || s.title}</T>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginTop: 14 }}>
              {s.draft
                ? <Chip icon="cloud-offline" label="Offline draft" color={colors.amber} bg={colors.amberSoft} />
                : <Pressable onPress={() => { tap(); setPickProject(true); }}><Chip icon="folder-open" label={projectName || 'Add to project'} color={colors.accentBright} bg={colors.accentSoft} /></Pressable>}
              {s.private && <Chip icon="lock-closed" label="On-device" color={colors.green} bg={colors.greenSoft} />}
              <Chip icon="hourglass-outline" label={fmtDuration(s.durationMs)} />
              <Chip icon="people-outline" label={`${s.speakers.length} speaker${s.speakers.length === 1 ? '' : 's'}`} />
              {n && <Chip icon={sentiment.icon as any} label={`${n.sentiment.label} · ${Math.round(n.sentiment.score)}`} color={sentiment.color} bg={sentiment.color + '22'} />}
              {s.crm && <Chip icon="cloud-done" label={s.crm.customer} color={colors.gold} bg="rgba(245,196,81,0.14)" />}
              {n?.topics.map((t) => <Chip key={t} label={`#${t}`} />)}
            </ScrollView>
          </Appear>

          {s.draft && (
            <Card style={{ marginHorizontal: 20, marginTop: 16, flexDirection: 'row', gap: 12, backgroundColor: colors.amberSoft, borderColor: 'transparent' }}>
              <Ionicons name="cloud-offline" size={20} color={colors.amber} style={{ marginTop: 1 }} />
              <T v="small" style={{ flex: 1, color: colors.text, lineHeight: 19 }}>
                Draft made on this phone while offline. When you're back online, Claude's full notes – written for you – replace it automatically.
              </T>
            </Card>
          )}
          {!!upgraded && !s.draft && n && (
            <Card style={{ marginHorizontal: 20, marginTop: 16, flexDirection: 'row', gap: 12, backgroundColor: colors.accentSoft, borderColor: 'transparent' }}>
              <Ionicons name="sparkles" size={20} color={colors.accentBright} style={{ marginTop: 1 }} />
              <T v="small" style={{ flex: 1, color: colors.text, lineHeight: 19 }}>Back online: your offline draft was upgraded to full notes.</T>
            </Card>
          )}

          {s.status === 'processing' && !n && (
            <Card style={{ margin: 20, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <ActivityIndicator color={colors.accentBright} />
              <T v="dim">Vinxa is still writing these notes…</T>
            </Card>
          )}
          {s.status === 'error' && (
            <Card style={{ margin: 20, backgroundColor: colors.redSoft, borderColor: 'transparent' }}>
              <T style={{ color: colors.red }}>{s.error || 'Something went wrong while writing notes.'}</T>
            </Card>
          )}

          {n && !s.draft && !isLocal && (
            <Pressable onPress={langBusy ? undefined : chooseLanguage} style={st.langRow} hitSlop={6}>
              {langBusy ? <ActivityIndicator size="small" color={colors.textDim} /> : <Ionicons name="language-outline" size={16} color={colors.textDim} />}
              <T v="small" style={{ flex: 1 }}>{langBusy ? `Writing notes in ${langBusy}…` : `Notes in ${langLabel(s.languages?.notes)}`}</T>
              {!langBusy && <T v="small" style={{ color: colors.accentBright, fontFamily: font.semibold }}>Change</T>}
            </Pressable>
          )}

          <Pills<Tab>
            style={{ marginTop: 22 }}
            value={tab}
            onChange={(t) => { setTab(t); if (t === 'ask') setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 150); }}
            items={([
              { key: 'recap', label: 'Recap' },
              { key: 'actions', label: 'Actions', count: openActions },
              { key: 'check', label: s.compliance?.status === 'ready' ? `Compliance ${s.compliance.score}%` : 'Compliance' },
              { key: 'privacy', label: 'Personal data', count: s.privacy?.counts?.violation || undefined },
              { key: 'qa', label: 'Q&A' },
              { key: 'news', label: 'News' },
              { key: 'transcript', label: 'Transcript' },
              { key: 'ask', label: 'Ask ✦' },
            ] as { key: Tab; label: string; count?: number }[]).filter((x) => !s.draft || (x.key !== 'news' && x.key !== 'ask' && x.key !== 'check' && x.key !== 'privacy'))}
          />

          <Reanimated.View key={tab} entering={FadeIn.duration(240)} style={{ paddingHorizontal: 20, paddingTop: 20 }}>
            {/* ---------------- RECAP */}
            {tab === 'recap' && n && (
              <>
                <Appear i={0}><HeroCard>
                  <T v="eyebrow">TL;DR</T>
                  <T style={{ color: '#fff', fontFamily: font.semibold, fontSize: 19, lineHeight: 27, marginTop: 10 }}>{n.tldr}</T>
                  {!s.draft && <Pressable onPress={playRecap} style={st.listen}>
                    <Pop trigger={voice.activeKey === 'recap' && voice.playing} style={st.playBtn}>
                      {voice.loadingKey === 'recap' ? <ActivityIndicator color={colors.black} /> : <Ionicons name={voice.activeKey === 'recap' && voice.playing ? 'pause' : 'play'} size={22} color={colors.black} style={{ marginLeft: voice.activeKey === 'recap' && voice.playing ? 0 : 2 }} />}
                    </Pop>
                    <View style={{ flex: 1 }}>
                      <T v="title" style={{ color: '#fff' }}>{voice.activeKey === 'recap' && voice.playing ? 'Playing recap' : 'Listen to recap'}</T>
                      <AnimatedBar pct={voice.activeKey === 'recap' ? voice.progress : 0} style={{ marginTop: 8 }} />
                    </View>
                    <T v="tiny" style={{ color: 'rgba(255,255,255,0.7)' }}>{voice.activeKey === 'recap' && voice.duration ? fmtTs(voice.duration - voice.currentTime) : 'ElevenLabs'}</T>
                  </Pressable>}
                </HeroCard></Appear>

                {n.forYou && <ForYouCard f={n.forYou} />}

                <Section title="Top moments" icon="star" color={colors.gold}>
                  {n.highlights.map((h, i) => (
                    <Appear key={i} i={i + 1}><Card style={{ flexDirection: 'row', gap: 14, marginBottom: 10 }}>
                      <View style={[st.rank, { backgroundColor: h.importance === 'critical' ? colors.pinkSoft : h.importance === 'high' ? colors.amberSoft : colors.accentSoft }]}>
                        <T style={{ fontFamily: font.heavy, fontSize: 15, color: h.importance === 'critical' ? colors.pink : h.importance === 'high' ? colors.amber : colors.accentBright }}>{i + 1}</T>
                      </View>
                      <View style={{ flex: 1, gap: 8 }}>
                        <T v="body" style={{ fontFamily: font.medium }}>{h.text}</T>
                        <View style={{ flexDirection: 'row', gap: 8 }}>
                          {h.importance !== 'normal' && <PriorityTag p={h.importance} />}
                          {h.time != null && (
                            <Pressable onPress={() => setTab('transcript')}><Chip icon="time-outline" label={fmtTs(h.time)} style={{ paddingVertical: 3 }} /></Pressable>
                          )}
                        </View>
                      </View>
                    </Card></Appear>
                  ))}
                </Section>

                {n.decisions.length > 0 && (
                  <Section title="Decisions" icon="checkmark-done" color={colors.green}>
                    <Card style={{ gap: 14 }}>
                      {n.decisions.map((d, i) => (
                        <View key={i} style={{ flexDirection: 'row', gap: 12 }}>
                          <Ionicons name="checkmark-circle" size={20} color={colors.green} style={{ marginTop: 1 }} />
                          <View style={{ flex: 1 }}>
                            <T v="body">{d.text}</T>
                            {!!d.decidedBy && <T v="tiny" style={{ marginTop: 3 }}>— {d.decidedBy}</T>}
                          </View>
                        </View>
                      ))}
                    </Card>
                  </Section>
                )}

                {n.openQuestions.length > 0 && (
                  <Section title="Open questions & risks" icon="warning" color={colors.amber}>
                    <Card style={{ gap: 12, backgroundColor: 'rgba(255,184,107,0.07)', borderColor: 'rgba(255,184,107,0.2)' }}>
                      {n.openQuestions.map((o, i) => (
                        <View key={i} style={{ flexDirection: 'row', gap: 10 }}>
                          <T style={{ color: colors.amber, fontFamily: font.bold }}>•</T>
                          <T v="body" style={{ flex: 1 }}>{o}</T>
                        </View>
                      ))}
                    </Card>
                  </Section>
                )}

                {n.keyPoints.length > 0 && (
                  <Section title="Key points" icon="list" color={colors.accentBright}>
                    <Card style={{ gap: 12 }}>
                      {n.keyPoints.map((k, i) => (
                        <View key={i} style={{ flexDirection: 'row', gap: 10 }}>
                          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accentBright, marginTop: 8 }} />
                          <T v="body" style={{ flex: 1, color: colors.textDim }}>{k}</T>
                        </View>
                      ))}
                    </Card>
                  </Section>
                )}

                <Section title="Sentiment" icon={sentiment.icon} color={sentiment.color}>
                  <Card>
                    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
                      <CountUp value={Math.round(n.sentiment.score)} duration={1200} style={{ color: sentiment.color, fontFamily: font.heavy, fontSize: 30, letterSpacing: -0.8 }} />
                      <T v="small">/ 100 · {n.sentiment.label}</T>
                    </View>
                    <AnimatedBar pct={n.sentiment.score / 100} color={sentiment.color} track={colors.surface2} height={8} style={{ marginTop: 10 }} />
                    {!!n.sentiment.note && <T v="dim" style={{ marginTop: 10 }}>{n.sentiment.note}</T>}
                  </Card>
                </Section>

                {!!n.followUpEmail.body && (
                  <Section title="Follow-up email" icon="mail" color={colors.pink}>
                    <Card>
                      <T v="tiny" style={{ textTransform: 'uppercase', letterSpacing: 1 }}>Subject</T>
                      <T v="title" style={{ marginTop: 4, marginBottom: 12 }}>{n.followUpEmail.subject}</T>
                      <T v="dim" numberOfLines={8} style={{ fontSize: 14.5 }}>{n.followUpEmail.body}</T>
                      <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
                        <Button small kind="ghost" icon="copy-outline" label="Copy" onPress={() => copyText(`${n.followUpEmail.subject}\n\n${n.followUpEmail.body}`)} style={{ flex: 1 }} />
                        <Button small kind="white" icon="send" label="Send" onPress={() => emailFollowUp(s)} style={{ flex: 1 }} />
                      </View>
                    </Card>
                  </Section>
                )}

                <Button label="Share notes" icon="share-outline" kind="accent" onPress={() => setShareOpen(true)} style={{ marginTop: 30 }} />
              </>
            )}

            {/* ---------------- ACTIONS */}
            {tab === 'actions' && n && (
              n.actionItems.length ? (
                <>
                  {n.actionItems.map((a, i) => (
                    <Appear key={a.id} i={i}><Card onPress={() => toggleAction(a.id)} style={{ flexDirection: 'row', gap: 14, alignItems: 'center', marginBottom: 10 }}>
                      <Pop trigger={a.done}><Ionicons name={a.done ? 'checkmark-circle' : 'ellipse-outline'} size={28} color={a.done ? colors.green : colors.textDim} /></Pop>
                      <View style={{ flex: 1 }}>
                        <T v="title" style={[{ lineHeight: 22 }, a.done && { textDecorationLine: 'line-through', color: colors.textMute }]}>{a.task}</T>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 }}>
                          <Avatar name={a.owner} size={24} ring={false} />
                          <T v="small">{a.owner}</T>
                          {!!a.due && <Chip icon="calendar-outline" label={a.due} style={{ paddingVertical: 3, paddingHorizontal: 9 }} />}
                        </View>
                      </View>
                      {!a.done && <PriorityTag p={a.priority} />}
                    </Card></Appear>
                  ))}
                  <Button
                    small kind="ghost" icon="copy-outline" label="Copy as checklist" style={{ marginTop: 10 }}
                    onPress={() => copyText(n.actionItems.map((a) => `${a.done ? '☑' : '☐'} ${a.task} — ${a.owner}${a.due ? ` (${a.due})` : ''}`).join('\n'))}
                  />
                </>
              ) : (
                <Empty icon="checkbox-outline" title="No action items" body="Nobody committed to anything in this meeting." />
              )
            )}

            {/* ---------------- Q&A */}
            {tab === 'qa' && n && (
              <>
                {n.qa.length ? n.qa.map((x, i) => (
                  <Appear key={i} i={i}><Card style={{ marginBottom: 12, gap: 12 }}>
                    <View style={{ flexDirection: 'row', gap: 12 }}>
                      <View style={[st.qaBadge, { backgroundColor: colors.accentSoft }]}><T style={{ color: colors.accentBright, fontFamily: font.heavy }}>Q</T></View>
                      <View style={{ flex: 1 }}>
                        <T v="title" style={{ lineHeight: 22 }}>{x.question}</T>
                        {(x.askedBy || x.time != null) && <T v="tiny" style={{ marginTop: 3 }}>{[x.askedBy, x.time != null ? fmtTs(x.time) : null].filter(Boolean).join(' · ')}</T>}
                      </View>
                    </View>
                    <View style={{ flexDirection: 'row', gap: 12 }}>
                      <View style={[st.qaBadge, { backgroundColor: colors.greenSoft }]}><T style={{ color: colors.green, fontFamily: font.heavy }}>A</T></View>
                      <View style={{ flex: 1 }}>
                        <T v="body" style={{ color: /not answered/i.test(x.answer) ? colors.amber : colors.textDim }}>{x.answer}</T>
                        {!!x.answeredBy && <T v="tiny" style={{ marginTop: 3 }}>— {x.answeredBy}</T>}
                      </View>
                    </View>
                  </Card></Appear>
                )) : <Empty icon="help-circle-outline" title="No questions captured" body="Questions asked in the meeting and their answers show up here." />}
                <Button kind="ghost" icon="sparkles" label="Ask Vinxa your own question" onPress={() => setTab('ask')} style={{ marginTop: 8 }} />
              </>
            )}

            {/* ---------------- COMPLIANCE */}
            {tab === 'check' && <ComplianceTab session={s} onUpdate={save} onJump={() => setTab('transcript')} />}

            {/* ---------------- PERSONAL DATA */}
            {tab === 'privacy' && <PrivacyTab session={s} onUpdate={save} onJump={() => setTab('transcript')} />}

            {/* ---------------- NEWS */}
            {tab === 'news' && <NewsTab sessionId={s.id} />}

            {/* ---------------- TRANSCRIPT */}
            {tab === 'transcript' && (
              <>
                {s.transcript.some((l) => l.translation) && (
                  <Pills
                    items={[{ key: 'translated', label: langLabel(s.languages?.notes) }, { key: 'original', label: 'Original' }]}
                    value={showOriginal ? 'original' : 'translated'}
                    onChange={(k) => setShowOriginal(k === 'original')}
                    style={{ marginBottom: 14 }}
                  />
                )}
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10, marginBottom: 16 }}>
                  {s.speakers.map((sp) => (
                    <Pressable key={sp.id} onPress={() => setRename({ id: sp.id, name: sp.name })} style={st.speakerChip}>
                      <Avatar name={sp.name} size={30} ring={false} color={speakerColor(sp.id, order)} />
                      <View>
                        <T v="title" style={{ fontSize: 14 }}>{sp.name}</T>
                        {!!sp.role && <T v="tiny">{sp.role}</T>}
                      </View>
                      <Ionicons name="pencil" size={13} color={colors.textMute} />
                    </Pressable>
                  ))}
                </ScrollView>
                <Card style={{ paddingVertical: 6 }}>
                  {s.transcript.length ? s.transcript.map((line, i) => {
                    const c = speakerColor(line.speaker, order);
                    const same = i > 0 && s.transcript[i - 1].speaker === line.speaker;
                    return (
                      <View key={line.id} style={{ flexDirection: 'row', gap: 12, paddingTop: same ? 4 : 14, paddingBottom: 4 }}>
                        <T v="tiny" style={{ width: 40, paddingTop: same ? 2 : 22, fontVariant: ['tabular-nums'] }}>{fmtTs(line.start)}</T>
                        <View style={{ flex: 1 }}>
                          {!same && <T style={{ color: c, fontFamily: font.bold, fontSize: 13, marginBottom: 4 }}>{speakerName(s, line.speaker)}</T>}
                          <T v="body" style={{ lineHeight: 23 }}>{!showOriginal && line.translation ? line.translation : line.text}</T>
                          {!showOriginal && !!line.translation && line.translation !== line.text && (
                            <T v="tiny" style={{ marginTop: 3, lineHeight: 16 }}>{line.text}</T>
                          )}
                        </View>
                      </View>
                    );
                  }) : <Empty icon="document-text-outline" title="No transcript" />}
                </Card>
              </>
            )}

            {/* ---------------- ASK */}
            {tab === 'ask' && (
              <>
                {!msgs.length && (
                  <View style={{ marginBottom: 10 }}>
                    <HeroCard style={{ marginBottom: 18 }}>
                      <T v="eyebrow">Ask Vinxa</T>
                      <T v="h2" style={{ color: '#fff', marginTop: 8 }}>Anything about this meeting</T>
                      <T style={{ color: 'rgba(255,255,255,0.75)', marginTop: 6 }}>Answers come straight from the transcript, with timestamps. Tap the speaker to hear them.</T>
                    </HeroCard>
                    {['What did the customer push back on?', 'What exactly did I promise, and by when?', 'Summarize this in 3 bullets for my manager', 'What should I prepare for the next call?'].map((sug, i) => (
                      <Appear key={sug} i={i + 1}><Pressable onPress={() => ask(sug)} style={st.suggestion}>
                        <Ionicons name="sparkles" size={15} color={colors.accentBright} />
                        <T v="title" style={{ fontSize: 14.5, flex: 1 }}>{sug}</T>
                        <Ionicons name="arrow-forward" size={16} color={colors.textMute} />
                      </Pressable></Appear>
                    ))}
                  </View>
                )}
                {msgs.map((m) => (
                  <Reanimated.View key={m.id} entering={FadeInDown.springify().damping(15)} style={[st.bubble, m.role === 'user' ? st.userBubble : st.aiBubble]}>
                    <T v="body" style={{ color: m.role === 'user' ? '#fff' : colors.text }}>{m.content}</T>
                    {m.role === 'assistant' && (
                      <Pressable onPress={() => voice.toggle(m.id, () => cachedVoice('answer', m.content, async () => (await api.tts(m.content)).url))} style={st.speak} hitSlop={8}>
                        {voice.loadingKey === m.id ? <ActivityIndicator size="small" color={colors.textDim} /> : <Ionicons name={voice.activeKey === m.id && voice.playing ? 'pause' : 'volume-high'} size={16} color={colors.textDim} />}
                        <T v="tiny">{voice.activeKey === m.id && voice.playing ? 'Playing' : 'Listen'}</T>
                      </Pressable>
                    )}
                  </Reanimated.View>
                ))}
                {asking && (
                  <Reanimated.View entering={FadeIn} style={[st.bubble, st.aiBubble, { paddingVertical: 16 }]}>
                    <TypingDots />
                  </Reanimated.View>
                )}
              </>
            )}
          </Reanimated.View>
        </ScrollView>

        {tab === 'ask' && (
          <View style={[st.inputBar, { paddingBottom: Math.max(insets.bottom, 12) }]}>
            <TextInput
              value={q}
              onChangeText={setQ}
              placeholder="Ask about this meeting…"
              placeholderTextColor={colors.textMute}
              style={st.input}
              onSubmitEditing={() => ask(q)}
              returnKeyType="send"
              multiline
            />
            <IconButton name="arrow-up" onPress={() => ask(q)} size={46} bg={q.trim() ? colors.accent : colors.surface3} />
          </View>
        )}
      </SafeAreaView>

      {n && <ShareSheet session={s} visible={shareOpen} onClose={() => setShareOpen(false)} onUpdated={save} />}
      <ProjectPicker
        visible={pickProject}
        current={s.projectId}
        meetingId={s.id}
        onClose={() => setPickProject(false)}
        onPick={async (pid) => { const u = await api.setMeetingProject(s.id, pid); save(u); setPickProject(false); }}
      />

      <Modal visible={!!rename} transparent animationType="fade" onRequestClose={() => setRename(null)}>
        <Pressable style={st.modalBg} onPress={() => setRename(null)}>
          <Pressable style={st.modal} onPress={() => {}}>
            <T v="h3">Rename speaker</T>
            <TextInput value={rename?.name} onChangeText={(name) => setRename((r) => (r ? { ...r, name } : r))} autoFocus style={[st.input, { marginTop: 14, maxHeight: 54 }]} placeholderTextColor={colors.textMute} placeholder="Name" onSubmitEditing={saveSpeaker} />
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
              <Button small kind="ghost" label="Cancel" onPress={() => setRename(null)} style={{ flex: 1 }} />
              <Button small kind="accent" label="Save" onPress={saveSpeaker} style={{ flex: 1 }} />
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </KeyboardAvoidingView>
  );
}

/** Written for the person who recorded: their own to-dos, what changed since last time, what to prepare. */
function ForYouCard({ f }: { f: ForYou }) {
  const has = f.myActionItems.length || f.sinceLastTime || f.earlierFollowUps.length || f.prepForNext.length || f.tip;
  if (!has) return null;
  const STATUS = {
    done: { icon: 'checkmark-circle', color: colors.green, label: 'Done' },
    still_open: { icon: 'ellipse-outline', color: colors.amber, label: 'Still open' },
    changed: { icon: 'swap-horizontal', color: colors.accentBright, label: 'Changed' },
  } as const;
  return (
    <Section title="For you" icon="person-circle" color={colors.accentBright}>
      <Card style={{ gap: 16, borderColor: colors.accent + '55' }}>
        {f.myActionItems.length > 0 && (
          <View style={{ gap: 8 }}>
            <T v="eyebrow" style={{ color: colors.accentBright }}>YOUR TO-DOS</T>
            {f.myActionItems.map((a, i) => (
              <View key={i} style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
                <Ionicons name="square-outline" size={18} color={colors.accentBright} style={{ marginTop: 2 }} />
                <View style={{ flex: 1 }}>
                  <T v="body">{a.task}</T>
                  {(!!a.due || a.priority === 'high') && <T v="tiny" style={{ marginTop: 2 }}>{[a.due, a.priority === 'high' ? 'high priority' : ''].filter(Boolean).join(' · ')}</T>}
                </View>
              </View>
            ))}
          </View>
        )}
        {(!!f.sinceLastTime || f.earlierFollowUps.length > 0) && (
          <View style={{ gap: 6 }}>
            <T v="eyebrow" style={{ color: colors.accentBright }}>SINCE LAST TIME</T>
            {!!f.sinceLastTime && <T v="body" style={{ color: colors.textDim }}>{f.sinceLastTime}</T>}
            {f.earlierFollowUps.map((e, i) => {
              const k = STATUS[e.status] || STATUS.still_open;
              return (
                <View key={i} style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
                  <Ionicons name={k.icon} size={16} color={k.color} style={{ marginTop: 3 }} />
                  <T v="small" style={{ flex: 1, lineHeight: 19 }}>{e.task} <T v="small" style={{ color: k.color }}>· {k.label}</T>{e.note ? ` – ${e.note}` : ''}</T>
                </View>
              );
            })}
          </View>
        )}
        {f.prepForNext.length > 0 && (
          <View style={{ gap: 6 }}>
            <T v="eyebrow" style={{ color: colors.accentBright }}>PREPARE FOR NEXT TIME</T>
            {f.prepForNext.map((p, i) => <T key={i} v="body" style={{ color: colors.textDim }}>• {p}</T>)}
          </View>
        )}
        {!!f.tip && (
          <View style={{ flexDirection: 'row', gap: 10, backgroundColor: colors.surface2, borderRadius: 14, padding: 12 }}>
            <Ionicons name="bulb" size={18} color={colors.gold} />
            <T v="small" style={{ flex: 1, lineHeight: 19 }}>{f.tip}</T>
          </View>
        )}
      </Card>
    </Section>
  );
}

function Section({ title, icon, color, children }: { title: string; icon: any; color: string; children: React.ReactNode }) {
  return (
    <Appear i={2} style={{ marginTop: 28 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 }}>
        <View style={{ width: 30, height: 30, borderRadius: 10, backgroundColor: color + '22', alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name={icon} size={16} color={color} />
        </View>
        <T v="h3" style={{ fontSize: 19 }}>{title}</T>
      </View>
      {children}
    </Appear>
  );
}

const st = StyleSheet.create({
  langRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 20, marginTop: 16, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12, backgroundColor: colors.surface2 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 8 },
  listen: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 20, backgroundColor: 'rgba(0,0,0,0.22)', borderRadius: 999, padding: 8, paddingRight: 18 },
  playBtn: { width: 48, height: 48, borderRadius: 24, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  progressTrack: { height: 4, backgroundColor: 'rgba(255,255,255,0.2)', borderRadius: 4, marginTop: 8, overflow: 'hidden' },
  progressFill: { height: 4, backgroundColor: '#fff', borderRadius: 4 },
  rank: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  qaBadge: { width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  speakerChip: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.surface, borderRadius: 999, paddingLeft: 6, paddingRight: 14, paddingVertical: 6, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  suggestion: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.surface, borderRadius: radius.md, padding: 16, marginBottom: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  bubble: { maxWidth: '86%', borderRadius: 22, paddingHorizontal: 16, paddingVertical: 12, marginBottom: 10 },
  userBubble: { alignSelf: 'flex-end', backgroundColor: colors.accent, borderBottomRightRadius: 6 },
  aiBubble: { alignSelf: 'flex-start', backgroundColor: colors.surface2, borderBottomLeftRadius: 6 },
  speak: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10, alignSelf: 'flex-start' },
  inputBar: { flexDirection: 'row', alignItems: 'flex-end', gap: 10, paddingHorizontal: 16, paddingTop: 10, backgroundColor: colors.bgElevated, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  input: { flex: 1, minHeight: 46, maxHeight: 120, backgroundColor: colors.surface2, borderRadius: 23, paddingHorizontal: 18, paddingTop: 13, paddingBottom: 13, color: colors.text, fontFamily: font.medium, fontSize: 15 },
  modalBg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', padding: 28 },
  modal: { backgroundColor: colors.bgElevated, borderRadius: radius.lg, padding: 22, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
});
