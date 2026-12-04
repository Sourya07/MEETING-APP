// Compliance report for one meeting: score, verdict, and per item covered / missed / violated with the
// exact transcript line as proof. Lets you run or re-run the check against any checklist.
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import Reanimated, { FadeInDown } from 'react-native-reanimated';
import { Button, T, tap } from './ui';
import { Appear, AnimatedBar, CountUp } from './motion';
import { colors, font, radius } from '../lib/theme';
import { api, type Checklist } from '../lib/api';
import type { ComplianceStatus, Session } from '../lib/types';

const STATUS: Record<ComplianceStatus, { label: string; icon: any; color: string; bg: string }> = {
  covered: { label: 'Covered', icon: 'checkmark-circle', color: colors.green, bg: colors.greenSoft },
  clear: { label: 'Not said', icon: 'checkmark-circle', color: colors.green, bg: colors.greenSoft },
  partial: { label: 'Partly', icon: 'remove-circle', color: colors.amber, bg: colors.amberSoft },
  missed: { label: 'Missed', icon: 'close-circle', color: colors.red, bg: colors.redSoft },
  violated: { label: 'Said it', icon: 'warning', color: colors.red, bg: colors.redSoft },
};
const VERDICT = {
  pass: { label: 'Compliant', color: colors.green, icon: 'shield-checkmark' },
  pass_with_notes: { label: 'Compliant, with notes', color: colors.amber, icon: 'shield-half' },
  needs_review: { label: 'Needs review: disclosures missed', color: colors.amber, icon: 'alert-circle' },
  fail: { label: 'Not compliant', color: colors.red, icon: 'warning' },
} as const;
const ORDER: ComplianceStatus[] = ['violated', 'missed', 'partial', 'covered', 'clear'];
const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

export function ComplianceTab({ session: s, onUpdate, onJump }: { session: Session; onUpdate: (s: Session) => void; onJump: () => void }) {
  const [lists, setLists] = useState<Checklist[] | null>(null);
  const [starting, setStarting] = useState(false);
  const c = s.compliance;

  useEffect(() => { api.checklists().then((r) => setLists(r.checklists)).catch(() => setLists([])); }, []);

  // poll while the server is checking
  useEffect(() => {
    if (c?.status !== 'checking') return;
    const t = setInterval(async () => {
      try {
        const x = await api.getSession(s.id);
        if (x.compliance?.status !== 'checking') {
          onUpdate(x);
          Haptics.notificationAsync(x.compliance?.verdict === 'fail' ? Haptics.NotificationFeedbackType.Warning : Haptics.NotificationFeedbackType.Success).catch(() => {});
        }
      } catch {}
    }, 2500);
    return () => clearInterval(t);
  }, [c?.status, s.id, onUpdate]);

  const run = (id: string) => {
    setStarting(true);
    api.runCompliance(s.id, id).then(onUpdate).catch((e) => Alert.alert('Could not check', e.message)).finally(() => setStarting(false));
  };
  const pick = () => {
    if (!lists?.length) return router.push('/checklists');
    Alert.alert('Check against', 'Which checklist?', [
      ...lists.map((l) => ({ text: l.name, onPress: () => run(l.id) })),
      { text: 'Manage checklists…', onPress: () => router.push('/checklists') },
      { text: 'Cancel', style: 'cancel' as const },
    ]);
  };

  if (!c || c.status === 'error') {
    return (
      <Appear i={0} style={st.empty}>
        <View style={st.emptyIcon}><Ionicons name="shield-checkmark" size={30} color={colors.accentBright} /></View>
        <T v="h3" style={{ textAlign: 'center' }}>Was everything said that had to be?</T>
        <T v="dim" style={{ textAlign: 'center' }}>
          Check this meeting against a compliance checklist, like the lock-in, charges and risks in an insurance sale. You'll see what was covered, what was missed, and the exact line as proof.
        </T>
        {c?.status === 'error' && <T v="small" style={{ color: colors.red, textAlign: 'center' }}>Last check failed: {c.error}</T>}
        {lists === null ? <ActivityIndicator color={colors.textDim} /> : (
          <Button label={lists.length ? 'Check compliance' : 'Create a checklist'} icon="shield-checkmark" kind="accent" loading={starting} onPress={pick} />
        )}
      </Appear>
    );
  }

  if (c.status === 'checking') {
    return (
      <Appear i={0} style={st.empty}>
        <ActivityIndicator color={colors.accentBright} size="large" />
        <T v="h3">Checking against “{c.name}”…</T>
        <T v="dim" style={{ textAlign: 'center' }}>Reading the whole transcript for every item. This takes a few seconds.</T>
      </Appear>
    );
  }

  const v = VERDICT[c.verdict || 'needs_review'];
  const items = [...(c.items || [])].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
  const barColor = (c.score ?? 0) >= 85 ? colors.green : (c.score ?? 0) >= 60 ? colors.amber : colors.red;

  return (
    <View style={{ gap: 14 }}>
      <Appear i={0}>
        <View style={[st.hero, { borderColor: v.color + '66' }]}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 6 }}>
            <CountUp value={c.score ?? 0} style={{ fontFamily: font.heavy, fontSize: 54, color: colors.white, lineHeight: 58 }} />
            <T style={{ fontFamily: font.bold, fontSize: 22, color: colors.textDim, marginBottom: 8 }}>%</T>
            <View style={{ flex: 1 }} />
            <T v="tiny" style={{ marginBottom: 10 }}>{c.name}</T>
          </View>
          <AnimatedBar pct={(c.score ?? 0) / 100} color={barColor} height={6} track={colors.surface3} style={{ marginTop: 8 }} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14 }}>
            <Ionicons name={v.icon} size={18} color={v.color} />
            <T style={{ color: v.color, fontFamily: font.bold, fontSize: 15 }}>{v.label}</T>
          </View>
          {!!c.summary && <T v="dim" style={{ marginTop: 8 }}>{c.summary}</T>}
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
            {!!c.counts?.violated && <Tag s="violated" n={c.counts.violated} />}
            {!!c.counts?.missed && <Tag s="missed" n={c.counts.missed} />}
            {!!c.counts?.partial && <Tag s="partial" n={c.counts.partial} />}
          </View>
        </View>
      </Appear>

      {items.map((it, i) => <Item key={it.id} i={i + 1} it={it} onJump={onJump} />)}

      <Appear i={items.length + 1} style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
        <Button small kind="ghost" icon="refresh" label="Re-check" loading={starting} onPress={() => run(c.checklistId)} style={{ flex: 1 }} />
        <Button small kind="ghost" icon="swap-horizontal" label="Other checklist" onPress={pick} style={{ flex: 1 }} />
      </Appear>
      <T v="tiny" style={{ textAlign: 'center' }}>AI review to help a human checker. Proof lines are the exact transcript.</T>
    </View>
  );
}

function Tag({ s, n }: { s: ComplianceStatus; n: number }) {
  const m = STATUS[s];
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: m.bg, paddingHorizontal: 10, paddingVertical: 5, borderRadius: radius.pill }}>
      <Ionicons name={m.icon} size={13} color={m.color} />
      <T style={{ color: m.color, fontFamily: font.bold, fontSize: 12 }}>{n} {s === 'violated' ? 'violation' + (n > 1 ? 's' : '') : m.label.toLowerCase()}</T>
    </View>
  );
}

function Item({ i, it, onJump }: { i: number; it: NonNullable<NonNullable<Session['compliance']>['items']>[number]; onJump: () => void }) {
  const [open, setOpen] = useState(it.status === 'violated' || it.status === 'missed');
  const m = STATUS[it.status];
  return (
    <Appear i={i}>
      <Pressable onPress={() => { tap(); setOpen((o) => !o); }} style={[st.item, { borderLeftColor: m.color }]}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
          <Ionicons name={m.icon} size={22} color={m.color} style={{ marginTop: 1 }} />
          <View style={{ flex: 1 }}>
            <T v="title" style={{ fontSize: 15, lineHeight: 21 }}>{it.kind === 'must_not' ? `Must not: ${it.text}` : it.text}</T>
            <T style={{ color: m.color, fontFamily: font.bold, fontSize: 12, marginTop: 3 }}>{m.label.toUpperCase()}</T>
          </View>
          <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMute} />
        </View>
        {open && (
          <Reanimated.View entering={FadeInDown.springify().damping(18)} style={{ marginTop: 10, gap: 8 }}>
            {!!it.note && <T v="small" style={{ color: colors.textDim, lineHeight: 19 }}>{it.note}</T>}
            {it.evidence.map((e) => (
              <Pressable key={e.lineId} onPress={onJump} style={st.proof}>
                <View style={{ flexDirection: 'row', gap: 8, marginBottom: 4 }}>
                  <T v="tiny" style={{ color: colors.accentBright, fontFamily: font.bold }}>{mmss(e.start)}</T>
                  <T v="tiny" style={{ fontFamily: font.semibold }}>{e.speaker}</T>
                </View>
                <T style={{ color: colors.text, fontSize: 14, lineHeight: 20, fontStyle: 'italic' }}>“{e.text}”</T>
                {!!e.translation && <T v="tiny" style={{ marginTop: 4, lineHeight: 16 }}>{e.translation}</T>}
              </Pressable>
            ))}
            {!it.evidence.length && (it.status === 'missed') && <T v="tiny">No line in the transcript covers this.</T>}
          </Reanimated.View>
        )}
      </Pressable>
    </Appear>
  );
}

const st = StyleSheet.create({
  empty: { alignItems: 'center', gap: 12, paddingVertical: 20, paddingHorizontal: 6 },
  emptyIcon: { width: 64, height: 64, borderRadius: 22, backgroundColor: colors.accentSoft, alignItems: 'center', justifyContent: 'center' },
  hero: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, padding: 18 },
  item: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, borderLeftWidth: 3, padding: 14 },
  proof: { backgroundColor: colors.bg, borderRadius: radius.sm, padding: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
});
