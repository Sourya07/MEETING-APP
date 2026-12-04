import React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { Card, T } from './ui';
import { colors, font } from '../lib/theme';
import { fmtDuration, timeAgo } from '../lib/format';
import { templateById } from '../lib/templates';
import type { SessionSummary } from '../lib/types';

export function MeetingCard({ m }: { m: SessionSummary }) {
  const tpl = templateById(m.template);
  const processing = m.status === 'processing' || m.status === 'recording';
  return (
    <Card
      onPress={() => (m.pendingSync && !m.hasDraft ? undefined : router.push(`/meeting/${m.id}`))}
      style={{ marginHorizontal: 20, marginBottom: 12, flexDirection: 'row', gap: 14, alignItems: 'flex-start' }}
    >
      <LinearGradient colors={[colors.surface3, colors.surface2]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ width: 52, height: 52, borderRadius: 18, alignItems: 'center', justifyContent: 'center' }}>
        <Ionicons name={m.pendingSync ? 'cloud-upload-outline' : (tpl.icon as any)} size={22} color="#fff" />
      </LinearGradient>
      <View style={{ flex: 1, gap: 4 }}>
        <T v="title" numberOfLines={1}>{m.title}</T>
        {!!m.tldr && <T v="small" numberOfLines={2} style={{ lineHeight: 18 }}>{m.tldr}</T>}
        {m.pendingSync && <T v="small" style={{ color: colors.amber }}>{m.hasDraft ? 'Offline draft · full notes when you’re back online' : 'Waiting for network · will sync automatically'}</T>}
        {processing && !m.pendingSync && <T v="small" style={{ color: colors.accentBright }}>Writing notes…</T>}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 6, flexWrap: 'wrap' }}>
          <Meta icon="time-outline" text={timeAgo(m.createdAt)} />
          <Meta icon="hourglass-outline" text={fmtDuration(m.durationMs)} />
          {m.speakerCount > 0 && <Meta icon="people-outline" text={`${m.speakerCount}`} />}
          {m.openActions > 0 && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: colors.accentSoft, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 }}>
              <Ionicons name="checkbox-outline" size={12} color={colors.accentBright} />
              <T v="tiny" style={{ color: colors.accentBright, fontFamily: font.bold }}>{m.openActions} open</T>
            </View>
          )}
        </View>
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.textMute} style={{ marginTop: 16 }} />
    </Card>
  );
}

function Meta({ icon, text }: { icon: any; text: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      <Ionicons name={icon} size={13} color={colors.textMute} />
      <T v="tiny" style={{ fontSize: 12 }}>{text}</T>
    </View>
  );
}
