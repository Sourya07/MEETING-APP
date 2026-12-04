// One announcement, tracked: confirmed vs not yet (nudge them), link opens, tasks done from Slack,
// questions asked in the thread with the agent's answers, and delivery per channel.
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { goBack } from '../../lib/nav';
import * as Haptics from 'expo-haptics';
import { Avatar, Button, IconButton, PriorityTag, T } from '../../components/ui';
import { AnimatedBar, Appear, CountUp } from '../../components/motion';
import { colors, font, radius } from '../../lib/theme';
import { api, type AnnouncementDetail } from '../../lib/api';
import { timeAgo } from '../../lib/format';
import { STATUS_LABEL } from '../../lib/announceStatus';

export default function AnnouncementScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [a, setA] = useState<AnnouncementDetail | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setA(await api.announcement(id)); setErr(null); } catch (e: any) { setErr(e.message); }
  }, [id]);
  useFocusEffect(useCallback(() => { load(); const t = setInterval(load, 6000); return () => clearInterval(t); }, [load]));

  if (!a) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
        {err ? <><T v="dim">{err}</T><Button small kind="ghost" label="Back" onPress={() => goBack()} /></> : <ActivityIndicator color={colors.textDim} />}
      </SafeAreaView>
    );
  }

  const s = STATUS_LABEL[a.status] || STATUS_LABEL.sent;
  const pct = a.audience ? a.acked / a.audience : 0;
  const bot = a.deliveries.some((d) => d.type === 'slackbot' && d.ok);
  const run = async (key: string, fn: () => Promise<AnnouncementDetail>) => {
    setBusy(key);
    try { setA(await fn()); Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {}); }
    catch (e: any) { Alert.alert('Could not do that', e.message); }
    setBusy(null);
  };

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={st.top}>
        <IconButton name="chevron-back" size={42} onPress={() => goBack()} />
        <View style={{ flex: 1 }}>
          <T v="h3" numberOfLines={1}>{a.title}</T>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Ionicons name={s.icon} size={13} color={s.color} />
            <T v="tiny" style={{ color: s.color, fontFamily: font.bold }}>{s.label}</T>
            <T v="tiny">· {a.channels.join(', ')}</T>
          </View>
        </View>
        {a.sessionId && <IconButton name="document-text-outline" size={42} onPress={() => router.push(`/meeting/${a.sessionId}`)} />}
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 60 }}>
        {(a.status === 'scheduled' || a.status === 'pending_approval') && (
          <Appear i={0}>
            <View style={[st.card, { gap: 8 }]}>
              <T v="title">
                {a.status === 'scheduled' ? `Goes out ${new Date(a.scheduleAt!).toLocaleString([], { weekday: 'long', hour: 'numeric', minute: '2-digit' })}` : `Waiting for ${a.approval?.name || 'approval'} in Slack`}
              </T>
              <T v="tiny">{a.status === 'pending_approval' ? 'They got a Slack message with Approve / Reject buttons.' : 'You can still cancel it.'}</T>
              <Button small kind="ghost" label="Cancel" icon="close" loading={busy === 'cancel'} onPress={() => run('cancel', () => api.cancelAnnouncement(a.id))} />
            </View>
          </Appear>
        )}

        {a.status === 'sent' && (
          <>
            {/* the big number */}
            {a.ackRequired && a.audience > 0 && (
              <Appear i={0}>
                <View style={st.hero}>
                  <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 6 }}>
                    <CountUp value={a.acked} style={{ fontFamily: font.heavy, fontSize: 50, color: colors.white, lineHeight: 54 }} />
                    <T style={{ fontFamily: font.bold, fontSize: 20, color: colors.textDim, marginBottom: 7 }}>/ {a.audience} confirmed</T>
                  </View>
                  <AnimatedBar pct={pct} color={pct === 1 ? colors.green : colors.accent} height={6} track={colors.surface3} style={{ marginTop: 10 }} />
                  {a.pending.length > 0 && bot && (
                    <Button small kind="accent" icon="notifications" label={`Nudge ${a.pending.length} who haven't confirmed`} loading={busy === 'nudge'} style={{ marginTop: 14 }}
                      onPress={() => run('nudge', () => api.nudgeAnnouncement(a.id))} />
                  )}
                  {a.nudges.length > 0 && <T v="tiny" style={{ marginTop: 8 }}>Last nudge {timeAgo(a.nudges.at(-1)!.at)}{a.nudges.at(-1)!.auto ? ' (automatic)' : ''} · {a.nudges.at(-1)!.count} people</T>}
                  {!a.nudges.length && a.nudgeAfterHours > 0 && a.pending.length > 0 && <T v="tiny" style={{ marginTop: 8 }}>Automatic nudge after {a.nudgeAfterHours} h</T>}
                </View>
              </Appear>
            )}

            <Appear i={1}>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Tile icon="eye" n={a.opens} label="Opened notes" sub={a.lastOpenAt ? timeAgo(a.lastOpenAt) : '—'} />
                <Tile icon="checkbox" n={a.tasks ? `${a.tasksDone}/${a.tasks}` : '—'} label="Tasks done" />
                <Tile icon="chatbubbles" n={a.questions} label="Questions" />
              </View>
            </Appear>

            {a.ackRequired && a.audience > 0 && (
              <Appear i={2}>
                <Section title={`Not confirmed yet · ${a.pending.length}`}>
                  {a.pending.length ? a.pending.map((p) => <Person key={p.id} name={p.name} />) : <T v="small" style={{ padding: 12, color: colors.green }}>Everyone confirmed 🎉</T>}
                </Section>
                <Section title={`Confirmed · ${a.acknowledged.length}`}>
                  {a.acknowledged.map((p) => <Person key={p.id} name={p.name} sub={timeAgo(p.at)} ok />)}
                </Section>
              </Appear>
            )}

            {a.taskList.length > 0 && (
              <Appear i={3}>
                <Section title="Tasks">
                  {a.taskList.map((t) => (
                    <View key={t.actionId} style={st.row}>
                      <Ionicons name={t.done ? 'checkmark-circle' : 'ellipse-outline'} size={20} color={t.done ? colors.green : colors.textMute} />
                      <View style={{ flex: 1 }}>
                        <T v="small" style={[{ color: colors.text }, t.done && { textDecorationLine: 'line-through', color: colors.textMute }]}>{t.task}</T>
                        <T v="tiny">{t.owner}{t.due ? ` · due ${t.due}` : ''}</T>
                      </View>
                      {!t.done && <PriorityTag p={t.priority as any} />}
                    </View>
                  ))}
                </Section>
              </Appear>
            )}

            {a.questionsList.length > 0 && (
              <Appear i={4}>
                <Section title="Questions in the thread">
                  {a.questionsList.map((q, k) => (
                    <View key={k} style={[st.row, { alignItems: 'flex-start' }]}>
                      <Avatar name={q.name} size={28} ring={false} />
                      <View style={{ flex: 1, gap: 4 }}>
                        <T v="small" style={{ color: colors.text, fontFamily: font.semibold }}>{q.name}: {q.text}</T>
                        <T v="tiny" style={{ lineHeight: 16 }}>🤖 {q.answer}</T>
                      </View>
                    </View>
                  ))}
                </Section>
              </Appear>
            )}
          </>
        )}

        <Appear i={5}>
          <Section title="Delivery">
            {a.deliveries.length ? a.deliveries.map((d, k) => (
              <Pressable key={k} disabled={!d.permalink} onPress={() => d.permalink && Linking.openURL(d.permalink)} style={st.row}>
                <Ionicons name={d.ok ? 'checkmark-circle' : 'alert-circle'} size={18} color={d.ok ? colors.green : colors.red} />
                <View style={{ flex: 1 }}>
                  <T v="small" style={{ color: colors.text }}>{d.type === 'slackbot' ? `Slack #${d.channelName || d.channel}` : d.type[0].toUpperCase() + d.type.slice(1)}{d.lang ? ` · ${d.lang}` : ''}</T>
                  {!!d.error && <T v="tiny" style={{ color: colors.red }}>{d.error}</T>}
                </View>
                {!!d.permalink && <Ionicons name="open-outline" size={16} color={colors.textMute} />}
              </Pressable>
            )) : <T v="small" style={{ padding: 12 }}>Not sent yet.</T>}
          </Section>
        </Appear>

        <Appear i={6}>
          <Section title="Message">
            <T v="small" style={{ color: colors.text, padding: 12, lineHeight: 20 }}>{a.text || '(tasks only)'}</T>
          </Section>
        </Appear>
        {!bot && a.status === 'sent' && <T v="tiny" style={{ textAlign: 'center' }}>Confirmations, task buttons and thread questions work on Slack channels posted by the Vinxa bot.</T>}
      </ScrollView>
    </SafeAreaView>
  );
}

function Tile({ icon, n, label, sub }: { icon: any; n: number | string; label: string; sub?: string }) {
  return (
    <View style={st.tile}>
      <Ionicons name={icon} size={18} color={colors.accentBright} />
      <T style={{ fontFamily: font.heavy, fontSize: 24, color: colors.white, marginTop: 6 }}>{n}</T>
      <T v="tiny">{label}</T>
      {!!sub && <T v="tiny" style={{ fontSize: 10 }}>{sub}</T>}
    </View>
  );
}
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={{ marginBottom: 12 }}>
      <T v="eyebrow" style={{ color: colors.textMute, marginBottom: 8 }}>{title}</T>
      <View style={st.box}>{children}</View>
    </View>
  );
}
function Person({ name, sub, ok }: { name: string; sub?: string; ok?: boolean }) {
  return (
    <View style={st.row}>
      <Avatar name={name} size={28} ring={false} />
      <T v="small" style={{ flex: 1, color: colors.text }}>{name}</T>
      {!!sub && <T v="tiny">{sub}</T>}
      <Ionicons name={ok ? 'checkmark-circle' : 'time-outline'} size={18} color={ok ? colors.green : colors.amber} />
    </View>
  );
}

const st = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, padding: 14 },
  hero: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.accent + '55', padding: 18 },
  tile: { flex: 1, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, padding: 12 },
  box: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
});
