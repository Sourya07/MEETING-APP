// One project: combined summary across its meetings, the meetings themselves, share link, slides, record/add more.
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Modal, Pressable, ScrollView, Share, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { goBack, useHardwareBackFallback } from '../../lib/nav';
import { Button, Card, Empty, HeroCard, IconButton, PriorityTag, T, tap } from '../../components/ui';
import { Appear } from '../../components/motion';
import { STATUS_UI } from '../../components/ProjectBits';
import { colors, font, heroGradient, radius } from '../../lib/theme';
import { fmtDate, fmtDuration } from '../../lib/format';
import { api, type Project } from '../../lib/api';
import { shareDeck } from '../../lib/deck';
import { getProfile } from '../../lib/storage';
import type { SessionSummary } from '../../lib/types';

export default function ProjectScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  useHardwareBackFallback('/projects');
  const [p, setP] = useState<Project | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [summarizing, setSummarizing] = useState(false);
  const [deckBusy, setDeckBusy] = useState(false);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try { setP(await api.getProject(id)); setErr(null); } catch (e: any) { setErr(e?.message || 'Could not load project'); }
  }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const summarize = async () => {
    setSummarizing(true); setErr(null);
    try { setP(await api.summarizeProject(id, (await getProfile()).languages)); } catch (e: any) { setErr(e?.message || 'Summary failed'); }
    setSummarizing(false);
  };
  const slides = async () => {
    if (!p) return;
    setDeckBusy(true);
    try { await shareDeck('projects', p.id, p.name); } catch (e: any) { Alert.alert('Slides failed', e?.message || 'Try again'); }
    setDeckBusy(false);
  };
  const remove = () => Alert.alert('Delete project?', 'The meetings stay in your list – they just leave this project.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Delete', style: 'destructive', onPress: async () => { await api.deleteProject(id).catch(() => {}); goBack('/projects'); } },
  ]);

  if (!p) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
        {err ? <Empty icon="cloud-offline-outline" title="Couldn't open project" body={err} action="Retry" onAction={load} /> : <ActivityIndicator color={colors.textDim} />}
      </SafeAreaView>
    );
  }

  const sum = p.summary;
  const st = sum ? STATUS_UI[sum.status] : null;
  const stale = !!sum && p.meetings.some((m) => m.status === 'ready' && !sum.meetingIds.includes(m.id));

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView contentContainerStyle={{ paddingBottom: 60 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, paddingTop: 8 }}>
          <IconButton name="chevron-back" onPress={() => goBack('/projects')} size={44} />
          <View style={{ flex: 1 }} />
          <IconButton name="share-outline" size={44} onPress={() => Share.share({ message: `${p.name} – project summary: ${p.shareUrl}` })} />
          <IconButton name="trash-outline" size={44} onPress={remove} />
        </View>

        <Appear i={0}>
          <HeroCard colorsOverride={heroGradient} style={{ marginHorizontal: 20, marginTop: 14 }}>
            <T v="eyebrow">Project · {p.meetings.length} meeting{p.meetings.length === 1 ? '' : 's'}</T>
            <T v="h1" style={{ color: '#fff', marginTop: 6 }}>{p.name}</T>
            {!!p.description && <T style={{ color: 'rgba(255,255,255,0.8)', marginTop: 6 }}>{p.description}</T>}
            {st && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14 }}>
                <View style={[s.badge, { backgroundColor: st.color + '33' }]}><T style={{ color: st.color, fontFamily: font.bold, fontSize: 13 }}>{st.label}</T></View>
                <T v="small" style={{ color: 'rgba(255,255,255,0.85)', flex: 1 }}>{sum!.statusNote}</T>
              </View>
            )}
          </HeroCard>
        </Appear>

        <View style={{ flexDirection: 'row', gap: 10, marginHorizontal: 20, marginTop: 14 }}>
          <Button small kind="accent" icon="mic" label="Record meeting" onPress={() => router.push(`/record?projectId=${p.id}`)} style={{ flex: 1 }} />
          <Button small kind="ghost" icon="easel" label="Slides" loading={deckBusy} onPress={slides} />
          <Button small kind="ghost" icon="link" label="Link" onPress={() => Share.share({ message: p.shareUrl })} />
        </View>

        {/* ---------- combined summary */}
        <View style={{ paddingHorizontal: 20, marginTop: 24 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 10 }}>
            <T v="h2" style={{ flex: 1 }}>Project summary</T>
            {sum && <T v="tiny">{fmtDate(sum.generatedAt)}</T>}
          </View>
          {sum ? (
            <>
              <Card style={{ gap: 6 }}><T v="body" style={{ lineHeight: 23 }}>{sum.overview}</T></Card>
              {stale && <T v="small" style={{ color: colors.amber, marginTop: 8 }}>New meetings were added since this summary – refresh it.</T>}
              <Section title="Timeline" items={sum.timeline} render={(t, i) => (
                <Pressable key={i} onPress={() => t.meetingId && router.push(`/meeting/${t.meetingId}`)} style={s.timelineRow}>
                  <View style={s.timelineDot}><T style={{ color: '#fff', fontFamily: font.bold, fontSize: 12 }}>{i + 1}</T></View>
                  <View style={{ flex: 1 }}>
                    <T v="tiny">{t.date}</T>
                    <T v="title" style={{ marginTop: 2 }}>{t.title}</T>
                    <T v="dim" style={{ marginTop: 3 }}>{t.summary}</T>
                  </View>
                </Pressable>
              )} />
              <Section title="Progress" items={sum.progress} render={(x, i) => <Bullet key={i} icon="checkmark-circle" color={colors.green} text={x} />} />
              <Section title="Open action items" items={sum.openActionItems} render={(a, i) => (
                <Card key={i} style={{ marginBottom: 8, gap: 6 }}>
                  <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
                    <T v="title" style={{ flex: 1, lineHeight: 21 }}>{a.task}</T>
                    <PriorityTag p={a.priority} />
                  </View>
                  <T v="tiny">{[a.owner, a.due, a.meeting].filter(Boolean).join(' · ')}</T>
                </Card>
              )} />
              <Section title="Key decisions" items={sum.keyDecisions} render={(d, i) => <Bullet key={i} icon="git-commit" color={colors.accentBright} text={`${d.text} — ${d.meeting}`} />} />
              <Section title="Risks" items={sum.risks} render={(x, i) => <Bullet key={i} icon="warning" color={colors.amber} text={x} />} />
              <Section title="Open questions" items={sum.openQuestions} render={(x, i) => <Bullet key={i} icon="help-circle" color={colors.pink} text={x} />} />
              <Section title="Next steps" items={sum.nextSteps} render={(x, i) => <Bullet key={i} icon="arrow-forward-circle" color={colors.accentBright} text={x} />} />
            </>
          ) : (
            <Card><T v="dim">Once the project has meetings, Vinxa writes one summary across all of them: what changed, what's done, what's still open and what's at risk.</T></Card>
          )}
          <Button kind={sum ? 'ghost' : 'white'} icon="sparkles" label={summarizing ? 'Writing project summary…' : sum ? 'Refresh summary' : 'Generate project summary'}
            loading={summarizing} disabled={!p.meetings.some((m) => m.status === 'ready')} onPress={summarize} style={{ marginTop: 14 }} />
          {!!err && <T v="small" style={{ color: colors.red, marginTop: 8 }}>{err}</T>}
        </View>

        {/* ---------- meetings */}
        <View style={{ paddingHorizontal: 20, marginTop: 28 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 10 }}>
            <T v="h2" style={{ flex: 1 }}>Meetings</T>
            <Pressable onPress={() => { tap(); setAdding(true); }} hitSlop={8}><T style={{ color: colors.accentBright, fontFamily: font.semibold }}>+ Add existing</T></Pressable>
          </View>
          {p.meetings.length ? p.meetings.map((m, i) => (
            <Appear key={m.id} i={i}>
              <Card style={{ marginBottom: 10, gap: 6 }} onPress={() => router.push(`/meeting/${m.id}`)}>
                <T v="tiny">Meeting {i + 1} · {fmtDate(m.createdAt)} · {fmtDuration(m.durationMs)}</T>
                <T v="title">{m.title}</T>
                {!!m.tldr && <T v="dim" numberOfLines={2}>{m.tldr}</T>}
                {m.status !== 'ready' && <T v="tiny" style={{ color: colors.amber }}>{m.status === 'error' ? 'Notes failed' : 'Notes in progress…'}</T>}
              </Card>
            </Appear>
          )) : <Empty icon="mic-outline" title="No meetings yet" body="Record meeting 1 here, or add meetings you already have." action="Record meeting 1" onAction={() => router.push(`/record?projectId=${p.id}`)} />}
        </View>
      </ScrollView>
      <AddMeetingsModal visible={adding} project={p} onClose={() => setAdding(false)} onChanged={load} />
    </SafeAreaView>
  );
}

function Section<T_>({ title, items, render }: { title: string; items?: T_[]; render: (x: T_, i: number) => React.ReactNode }) {
  if (!items?.length) return null;
  return (
    <View style={{ marginTop: 20 }}>
      <T v="h3" style={{ marginBottom: 10 }}>{title}</T>
      {items.map(render)}
    </View>
  );
}

function Bullet({ icon, color, text }: { icon: any; color: string; text: string }) {
  return (
    <View style={{ flexDirection: 'row', gap: 10, marginBottom: 10 }}>
      <Ionicons name={icon} size={18} color={color} style={{ marginTop: 2 }} />
      <T v="body" style={{ flex: 1, lineHeight: 22 }}>{text}</T>
    </View>
  );
}

function AddMeetingsModal({ visible, project, onClose, onChanged }: { visible: boolean; project: Project; onClose: () => void; onChanged: () => void }) {
  const [list, setList] = useState<(SessionSummary & { projectId?: string | null })[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  React.useEffect(() => { if (visible) api.listSessions().then((x) => setList(x as any)).catch(() => setList([])); }, [visible]);
  const toggle = async (m: SessionSummary & { projectId?: string | null }) => {
    setBusy(m.id);
    try {
      const inThis = m.projectId === project.id;
      await api.setMeetingProject(m.id, inThis ? null : project.id);
      setList((l) => l?.map((x) => (x.id === m.id ? { ...x, projectId: inThis ? null : project.id } : x)) || null);
      onChanged();
    } finally { setBusy(null); }
  };
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={s.backdrop} onPress={onClose} />
      <View style={s.sheet}>
        <T v="h2">Add meetings</T>
        <T v="dim" style={{ marginTop: 4, marginBottom: 14 }}>Tap to add or remove meetings from “{project.name}”.</T>
        <ScrollView style={{ maxHeight: 420 }}>
          {!list ? <ActivityIndicator color={colors.textDim} /> : list.map((m) => {
            const inThis = m.projectId === project.id;
            return (
              <Pressable key={m.id} onPress={() => toggle(m)} style={[s.row, inThis && { borderColor: colors.accent, backgroundColor: colors.accentSoft }]}>
                <View style={{ flex: 1 }}>
                  <T v="title" numberOfLines={1}>{m.title}</T>
                  <T v="tiny">{fmtDate(m.createdAt)}{m.projectId && !inThis ? ' · in another project' : ''}</T>
                </View>
                {busy === m.id ? <ActivityIndicator color={colors.textDim} /> : <Ionicons name={inThis ? 'checkmark-circle' : 'add-circle-outline'} size={24} color={inThis ? colors.accentBright : colors.textMute} />}
              </Pressable>
            );
          })}
        </ScrollView>
        <Button label="Done" onPress={onClose} style={{ marginTop: 12 }} />
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  badge: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  timelineRow: { flexDirection: 'row', gap: 12, marginBottom: 14 },
  timelineDot: { width: 26, height: 26, borderRadius: 13, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)' },
  sheet: { backgroundColor: colors.bgElevated, padding: 22, paddingBottom: 36, borderTopLeftRadius: 28, borderTopRightRadius: 28 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: radius.md, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.surface, marginBottom: 8 },
});
