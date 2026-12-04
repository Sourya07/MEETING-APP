// Create a project – a full screen (not a popup) so the keyboard pushes the form up instead of covering it.
// ?assign=<meetingId> also moves that meeting into the new project and returns to it.
import React, { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack, useHardwareBackFallback } from '../../lib/nav';
import { Button, IconButton, T } from '../../components/ui';
import { colors, font, radius } from '../../lib/theme';
import { api } from '../../lib/api';

const NAME_MAX = 80;
const DESC_MAX = 400;

export default function NewProject() {
  const { assign } = useLocalSearchParams<{ assign?: string }>();
  useHardwareBackFallback(assign ? `/meeting/${assign}` : '/projects');
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const nameRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const descRef = useRef<React.ComponentRef<typeof TextInput>>(null);

  // focus after the screen transition finishes (autoFocus during the animation makes the keyboard jump)
  useEffect(() => { const t = setTimeout(() => nameRef.current?.focus(), 350); return () => clearTimeout(t); }, []);

  const create = async () => {
    const n = name.trim();
    if (!n || busy) return;
    setBusy(true); setErr(null);
    try {
      const p = await api.createProject({ name: n, description: desc.trim() });
      if (assign) {
        await api.setMeetingProject(assign, p.id);
        goBack(`/meeting/${assign}`);
      } else {
        router.replace(`/projects/${p.id}`);
      }
    } catch (e: any) {
      setErr(e?.message || 'Could not create the project – check the server connection.');
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingTop: 8 }}>
          <IconButton name="close" onPress={() => goBack(assign ? `/meeting/${assign}` : '/projects')} size={44} />
          <T v="h3" style={{ flex: 1 }}>New project</T>
        </View>

        <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
          <T v="dim" style={{ marginBottom: 22 }}>
            Group related meetings – e.g. "Acme renewal". Record meeting 1, meeting 2… inside it and get one combined summary, link and slides.
          </T>

          <T v="small" style={s.label}>Project name</T>
          <TextInput
            ref={nameRef}
            value={name}
            onChangeText={(t) => setName(t.slice(0, NAME_MAX))}
            placeholder="e.g. Acme renewal"
            placeholderTextColor={colors.textMute}
            style={s.input}
            maxLength={NAME_MAX}
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => descRef.current?.focus()}
            autoCapitalize="words"
          />

          <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 18 }}>
            <T v="small" style={[s.label, { flex: 1, marginBottom: 0 }]}>Description (optional)</T>
            <T v="tiny">{desc.length}/{DESC_MAX}</T>
          </View>
          <TextInput
            ref={descRef}
            value={desc}
            onChangeText={(t) => setDesc(t.slice(0, DESC_MAX))}
            placeholder="What is it about? Customer, goal, deadline…"
            placeholderTextColor={colors.textMute}
            style={[s.input, s.multiline]}
            maxLength={DESC_MAX}
            multiline
            textAlignVertical="top"
            scrollEnabled
          />

          {!!err && <T v="small" style={{ color: colors.red, marginTop: 12 }}>{err}</T>}
        </ScrollView>

        <View style={{ padding: 20, paddingTop: 8 }}>
          <Button label={assign ? 'Create & add meeting' : 'Create project'} icon="checkmark" kind="accent" loading={busy} disabled={!name.trim()} onPress={create} />
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  label: { marginBottom: 8, color: colors.textDim, fontFamily: font.semibold },
  input: {
    backgroundColor: colors.surface2, borderRadius: radius.md, minHeight: 54, paddingHorizontal: 16, paddingVertical: 14,
    color: colors.text, fontFamily: font.medium, fontSize: 16, borderWidth: 1, borderColor: colors.border,
  },
  multiline: { height: 140 },
});
