import { shareDeck } from '../lib/deck';
import { router } from 'expo-router';
import React, { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { T, Button, tap, type IconName } from './ui';
import { colors, font, radius } from '../lib/theme';
import { copyLink, emailFollowUp, shareLink, shareMessage, sharePdf } from '../lib/share';
import { api } from '../lib/api';
import { isNetworkError, queueCrm } from '../lib/storage';
import { Appear } from './motion';
import Reanimated, { SlideInDown } from 'react-native-reanimated';
import type { Session } from '../lib/types';

type Props = { session: Session; visible: boolean; onClose: () => void; onUpdated?: (s: Session) => void };

export function ShareSheet({ session, visible, onClose, onUpdated }: Props) {
  const insets = useSafeAreaInsets();
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [crmOpen, setCrmOpen] = useState(false);
  const [customer, setCustomer] = useState(session.crm?.customer || '');

  const run = async (key: string, fn: () => Promise<unknown>, keepOpen = false) => {
    try {
      setBusy(key);
      await fn();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setDone(key);
      setTimeout(() => setDone(null), 1600);
      if (!keepOpen) onClose();
    } catch (e: any) {
      if (e?.message && !/cancel/i.test(e.message)) alert(e.message);
    } finally {
      setBusy(null);
    }
  };

  const rows: { key: string; icon: IconName; label: string; sub: string; color: string; onPress: () => void }[] = [
    { key: 'team', icon: 'people', label: 'Announce to team', sub: 'Slack, Discord, Teams, email · track who confirmed', color: colors.accentBright, onPress: () => { tap(); onClose(); router.push(`/team/${session.id}`); } },
    { key: 'link', icon: 'link', label: 'Share link', sub: 'Anyone with the link can read the notes', color: colors.text, onPress: () => run('link', () => shareLink(session)) },
    { key: 'copy', icon: 'copy-outline', label: done === 'copy' ? 'Copied!' : 'Copy link', sub: session.shareUrl.replace(/^https?:\/\//, ''), color: colors.text, onPress: () => run('copy', () => copyLink(session), true) },
    { key: 'pdf', icon: 'document-text', label: 'Export PDF', sub: 'Summary, actions & full transcript', color: colors.text, onPress: () => run('pdf', () => sharePdf(session)) },
    { key: 'slides', icon: 'easel', label: 'Editable slides (.pptx)', sub: 'Open in PowerPoint, Google Slides or Keynote', color: colors.text, onPress: () => run('slides', () => shareDeck('sessions', session.id, session.notes?.title || session.title)) },
    { key: 'msg', icon: 'chatbubble-ellipses', label: 'Send as message', sub: 'WhatsApp, iMessage, Slack, SMS…', color: colors.text, onPress: () => run('msg', () => shareMessage(session)) },
    { key: 'email', icon: 'mail', label: 'Email follow-up', sub: session.notes?.followUpEmail.subject || 'Draft written for you', color: colors.text, onPress: () => run('email', () => emailFollowUp(session)) },
    {
      key: 'crm', icon: 'cloud-upload',
      label: !session.crm ? 'Send to Vinxa CRM' : session.crm.status === 'queued' ? `Queued for ${session.crm.customer}` : session.crm.status === 'delivered' ? `Sent to ${session.crm.customer}` : `Saved for ${session.crm.customer}`,
      sub: !session.crm ? 'Attach the summary to a customer record' : session.crm.status === 'queued' ? 'Sends automatically when you’re back online' : 'Tap to send again',
      color: colors.text, onPress: () => { tap(); setCrmOpen(true); },
    },
  ];

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={s.backdrop} onPress={onClose} />
      <KeyboardAvoidingView behavior="padding">
        <Reanimated.View entering={SlideInDown.springify().damping(19).stiffness(170)} style={[s.sheet, { paddingBottom: insets.bottom + 16 }]}>
          <View style={s.grabber} />
          {!crmOpen ? (
            <>
              <T v="h2" style={{ marginBottom: 4 }}>Share notes</T>
              <T v="small" style={{ marginBottom: 18 }} numberOfLines={1}>{session.notes?.title || session.title}</T>
              {rows.map((r, i) => (
                <Appear key={r.key} i={i} delay={120}><Pressable onPress={r.onPress} style={({ pressed }) => [s.row, pressed && { backgroundColor: colors.surface2 }]}>
                  <View style={[s.rowIcon, { backgroundColor: r.color + '22' }]}>
                    {busy === r.key ? <ActivityIndicator color={r.color} /> : <Ionicons name={done === r.key ? 'checkmark' : r.icon} size={21} color={r.color} />}
                  </View>
                  <View style={{ flex: 1 }}>
                    <T v="title">{r.label}</T>
                    <T v="tiny" numberOfLines={1} style={{ fontSize: 12.5, marginTop: 2 }}>{r.sub}</T>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={colors.textMute} />
                </Pressable></Appear>
              ))}
            </>
          ) : (
            <>
              <Pressable onPress={() => setCrmOpen(false)} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 12 }}>
                <Ionicons name="chevron-back" size={18} color={colors.textDim} />
                <T v="small">Back</T>
              </Pressable>
              <T v="h2">Send to Vinxa</T>
              <T v="dim" style={{ marginTop: 6, marginBottom: 18 }}>The summary, decisions and action items land next to the customer record.</T>
              <TextInput
                value={customer}
                onChangeText={setCustomer}
                placeholder="Customer or account name"
                placeholderTextColor={colors.textMute}
                style={s.input}
                autoFocus
              />
              <Button
                label="Send summary"
                icon="send"
                kind="accent"
                loading={busy === 'crm'}
                disabled={!customer.trim()}
                style={{ marginTop: 14 }}
                onPress={() =>
                  run('crm', async () => {
                    const name = customer.trim();
                    try {
                      const r = await api.sendToCrm(session.id, name);
                      onUpdated?.({ ...session, crm: r.crm });
                      if (!r.delivered) alert(`Saved on the Vinxa server for ${name}. (No Vinxa CRM address is set on the server yet, so it wasn't forwarded.)`);
                    } catch (e: any) {
                      if (!isNetworkError(e)) throw e;
                      // offline: queue it – it's sent automatically when the network returns
                      await queueCrm(session.id, name);
                      onUpdated?.({ ...session, crm: { customer: name, sentAt: new Date().toISOString(), status: 'queued' } });
                      alert(`You're offline – the summary for ${name} will be sent to Vinxa as soon as you're back online.`);
                    }
                    setCrmOpen(false);
                  })
                }
              />
            </>
          )}
        </Reanimated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.6)' },
  sheet: { backgroundColor: colors.bgElevated, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, paddingHorizontal: 20, paddingTop: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  grabber: { width: 44, height: 5, borderRadius: 3, backgroundColor: colors.surface3, alignSelf: 'center', marginBottom: 18 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 11, paddingHorizontal: 8, borderRadius: radius.md, marginHorizontal: -8 },
  rowIcon: { width: 46, height: 46, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  input: { backgroundColor: colors.surface2, borderRadius: radius.md, height: 54, paddingHorizontal: 16, color: colors.text, fontFamily: font.medium, fontSize: 16 },
});
