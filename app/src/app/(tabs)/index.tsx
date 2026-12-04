import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { Avatar, Button, Card, Empty, GlyphBadge, HeroCard, Pills, PriorityTag, SectionHeader, T, tap } from '../../components/ui';
import { MeetingCard } from '../../components/MeetingCard';
import { Appear, Breathe, CountUp, PulseRings } from '../../components/motion';
import { colors, font } from '../../lib/theme';
import { useMeetings } from '../../lib/useMeetings';
import { TEMPLATES } from '../../lib/templates';
import { getProfile } from '../../lib/storage';
import { greeting, isThisWeek } from '../../lib/format';
import { api } from '../../lib/api';
import type { GlobalAction } from '../../lib/types';

type Tab = 'recent' | 'actions' | 'week' | 'shared';

export default function Home() {
  const { meetings, loading, offline, reload } = useMeetings();
  const [tab, setTab] = useState<Tab>('recent');
  const [name, setName] = useState('');
  const [actions, setActions] = useState<GlobalAction[]>([]);

  useFocusEffect(
    useCallback(() => {
      getProfile().then((p) => setName(p.name));
      api.listActions().then(setActions).catch(() => {});
    }, []),
  );

  const minutes = useMemo(() => Math.round(meetings.reduce((a, m) => a + (m.durationMs || 0), 0) / 60000), [meetings]);
  const openActions = actions.filter((a) => !a.done);
  const list = useMemo(() => {
    if (tab === 'week') return meetings.filter((m) => isThisWeek(m.createdAt));
    if (tab === 'shared') return meetings.filter((m) => m.status === 'ready');
    return meetings;
  }, [meetings, tab]);

  const record = (template = 'general') => router.push({ pathname: '/record', params: { template } });

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView
        contentContainerStyle={{ paddingBottom: 40 }}
        refreshControl={<RefreshControl refreshing={loading && meetings.length > 0} onRefresh={reload} tintColor={colors.textDim} />}
        showsVerticalScrollIndicator={false}
      >
        {/* ---------- header (Bliz-style) */}
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingTop: 12 }}>
          <View style={{ flex: 1, paddingRight: 8 }}>
            <T v="greet" numberOfLines={1}>{name ? `${greeting()}, ${name.split(' ')[0]}` : 'Welcome to Vinxa'}</T>
            <T v="display" style={{ marginTop: 2, fontSize: 38 }} numberOfLines={1} adjustsFontSizeToFit>Today</T>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Pressable
              onPress={() => { tap(); record(); }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.bg, borderWidth: 1.5, borderColor: colors.surface3, borderRadius: 999, paddingLeft: 7, paddingRight: 5, height: 46 }}
            >
              <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: colors.gold, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name="time" size={16} color="#6B4A00" />
              </View>
              <CountUp value={minutes} suffix="m" style={{ color: colors.text, fontFamily: font.bold, fontSize: 16 }} />
              <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name="add" size={20} color="#fff" />
              </View>
            </Pressable>
            <Pressable onPress={() => router.push('/me')}>
              <Avatar name={name || 'V'} size={50} />
            </Pressable>
          </View>
        </View>

        {/* ---------- Vinxa assistant: chat over every meeting */}
        <Pressable onPress={() => { tap(); router.push('/assistant'); }} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 20, marginTop: 16, backgroundColor: colors.surface, borderRadius: 999, borderWidth: 1, borderColor: colors.accent + '55', paddingVertical: 12, paddingHorizontal: 16 }}>
          <Ionicons name="sparkles" size={18} color={colors.accentBright} />
          <T v="title" style={{ flex: 1, fontSize: 15, color: colors.textDim }} numberOfLines={1}>Ask Vinxa about any meeting…</T>
          <Ionicons name="mic" size={18} color={colors.textMute} />
        </Pressable>

        {/* ---------- quick start row */}
        <Appear i={0}>
        <T v="h3" style={{ fontSize: 20, paddingHorizontal: 20, marginTop: 26, marginBottom: 14 }}>Quick start</T>
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, gap: 18 }}>
          <Pressable onPress={() => { tap(); record(); }} style={{ alignItems: 'center' }}>
            <View style={{ alignItems: 'center', justifyContent: 'center' }}>
              <PulseRings active size={92} rings={2} color="rgba(255,90,122,0.55)" />
              <Breathe to={1.04} duration={1800}><Avatar size={92} icon="mic" color="#FF5A7A" /></Breathe>
              <View style={{ position: 'absolute', right: 0, bottom: 4, width: 30, height: 30, borderRadius: 15, backgroundColor: colors.accent, borderWidth: 3, borderColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name="add" size={18} color="#fff" />
              </View>
            </View>
            <T v="small" style={{ marginTop: 8 }}>Record</T>
          </Pressable>
          <View style={{ flex: 1 }}>
            <T v="h3">{openActions.length ? `${openActions.length} open action${openActions.length > 1 ? 's' : ''}` : 'Ready when you are'}</T>
            <T v="dim" style={{ marginTop: 4, fontSize: 14.5 }}>
              {openActions.length
                ? `Next up: ${openActions[0].task}`
                : 'Tap record as you walk out of the meeting. Notes are ready before you reach the car.'}
            </T>
          </View>
        </View>
        </Appear>

        {/* ---------- filter pills */}
        <Appear i={1}>
        <Pills<Tab>
          style={{ marginTop: 26 }}
          value={tab}
          onChange={setTab}
          items={[
            { key: 'recent', label: 'For you' },
            { key: 'actions', label: 'Actions', count: openActions.length },
            { key: 'week', label: 'This week' },
            { key: 'shared', label: 'Ready to share' },
          ]}
        />
        </Appear>

        {/* ---------- hero */}
        <Appear i={2}>
        <HeroCard style={{ marginHorizontal: 20, marginTop: 22 }}>
          <GlyphBadge name="pulse" />
          <T v="eyebrow" style={{ marginTop: 22 }}>The meeting fits in your pocket</T>
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', marginTop: 6, gap: 12 }}>
            <View style={{ flex: 1 }}>
              <T v="h1" style={{ fontSize: 28 }}>Record a meeting</T>
              <T style={{ color: 'rgba(255,255,255,0.78)', marginTop: 6, fontSize: 15 }} numberOfLines={2}>
                Live transcript, speakers, recap & action items.
              </T>
            </View>
            <Breathe to={1.035} duration={1500}>
              <Button label="Start" onPress={() => record()} style={{ paddingHorizontal: 30, height: 58 }} />
            </Breathe>
          </View>
        </HeroCard>
        </Appear>

        {offline && (
          <Card style={{ marginHorizontal: 20, marginTop: 14, flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.amberSoft, borderColor: 'transparent' }}>
            <Ionicons name="cloud-offline-outline" size={20} color={colors.amber} />
            <T v="small" style={{ color: colors.amber, flex: 1 }}>Offline – showing notes saved on this phone. Recordings sync when you're back online.</T>
          </Card>
        )}

        {/* ---------- templates */}
        <SectionHeader title="Start with a template" />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 20, gap: 12 }}>
          {TEMPLATES.slice(0, 5).map((t, i) => (
            <Appear key={t.id} i={i} delay={250}>
            <Card onPress={() => record(t.id)} style={{ width: 132, padding: 14, gap: 18 }}>
              <View style={{ width: 40, height: 40, borderRadius: 14, backgroundColor: t.color + '26', alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name={t.icon as any} size={20} color={t.color} />
              </View>
              <View>
                <T v="title">{t.label}</T>
                <T v="tiny" style={{ marginTop: 2 }}>Tap to record</T>
              </View>
            </Card>
            </Appear>
          ))}
        </ScrollView>

        {/* ---------- list */}
        <SectionHeader title={tab === 'actions' ? 'Open action items' : 'Recent meetings'} action={tab === 'actions' ? 'See all' : 'Library'} onAction={() => router.push(tab === 'actions' ? '/actions' : '/meetings')} />
        {tab === 'actions' ? (
          openActions.length ? (
            openActions.slice(0, 6).map((a, i) => (
              <Appear key={`${a.sessionId}_${a.id}`} i={i}>
              <Card onPress={() => router.push(`/meeting/${a.sessionId}?tab=actions`)} style={{ marginHorizontal: 20, marginBottom: 10, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <Ionicons name="ellipse-outline" size={22} color={colors.textDim} />
                <View style={{ flex: 1 }}>
                  <T v="title" numberOfLines={2} style={{ fontSize: 15 }}>{a.task}</T>
                  <T v="tiny" style={{ marginTop: 3, fontSize: 12 }} numberOfLines={1}>{a.owner}{a.due ? ` · ${a.due}` : ''} · {a.sessionTitle}</T>
                </View>
                <PriorityTag p={a.priority} />
              </Card>
              </Appear>
            ))
          ) : (
            <Empty icon="checkmark-done" title="All clear" body="Action items from your meetings show up here." />
          )
        ) : list.length ? (
          list.slice(0, 8).map((m, i) => <Appear key={`${tab}_${m.id}`} i={i} delay={120}><MeetingCard m={m} /></Appear>)
        ) : !loading ? (
          <Empty icon="mic-outline" title="No meetings yet" body="Your recorded meetings and their notes will live here." action="Record your first" onAction={() => record()} />
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
