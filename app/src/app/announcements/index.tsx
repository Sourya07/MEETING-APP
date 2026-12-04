// Every announcement you sent, with live tracking: confirmed, opens, tasks done, questions.
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { goBack } from '../../lib/nav';
import { Empty, IconButton, T } from '../../components/ui';
import { AnimatedBar, Appear, PressScale } from '../../components/motion';
import { colors, font, radius } from '../../lib/theme';
import { api, type AnnouncementSummary } from '../../lib/api';
import { timeAgo } from '../../lib/format';
import { STATUS_LABEL } from '../../lib/announceStatus';


export default function Announcements() {
  const [list, setList] = useState<AnnouncementSummary[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setList(await api.announcements()); setErr(null); } catch (e: any) { setErr(e.message); }
  }, []);
  useFocusEffect(useCallback(() => { load(); const t = setInterval(load, 10000); return () => clearInterval(t); }, [load]));

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={st.top}>
        <IconButton name="chevron-back" size={42} onPress={() => goBack()} />
        <View style={{ flex: 1 }}>
          <T v="h3">Announcements</T>
          <T v="tiny">Live: who confirmed, opened and finished their tasks</T>
        </View>
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 60 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} tintColor={colors.textDim} />}>
        {err && <T v="small" style={{ color: colors.red }}>{err}</T>}
        {list === null ? <ActivityIndicator color={colors.textDim} style={{ marginTop: 40 }} /> : list.length === 0 ? (
          <Empty icon="megaphone-outline" title="No announcements yet" body="Open a meeting → Share → Send to team to announce what's important." />
        ) : list.map((a, i) => {
          const s = STATUS_LABEL[a.status] || STATUS_LABEL.sent;
          const pct = a.audience ? a.acked / a.audience : 0;
          return (
            <Appear key={a.id} i={i}>
              <PressScale onPress={() => router.push(`/announcements/${a.id}`)} scaleTo={0.97} style={st.card}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Ionicons name={s.icon} size={15} color={s.color} />
                  <T v="tiny" style={{ color: s.color, fontFamily: font.bold, flex: 1 }}>
                    {s.label}{a.status === 'scheduled' && a.scheduleAt ? ` · ${new Date(a.scheduleAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}
                    {a.status === 'pending_approval' && a.approval ? ` · ${a.approval.name}` : ''}
                  </T>
                  <T v="tiny">{timeAgo(a.sentAt || a.createdAt)}</T>
                </View>
                <T v="title" numberOfLines={2} style={{ marginTop: 6 }}>{a.title}</T>
                <T v="tiny" numberOfLines={1} style={{ marginTop: 2 }}>{a.channels.join(' · ')}</T>
                {a.status === 'sent' && (
                  <>
                    {a.ackRequired && a.audience > 0 && (
                      <View style={{ marginTop: 12, gap: 6 }}>
                        <View style={{ flexDirection: 'row' }}>
                          <T v="small" style={{ flex: 1, color: colors.text }}>✅ {a.acked} of {a.audience} confirmed</T>
                          <T v="small">{Math.round(pct * 100)}%</T>
                        </View>
                        <AnimatedBar pct={pct} color={pct === 1 ? colors.green : colors.accent} height={5} track={colors.surface3} />
                      </View>
                    )}
                    <View style={{ flexDirection: 'row', gap: 14, marginTop: 10 }}>
                      <Stat icon="eye-outline" n={a.opens} label="opens" />
                      {a.tasks > 0 && <Stat icon="checkbox-outline" n={`${a.tasksDone}/${a.tasks}`} label="tasks" />}
                      {a.questions > 0 && <Stat icon="chatbubble-ellipses-outline" n={a.questions} label="questions" />}
                    </View>
                  </>
                )}
              </PressScale>
            </Appear>
          );
        })}
      </ScrollView>
    </SafeAreaView>
  );
}

function Stat({ icon, n, label }: { icon: any; n: number | string; label: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      <Ionicons name={icon} size={14} color={colors.textDim} />
      <T v="tiny" style={{ color: colors.text, fontFamily: font.bold }}>{n}</T>
      <T v="tiny">{label}</T>
    </View>
  );
}

const st = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, padding: 14 },
});
