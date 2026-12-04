// Compliance checklists: what must (or must never) be said in a meeting. Start from a template, edit, save.
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { goBack } from '../lib/nav';
import Reanimated, { FadeInDown, LinearTransition, SlideInDown } from 'react-native-reanimated';
import { Button, Empty, IconButton, T, tap } from '../components/ui';
import { Appear, PressScale } from '../components/motion';
import { colors, font, radius } from '../lib/theme';
import { api, type Checklist, type ChecklistItem, type ChecklistTemplate } from '../lib/api';

type Draft = { id?: string; name: string; icon?: string; items: (Partial<ChecklistItem> & { key: string })[] };
let k = 0;
const key = () => `k${++k}`;

export default function Checklists() {
  const [list, setList] = useState<Checklist[] | null>(null);
  const [templates, setTemplates] = useState<ChecklistTemplate[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { const r = await api.checklists(); setList(r.checklists); setTemplates(r.templates); setErr(null); }
    catch (e: any) { setErr(e.message); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const open = (c?: Checklist | ChecklistTemplate) => {
    tap();
    if (!c) return setDraft({ name: '', items: [{ key: key(), text: '', kind: 'must' }] });
    setDraft({ id: 'id' in c ? c.id : undefined, name: c.name, icon: c.icon, items: c.items.map((it) => ({ ...it, key: key() })) });
  };

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={st.top}>
        <IconButton name="chevron-back" size={42} onPress={() => goBack()} />
        <View style={{ flex: 1 }}>
          <T v="h3">Compliance checklists</T>
          <T v="tiny">What must be said – scored after every call, with proof</T>
        </View>
        <IconButton name="add" size={42} bg={colors.white} color={colors.black} onPress={() => open()} />
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 60 }}>
        {err && <T v="small" style={{ color: colors.red }}>{err}</T>}
        {!list ? <ActivityIndicator color={colors.textDim} style={{ marginTop: 40 }} /> : (
          <>
            {list.length === 0 && <Empty icon="shield-checkmark-outline" title="No checklists yet" body="Start from a template below, then edit it to your own policy." />}
            {list.map((c, i) => (
              <Appear key={c.id} i={i}>
                <PressScale onPress={() => open(c)} scaleTo={0.97} style={st.card}>
                  <View style={st.icon}><Ionicons name={(c.icon as any) || 'shield-checkmark'} size={20} color={colors.accentBright} /></View>
                  <View style={{ flex: 1 }}>
                    <T v="title">{c.name}</T>
                    <T v="tiny">{c.items.filter((x) => x.kind === 'must').length} must say · {c.items.filter((x) => x.kind === 'must_not').length} must not say</T>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={colors.textMute} />
                </PressScale>
              </Appear>
            ))}
            <T v="eyebrow" style={{ color: colors.textMute, marginTop: 16 }}>Start from a template</T>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              {templates.map((t, i) => (
                <Appear key={t.key} i={i + list.length} style={{ width: '48%' }}>
                  <PressScale onPress={() => open(t)} scaleTo={0.95} style={st.tpl}>
                    <Ionicons name={t.icon as any} size={22} color={colors.white} />
                    <T v="title" style={{ fontSize: 15 }}>{t.name}</T>
                    <T v="tiny">{t.items.length} items</T>
                  </PressScale>
                </Appear>
              ))}
            </View>
            <T v="tiny" style={{ marginTop: 6, lineHeight: 16 }}>Templates are a starting point, not legal advice. Edit them to match your company's rules.</T>
          </>
        )}
      </ScrollView>
      {draft && <Editor draft={draft} onClose={() => setDraft(null)} onSaved={() => { setDraft(null); load(); }} />}
    </SafeAreaView>
  );
}

function Editor({ draft: init, onClose, onSaved }: { draft: Draft; onClose: () => void; onSaved: () => void }) {
  const insets = useSafeAreaInsets();
  const [d, setD] = useState<Draft>(init);
  const [busy, setBusy] = useState(false);
  const setItem = (key: string, patch: Partial<ChecklistItem>) => setD((x) => ({ ...x, items: x.items.map((it) => (it.key === key ? { ...it, ...patch } : it)) }));
  const save = async () => {
    setBusy(true);
    try {
      await api.saveChecklist({ id: d.id, name: d.name, icon: d.icon, items: d.items.filter((it) => it.text?.trim()).map(({ key: _k, ...it }) => it) });
      onSaved();
    } catch (e: any) { Alert.alert('Could not save', e.message); }
    setBusy(false);
  };
  const remove = () => Alert.alert('Delete checklist?', d.name, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Delete', style: 'destructive', onPress: async () => { await api.deleteChecklist(d.id!); onSaved(); } },
  ]);

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={st.backdrop} onPress={onClose} />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ maxHeight: '92%' }}>
        <Reanimated.View entering={SlideInDown.springify().damping(19).stiffness(170)} style={[st.sheet, { paddingBottom: insets.bottom + 14 }]}>
          <View style={st.grabber} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 }}>
            <T v="h2" style={{ flex: 1 }}>{d.id ? 'Edit checklist' : 'New checklist'}</T>
            {d.id && <IconButton name="trash-outline" size={38} onPress={remove} />}
          </View>
          <TextInput value={d.name} onChangeText={(v) => setD((x) => ({ ...x, name: v }))} placeholder="Name, e.g. ULIP sales call" placeholderTextColor={colors.textMute} style={[st.field, { fontFamily: font.bold, fontSize: 16 }]} />
          <ScrollView style={{ marginTop: 12 }} keyboardShouldPersistTaps="handled">
            {d.items.map((it) => {
              const bad = it.kind === 'must_not';
              return (
                <Reanimated.View key={it.key} layout={LinearTransition.springify().damping(18)} entering={FadeInDown} style={st.item}>
                  <Pressable onPress={() => { tap(); setItem(it.key, { kind: bad ? 'must' : 'must_not' }); }} style={[st.kind, { backgroundColor: bad ? colors.redSoft : colors.greenSoft }]}>
                    <Ionicons name={bad ? 'close-circle' : 'checkmark-circle'} size={14} color={bad ? colors.red : colors.green} />
                    <T style={{ color: bad ? colors.red : colors.green, fontFamily: font.bold, fontSize: 11 }}>{bad ? 'MUST NOT' : 'MUST'}</T>
                  </Pressable>
                  <View style={{ flex: 1, gap: 4 }}>
                    <TextInput value={it.text} onChangeText={(v) => setItem(it.key, { text: v })} multiline placeholder={bad ? 'e.g. Promised guaranteed returns' : 'e.g. Lock-in period explained'} placeholderTextColor={colors.textMute} style={st.itemText} />
                    <TextInput value={it.hint} onChangeText={(v) => setItem(it.key, { hint: v })} placeholder="Hint (optional): what counts" placeholderTextColor={colors.textMute} style={st.hint} />
                  </View>
                  <Pressable hitSlop={8} onPress={() => { tap(); setD((x) => ({ ...x, items: x.items.filter((y) => y.key !== it.key) })); }}>
                    <Ionicons name="remove-circle-outline" size={20} color={colors.textMute} />
                  </Pressable>
                </Reanimated.View>
              );
            })}
            <Button small kind="ghost" icon="add" label="Add item" style={{ marginTop: 8 }} onPress={() => setD((x) => ({ ...x, items: [...x.items, { key: key(), text: '', kind: 'must' }] }))} />
          </ScrollView>
          <T v="tiny" style={{ marginTop: 10 }}>Tap MUST / MUST NOT to switch. "Must not" catches things like promising guaranteed returns.</T>
          <Button label="Save checklist" kind="accent" icon="checkmark" loading={busy} disabled={!d.name.trim() || !d.items.some((x) => x.text?.trim())} onPress={save} style={{ marginTop: 12 }} />
        </Reanimated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const st = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, padding: 14 },
  icon: { width: 42, height: 42, borderRadius: 14, backgroundColor: colors.accentSoft, alignItems: 'center', justifyContent: 'center' },
  tpl: { backgroundColor: colors.surface2, borderRadius: radius.lg, padding: 16, gap: 6, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.6)' },
  sheet: { backgroundColor: colors.bgElevated, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, paddingHorizontal: 18, paddingTop: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  grabber: { width: 44, height: 5, borderRadius: 3, backgroundColor: colors.surface3, alignSelf: 'center', marginBottom: 14 },
  field: { backgroundColor: colors.surface2, borderRadius: radius.md, height: 50, paddingHorizontal: 14, color: colors.text, fontFamily: font.medium, fontSize: 15 },
  item: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  kind: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 5, borderRadius: radius.pill, marginTop: 4, width: 86, justifyContent: 'center' },
  itemText: { color: colors.text, fontFamily: font.semibold, fontSize: 14.5, padding: 0 },
  hint: { color: colors.textDim, fontFamily: font.regular, fontSize: 12.5, padding: 0 },
});
