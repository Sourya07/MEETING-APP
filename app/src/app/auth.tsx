// Sign in / create account. Black-and-white, X-style. Every meeting you record is stored under your account ID.
import React, { useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Pressable, ScrollView, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Button, Pills, T } from '../components/ui';
import { Appear } from '../components/motion';
import { colors, font, radius } from '../lib/theme';
import { api, getApiBase, setApiBase } from '../lib/api';
import { setAuth } from '../lib/auth';
import { getProfile, saveProfile } from '../lib/storage';

type Mode = 'signin' | 'register';

export default function AuthScreen() {
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [server, setServer] = useState('');
  const [editServer, setEditServer] = useState(false);
  useEffect(() => { getApiBase().then(setServer); }, []);

  const submit = async () => {
    setErr(null);
    setBusy(true);
    try {
      const out = mode === 'register'
        ? await api.register({ email: email.trim(), password, name: name.trim() })
        : await api.login({ email: email.trim(), password });
      await setAuth({ token: out.token, user: out.user });
      const p = await getProfile();
      if (!p.name) await saveProfile({ ...p, name: out.user.name });
      if (out.adopted) Alert.alert('Welcome to Vinxa', `${out.adopted} meeting${out.adopted > 1 ? 's' : ''} recorded before accounts existed now belong to you.`);
      router.replace(p.languages ? '/' : '/onboarding');
    } catch (e: any) {
      setErr(e?.message || 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const ok = /\S+@\S+\.\S+/.test(email) && password.length >= 6;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <ScrollView contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 24, paddingTop: 36, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
          <Appear i={0}>
            <View style={{ width: 56, height: 56, borderRadius: 16, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name="mic" size={30} color={colors.black} />
            </View>
            <T style={{ fontFamily: font.heavy, fontSize: 44, letterSpacing: -1.5, color: colors.text, marginTop: 26, lineHeight: 50 }}>
              {mode === 'register' ? 'Create your\naccount' : 'Sign in to\nVinxa'}
            </T>
            <T v="dim" style={{ marginTop: 10 }}>The meeting fits in your pocket.</T>
          </Appear>

          <Appear i={1} style={{ marginTop: 28 }}>
            <Pills<Mode> style={{ paddingHorizontal: 0 }} value={mode} onChange={(m) => { setMode(m); setErr(null); }} items={[{ key: 'signin', label: 'Sign in' }, { key: 'register', label: 'Create account' }]} />
          </Appear>

          <Appear i={2} style={{ marginTop: 22, gap: 12 }}>
            {mode === 'register' && <Field icon="person-outline" placeholder="Name" value={name} onChangeText={setName} autoCapitalize="words" />}
            <Field icon="mail-outline" placeholder="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoComplete="email" />
            <Field
              icon="lock-closed-outline" placeholder={mode === 'register' ? 'Password (6+ characters)' : 'Password'} value={password} onChangeText={setPassword}
              secureTextEntry={!show} autoCapitalize="none" onSubmitEditing={() => ok && submit()}
              right={<Pressable onPress={() => setShow((x) => !x)} hitSlop={10}><Ionicons name={show ? 'eye-off-outline' : 'eye-outline'} size={20} color={colors.textMute} /></Pressable>}
            />
            {err && <T v="small" style={{ color: colors.red }}>{err}</T>}
            <Button label={mode === 'register' ? 'Create account' : 'Sign in'} onPress={submit} loading={busy} disabled={!ok} style={{ marginTop: 6 }} />
          </Appear>

          <View style={{ flex: 1 }} />

          <Appear i={3} style={{ marginTop: 32, gap: 14 }}>
            <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
              <Ionicons name="shield-checkmark-outline" size={18} color={colors.textDim} style={{ marginTop: 1 }} />
              <T v="small" style={{ flex: 1, lineHeight: 19 }}>
                Every meeting you record is stored under your account ID. Other accounts can't list, open or change it – only a share link you send opens the notes.
              </T>
            </View>
            {editServer ? (
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                <TextInput
                  value={server} onChangeText={setServer} autoCapitalize="none" autoCorrect={false} keyboardType="url"
                  style={{ flex: 1, height: 44, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border, color: colors.text, paddingHorizontal: 12, fontFamily: font.medium }}
                />
                <Button small kind="ghost" label="Save" onPress={async () => { await setApiBase(server); setServer(await getApiBase()); setEditServer(false); }} />
              </View>
            ) : (
              <T v="tiny" onPress={() => setEditServer(true)}>Server: {server.replace(/^https?:\/\//, '')} · <T v="tiny" style={{ color: colors.accent }}>Change</T></T>
            )}
          </Appear>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function Field({ icon, right, ...p }: React.ComponentProps<typeof TextInput> & { icon: React.ComponentProps<typeof Ionicons>['name']; right?: React.ReactNode }) {
  const [focus, setFocus] = useState(false);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, height: 56, borderRadius: radius.sm, borderWidth: 1, borderColor: focus ? colors.accent : colors.border, paddingHorizontal: 14 }}>
      <Ionicons name={icon} size={19} color={focus ? colors.accent : colors.textMute} />
      <TextInput
        {...p}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
        placeholderTextColor={colors.textMute}
        style={{ flex: 1, color: colors.text, fontFamily: font.medium, fontSize: 16 }}
      />
      {right}
    </View>
  );
}
