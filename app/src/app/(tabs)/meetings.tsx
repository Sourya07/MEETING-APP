import React, { useMemo, useState } from 'react';
import { FlatList, RefreshControl, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Empty, IconButton, Pills, T } from '../../components/ui';
import { MeetingCard } from '../../components/MeetingCard';
import { Appear } from '../../components/motion';
import { colors, font, radius } from '../../lib/theme';
import { useMeetings } from '../../lib/useMeetings';
import { isThisWeek } from '../../lib/format';

type F = 'all' | 'week' | 'actions' | 'sales';

export default function Meetings() {
  const { meetings, loading, reload } = useMeetings();
  const [q, setQ] = useState('');
  const [f, setF] = useState<F>('all');

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return meetings.filter((m) => {
      if (f === 'week' && !isThisWeek(m.createdAt)) return false;
      if (f === 'actions' && !m.openActions) return false;
      if (f === 'sales' && !['sales', 'discovery'].includes(m.template)) return false;
      if (!needle) return true;
      return [m.title, m.tldr, ...(m.topics || [])].join(' ').toLowerCase().includes(needle);
    });
  }, [meetings, q, f]);

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}>
      <FlatList
        data={list}
        keyExtractor={(m) => m.id}
        renderItem={({ item, index }) => <Appear i={index}><MeetingCard m={item} /></Appear>}
        refreshControl={<RefreshControl refreshing={loading && meetings.length > 0} onRefresh={reload} tintColor={colors.textDim} />}
        contentContainerStyle={{ paddingBottom: 40 }}
        ListHeaderComponent={
          <View style={{ marginBottom: 18 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingTop: 12 }}>
              <View style={{ flex: 1 }}>
                <T v="greet">{meetings.length} recorded</T>
                <T v="display" style={{ marginTop: 2 }}>Library</T>
              </View>
              <IconButton name="folder-open-outline" onPress={() => router.push('/projects')} style={{ marginRight: 10 }} />
              <IconButton name="add" bg={colors.accent} onPress={() => router.push('/record')} />
            </View>
            <View style={{ marginHorizontal: 20, marginTop: 20, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.surface, borderRadius: radius.pill, paddingHorizontal: 18, height: 52, borderWidth: 1, borderColor: colors.border }}>
              <Ionicons name="search" size={18} color={colors.textMute} />
              <TextInput
                value={q}
                onChangeText={setQ}
                placeholder="Search titles, topics, summaries"
                placeholderTextColor={colors.textMute}
                style={{ flex: 1, color: colors.text, fontFamily: font.medium, fontSize: 15 }}
                returnKeyType="search"
              />
              {!!q && <Ionicons name="close-circle" size={18} color={colors.textMute} onPress={() => setQ('')} />}
            </View>
            <Pills<F>
              style={{ marginTop: 16 }}
              value={f}
              onChange={setF}
              items={[
                { key: 'all', label: 'All' },
                { key: 'week', label: 'This week' },
                { key: 'actions', label: 'Open actions' },
                { key: 'sales', label: 'Sales' },
              ]}
            />
          </View>
        }
        ListEmptyComponent={
          loading ? undefined : q || f !== 'all' ? (
            <Empty icon="search" title="Nothing matches" body="Try a different search or filter." />
          ) : (
            <Empty icon="albums-outline" title="Your library is empty" body="Every meeting you record lands here with its notes." action="Record a meeting" onAction={() => router.push('/record')} />
          )
        }
      />
    </SafeAreaView>
  );
}
