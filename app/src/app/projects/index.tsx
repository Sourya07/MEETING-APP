// Projects: group related meetings (meeting 1, meeting 2, …) and get one combined summary + share link + slides.
import React, { useCallback, useState } from 'react';
import { FlatList, Modal, Pressable, RefreshControl, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { goBack, useHardwareBackFallback } from '../../lib/nav';
import { Button, Card, Empty, IconButton, T } from '../../components/ui';
import { Appear } from '../../components/motion';
import { colors, font, radius } from '../../lib/theme';
import { fmtDate } from '../../lib/format';
import { api, type ProjectSummary } from '../../lib/api';
import { STATUS_UI } from '../../components/ProjectBits';



export default function Projects() {
  useHardwareBackFallback('/(tabs)/meetings');
  const [items, setItems] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try { setItems(await api.listProjects()); setErr(null); } catch (e: any) { setErr(e?.message || 'Could not load projects'); }
    setLoading(false);
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}>
      <FlatList
        data={items}
        keyExtractor={(p) => p.id}
        refreshControl={<RefreshControl refreshing={loading && items.length > 0} onRefresh={load} tintColor={colors.textDim} />}
        contentContainerStyle={{ paddingBottom: 40 }}
        ListHeaderComponent={
          <View style={{ paddingHorizontal: 20, paddingTop: 8, marginBottom: 16 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <IconButton name="chevron-back" onPress={() => goBack('/(tabs)/meetings')} size={44} />
              <View style={{ flex: 1 }}>
                <T v="greet">Related meetings, one story</T>
                <T v="h1">Projects</T>
              </View>
              <IconButton name="add" onPress={() => router.push('/projects/new')} size={48} bg={colors.accent} color="#fff" />
            </View>
            {!!err && <T v="small" style={{ color: colors.red, marginTop: 10 }}>{err}</T>}
          </View>
        }
        renderItem={({ item, index }) => {
          const st = item.status ? STATUS_UI[item.status] : null;
          return (
            <Appear i={index}>
              <Card style={{ marginHorizontal: 20, marginBottom: 12, gap: 8 }} onPress={() => router.push(`/projects/${item.id}`)}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <View style={st_.icon}><Ionicons name="folder-open" size={20} color={colors.accentBright} /></View>
                  <View style={{ flex: 1 }}>
                    <T v="h3" numberOfLines={1}>{item.name}</T>
                    <T v="tiny" style={{ marginTop: 2 }}>
                      {item.meetingCount} meeting{item.meetingCount === 1 ? '' : 's'}
                      {item.openActions ? ` · ${item.openActions} open action${item.openActions === 1 ? '' : 's'}` : ''}
                      {item.lastMeetingAt ? ` · last ${fmtDate(item.lastMeetingAt)}` : ''}
                    </T>
                  </View>
                  {st && <View style={[st_.badge, { backgroundColor: st.color + '22' }]}><T style={{ color: st.color, fontFamily: font.bold, fontSize: 12 }}>{st.label}</T></View>}
                </View>
                {!!item.description && <T v="dim" numberOfLines={2}>{item.description}</T>}
              </Card>
            </Appear>
          );
        }}
        ListEmptyComponent={!loading ? (
          <Empty icon="folder-open-outline" title="No projects yet" body="Create a project, then record meeting 1, meeting 2… inside it to get one combined summary you can share." action="New project" onAction={() => router.push('/projects/new')} />
        ) : undefined}
      />
    </SafeAreaView>
  );
}

const st_ = StyleSheet.create({
  icon: { width: 40, height: 40, borderRadius: 14, backgroundColor: colors.accentSoft, alignItems: 'center', justifyContent: 'center' },
  badge: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)' },
  sheet: { backgroundColor: colors.bgElevated, padding: 22, paddingBottom: 36, borderTopLeftRadius: 28, borderTopRightRadius: 28 },
  input: { backgroundColor: colors.surface2, borderRadius: radius.md, height: 52, paddingHorizontal: 16, color: colors.text, fontFamily: font.medium, fontSize: 16, marginBottom: 12 },
});
