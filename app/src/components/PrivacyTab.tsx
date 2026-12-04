// Personal data in this meeting: what was detected (Aadhaar, card, OTP, phone…), already masked in the transcript,
// and Claude's judgement of each – whose data, who asked for it, and whether that was OK.
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import Reanimated, { FadeInDown } from 'react-native-reanimated';
import { Button, T, tap } from './ui';
import { Appear } from './motion';
import { colors, font, radius } from '../lib/theme';
import { api } from '../lib/api';
import type { PrivacyFinding, Session } from '../lib/types';

const LABEL: Record<string, string> = {
  aadhaar: 'Aadhaar number', card: 'Card number', cvv: 'CVV', otp: 'OTP', pin: 'PIN', password: 'Password',
  pan: 'PAN', bank_account: 'Bank account', ifsc: 'IFSC code', passport: 'Passport', phone: 'Phone number',
  email: 'Email', upi: 'UPI ID', dob: 'Date of birth', address: 'Home address', health: 'Health detail',
  financial: 'Financial detail', family: 'Family detail', other: 'Personal detail',
};
const VERDICT = {
  violation: { label: 'Violation', icon: 'warning', color: colors.red, bg: colors.redSoft },
  risky: { label: 'Risky', icon: 'alert-circle', color: colors.amber, bg: colors.amberSoft },
  ok: { label: 'OK', icon: 'checkmark-circle', color: colors.green, bg: colors.greenSoft },
} as const;
const RESULT = {
  violation: { title: 'Personal data was mishandled', icon: 'warning', color: colors.red },
  risky: { title: 'Sensitive data was shared', icon: 'alert-circle', color: colors.amber },
  clean: { title: 'No personal-data problems', icon: 'shield-checkmark', color: colors.green },
} as const;
const OWNER = { customer: 'Customer', employee: 'Employee', third_party: 'Someone else', unknown: 'Unknown' };
const BY = { asked_by_employee: 'asked for by the employee', volunteered: 'volunteered', unclear: '' };
const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

export function PrivacyTab({ session: s, onUpdate, onJump }: { session: Session; onUpdate: (s: Session) => void; onJump: () => void }) {
  const [starting, setStarting] = useState(false);
  const p = s.privacy;

  useEffect(() => {
    if (p?.status !== 'checking') return;
    const t = setInterval(async () => {
      try {
        const x = await api.getSession(s.id);
        if (x.privacy?.status !== 'checking') {
          onUpdate(x);
          Haptics.notificationAsync(x.privacy?.result === 'violation' ? Haptics.NotificationFeedbackType.Warning : Haptics.NotificationFeedbackType.Success).catch(() => {});
        }
      } catch {}
    }, 2500);
    return () => clearInterval(t);
  }, [p?.status, s.id, onUpdate]);

  const run = () => {
    setStarting(true);
    api.runPrivacy(s.id).then(onUpdate).catch((e) => Alert.alert('Could not check', e.message)).finally(() => setStarting(false));
  };

  if (!p || p.status === 'error') {
    return (
      <Appear i={0} style={st.empty}>
        <View style={st.emptyIcon}><Ionicons name="finger-print" size={30} color={colors.accentBright} /></View>
        <T v="h3" style={{ textAlign: 'center' }}>Was any personal data said?</T>
        <T v="dim" style={{ textAlign: 'center' }}>
          Vinxa masks Aadhaar, card, OTP, PAN, phone and bank numbers in every transcript, then checks who shared them and whether it was needed.
        </T>
        {p?.status === 'error' && <T v="small" style={{ color: colors.red, textAlign: 'center' }}>Last check failed: {p.error}</T>}
        <Button label="Check personal data" icon="finger-print" kind="accent" loading={starting} onPress={run} />
      </Appear>
    );
  }
  if (p.status === 'checking') {
    return (
      <Appear i={0} style={st.empty}>
        <ActivityIndicator color={colors.accentBright} size="large" />
        <T v="h3">Checking personal data…</T>
        <T v="dim" style={{ textAlign: 'center' }}>Numbers are already masked. Now judging who shared what, and why.</T>
      </Appear>
    );
  }

  const r = RESULT[p.result || 'clean'];
  const findings = p.findings || [];
  return (
    <View style={{ gap: 14 }}>
      <Appear i={0}>
        <View style={[st.hero, { borderColor: r.color + '66' }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Ionicons name={r.icon} size={26} color={r.color} />
            <T style={{ color: r.color, fontFamily: font.bold, fontSize: 17, flex: 1 }}>{r.title}</T>
          </View>
          {!!p.summary && <T v="dim" style={{ marginTop: 10 }}>{p.summary}</T>}
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
            {(['violation', 'risky', 'ok'] as const).map((k) => !!p.counts?.[k] && (
              <View key={k} style={[st.tag, { backgroundColor: VERDICT[k].bg }]}>
                <Ionicons name={VERDICT[k].icon} size={13} color={VERDICT[k].color} />
                <T style={{ color: VERDICT[k].color, fontFamily: font.bold, fontSize: 12 }}>{p.counts[k]} {VERDICT[k].label.toLowerCase()}</T>
              </View>
            ))}
          </View>
          {p.masking !== false && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 12 }}>
              <Ionicons name="eye-off-outline" size={14} color={colors.textDim} />
              <T v="tiny">Numbers are masked everywhere: transcript, notes, share links, Slack, PDF.</T>
            </View>
          )}
        </View>
      </Appear>

      {findings.length === 0 && <T v="dim" style={{ textAlign: 'center' }}>Nothing personal was detected in this meeting.</T>}
      {findings.map((f, i) => <Finding key={`${f.lineId}-${f.type}-${i}`} i={i + 1} f={f} onJump={onJump} />)}

      <Appear i={findings.length + 1}>
        <Button small kind="ghost" icon="refresh" label="Re-check" loading={starting} onPress={run} />
      </Appear>
      <T v="tiny" style={{ textAlign: 'center' }}>Detection uses checksums (Aadhaar, cards) and the AI only ever sees masked values.</T>
    </View>
  );
}

function Finding({ i, f, onJump }: { i: number; f: PrivacyFinding; onJump: () => void }) {
  const [open, setOpen] = useState(f.verdict === 'violation');
  const v = VERDICT[f.verdict] || VERDICT.risky;
  const who = [OWNER[f.owner] !== 'Unknown' ? `${OWNER[f.owner]}'s` : '', BY[f.initiatedBy]].filter(Boolean).join(' · ');
  return (
    <Appear i={i}>
      <Pressable onPress={() => { tap(); setOpen((o) => !o); }} style={[st.item, { borderLeftColor: v.color }]}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
          <Ionicons name={v.icon} size={22} color={v.color} style={{ marginTop: 1 }} />
          <View style={{ flex: 1 }}>
            <T v="title" style={{ fontSize: 15, lineHeight: 21 }}>
              {LABEL[f.type] || f.type}{f.requested ? ' asked for' : ''}{f.masked ? `  ${f.masked}` : ''}
            </T>
            <T style={{ color: v.color, fontFamily: font.bold, fontSize: 12, marginTop: 3 }}>
              {v.label.toUpperCase()}{who ? <T v="tiny">{`  ·  ${who}`}</T> : null}
            </T>
          </View>
          <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMute} />
        </View>
        {open && (
          <Reanimated.View entering={FadeInDown.springify().damping(18)} style={{ marginTop: 10, gap: 8 }}>
            {!!f.note && <T v="small" style={{ color: colors.textDim, lineHeight: 19 }}>{f.note}</T>}
            {!!f.line && (
              <Pressable onPress={onJump} style={st.proof}>
                <View style={{ flexDirection: 'row', gap: 8, marginBottom: 4 }}>
                  <T v="tiny" style={{ color: colors.accentBright, fontFamily: font.bold }}>{mmss(f.start || 0)}</T>
                  <T v="tiny" style={{ fontFamily: font.semibold }}>{f.speaker}</T>
                </View>
                <T style={{ color: colors.text, fontSize: 14, lineHeight: 20, fontStyle: 'italic' }}>“{f.line}”</T>
              </Pressable>
            )}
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
  tag: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 5, borderRadius: radius.pill },
  item: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, borderLeftWidth: 3, padding: 14 },
  proof: { backgroundColor: colors.bg, borderRadius: radius.sm, padding: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
});
