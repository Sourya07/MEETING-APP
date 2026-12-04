import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, RefreshControl, SectionList, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { Avatar, Button, Card, Empty, Pills, PriorityTag, T } from '../../components/ui';
import { Appear, Pop } from '../../components/motion';
import { colors, SPEAKER_COLORS } from '../../lib/theme';
import { api } from '../../lib/api';
import { timeAgo } from '../../lib/format';
import type { GlobalAction } from '../../lib/types';

/** Ping every task owner on Slack / Discord / webhook about what's still open. */
function RemindButton() {
  const [busy, setBusy] = useState(false);
  return (
    <Button small kind="ghost" icon="notifications" label="Remind team" loading={busy}
      onPress={async () => {
        setBusy(true);
        try {
          const r = await api.remindTasks();
          alert(r.nothing ? 'No pending tasks.' : `Reminder sent to ${r.sent.join(', ')}${r.mentioned.length ? `\nPinged: ${r.mentioned.join(', ')}` : ''}`);
        } catch (e: any) {
          if (/Connect/.test(e.message)) router.push('/integrations'); else alert(e.message);
        }
        setBusy(false);
      }} />
  );
}

type F = 'open' | 'high' | 'done';

export default function Actions() {
  const [items, setItems] = useState<GlobalAction[]>([]);
  const [loading, setLoading] = useState(true);
  const [f, setF] = useState<F>('open');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setItems(await api.listActions());
    } catch {
      // offline – keep what we have
    } finally {
      setLoading(false);
    }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const toggle = async (a: GlobalAction) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setItems((xs) => xs.map((x) => (x.sessionId === a.sessionId && x.id === a.id ? { ...x, done: !x.done } : x)));
    api.patch(a.sessionId, { actionItems: [{ id: a.id, done: !a.done }] }).catch(load);
  };

  const sections = useMemo(() => {
    const filtered = items.filter((a) => (f === 'done' ? a.done : !a.done && (f !== 'high' || a.priority === 'high')));
    const groups = new Map<string, GlobalAction[]>();
    filtered.forEach((a) => groups.set(a.sessionId, [...(groups.get(a.sessionId) || []), a]));
    return [...groups.values()].map((data) => ({ title: data[0].sessionTitle, sessionId: data[0].sessionId, createdAt: data[0].createdAt, data }));
  }, [items, f]);

  const owners = useMemo(() => [...new Set(items.map((a) => a.owner))], [items]);
  const openCount = items.filter((a) => !a.done).length;

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}>
      <SectionList
        sections={sections}
        keyExtractor={(a) => `${a.sessionId}_${a.id}`}
        stickySectionHeadersEnabled={false}
        refreshControl={<RefreshControl refreshing={loading && items.length > 0} onRefresh={load} tintColor={colors.textDim} />}
        contentContainerStyle={{ paddingBottom: 40 }}
        ListHeaderComponent={
          <View style={{ marginBottom: 6 }}>
            <View style={{ paddingHorizontal: 20, paddingTop: 12 }}>
              <T v="greet">{openCount} open across {new Set(items.map((a) => a.sessionId)).size} meetings</T>
              <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 2 }}>
                <T v="display" style={{ flex: 1 }}>Actions</T>
                {openCount > 0 && <RemindButton />}
              </View>
            </View>
            <Pills<F>
              style={{ marginTop: 20 }}
              value={f}
              onChange={setF}
              items={[
                { key: 'open', label: 'Open', count: openCount },
                { key: 'high', label: 'High priority' },
                { key: 'done', label: 'Done' },
              ]}
            />
          </View>
        }
        renderSectionHeader={({ section }) => (
          <Pressable onPress={() => router.push(`/meeting/${section.sessionId}?tab=actions`)} style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, marginTop: 22, marginBottom: 10, gap: 6 }}>
            <T v="h3" numberOfLines={1} style={{ flex: 1 }}>{section.title}</T>
            <T v="tiny">{timeAgo(section.createdAt)}</T>
            <Ionicons name="chevron-forward" size={14} color={colors.textMute} />
          </Pressable>
        )}
        renderItem={({ item: a, index }) => (
          <Appear i={index}>
          <Card onPress={() => toggle(a)} style={{ marginHorizontal: 20, marginBottom: 10, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
            <Pop trigger={a.done}><Ionicons name={a.done ? 'checkmark-circle' : 'ellipse-outline'} size={26} color={a.done ? colors.green : colors.textDim} /></Pop>
            <View style={{ flex: 1 }}>
              <T v="title" style={[{ fontSize: 15, lineHeight: 21 }, a.done && { textDecorationLine: 'line-through', color: colors.textMute }]}>{a.task}</T>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 }}>
                <Avatar name={a.owner} size={22} ring={false} color={SPEAKER_COLORS[owners.indexOf(a.owner) % SPEAKER_COLORS.length]} />
                <T v="tiny" style={{ fontSize: 12.5 }}>{a.owner}{a.due ? ` · due ${a.due}` : ''}</T>
              </View>
            </View>
            {!a.done && <PriorityTag p={a.priority} />}
          </Card>
          </Appear>
        )}
        ListEmptyComponent={
          loading ? undefined : (
            <Empty icon="checkmark-done-circle-outline" title={f === 'done' ? 'Nothing completed yet' : 'Inbox zero'} body="Action items Vinxa pulls out of your meetings show up here." />
          )
        }
      />
    </SafeAreaView>
  );
}
