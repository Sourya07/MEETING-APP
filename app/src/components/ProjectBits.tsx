// Shared project UI: status labels, "new project" sheet, and a picker to move a meeting into a project.
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Button, T, tap } from './ui';
import { colors, font, radius } from '../lib/theme';
import { api, type ProjectSummary } from '../lib/api';

export const STATUS_UI = {
  on_track: { label: 'On track', color: colors.green },
  at_risk: { label: 'At risk', color: colors.amber },
  blocked: { label: 'Blocked', color: colors.pink },
  done: { label: 'Done', color: colors.accentBright },
} as const;

/** Pick (or create) the project a meeting belongs to. */
export function ProjectPicker({ visible, current, meetingId, onClose, onPick }: { visible: boolean; current?: string | null; meetingId: string; onClose: () => void; onPick: (projectId: string | null) => Promise<void> | void }) {
  const [items, setItems] = useState<ProjectSummary[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { if (visible) api.listProjects().then(setItems).catch(() => setItems([])); }, [visible]);
  const pick = async (id: string | null) => { tap(); setBusy(id || 'none'); try { await onPick(id); } finally { setBusy(null); } };
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={st_.backdrop} onPress={onClose} />
      <View style={[st_.sheet, { maxHeight: '75%' }]}>
        <T v="h2">Add to project</T>
        <T v="dim" style={{ marginTop: 4, marginBottom: 14 }}>Group this meeting with related ones to get a combined summary.</T>
        <ScrollView style={{ maxHeight: 380 }}>
          {!items ? <ActivityIndicator color={colors.textDim} /> : items.map((p) => (
            <Pressable key={p.id} onPress={() => pick(p.id)} style={[st_.row, current === p.id && { borderColor: colors.accent, backgroundColor: colors.accentSoft }]}>
              <Ionicons name="folder-open" size={20} color={colors.accentBright} />
              <View style={{ flex: 1 }}>
                <T v="title" numberOfLines={1}>{p.name}</T>
                <T v="tiny">{p.meetingCount} meeting{p.meetingCount === 1 ? '' : 's'}</T>
              </View>
              {busy === p.id ? <ActivityIndicator color={colors.textDim} /> : current === p.id ? <Ionicons name="checkmark-circle" size={22} color={colors.accentBright} /> : null}
            </Pressable>
          ))}
        </ScrollView>
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
          <Button kind="accent" icon="add" label="New project" onPress={() => { onClose(); router.push(`/projects/new?assign=${meetingId}`); }} style={{ flex: 1 }} />
          {!!current && <Button kind="ghost" label="Remove" loading={busy === 'none'} onPress={() => pick(null)} />}
        </View>
      </View>
    </Modal>
  );
}

const st_ = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)' },
  sheet: { backgroundColor: colors.bgElevated, padding: 22, paddingBottom: 36, borderTopLeftRadius: 28, borderTopRightRadius: 28 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: radius.md, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.surface, marginBottom: 8 },
});
