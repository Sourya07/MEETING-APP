import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, Switch, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { LANGUAGES, langLabel, spokenLangs } from '../../lib/languages';
import { Avatar, Button, Card, HeroCard, SectionHeader, T } from '../../components/ui';
import { Appear, CountUp } from '../../components/motion';
import { colors, font, heroGradientAlt, radius } from '../../lib/theme';
import { api, defaultApiBase, getApiBase, setApiBase } from '../../lib/api';
import { clearLocalData, getPending, getProfile, saveProfile, syncPending, type Profile } from '../../lib/storage';
import { getAuth, setAuth, type User } from '../../lib/auth';
import * as Clipboard from 'expo-clipboard';
import { useMeetings } from '../../lib/useMeetings';
import { MODELS, deleteModel, downloadModel, isModelReady, type ModelId } from '../../lib/onDevice';
import { LOCALE_LABEL, downloadLocale, localeInstalled, onDeviceSupported, speechLocale } from '../../lib/googleSpeech';

type Health = Awaited<ReturnType<typeof api.health>> | null;

export default function Me() {
  const { meetings } = useMeetings();
  const [profile, setProfile] = useState<Profile>({ name: '', autoPlayRecap: false });
  const [url, setUrl] = useState('');
  const [health, setHealth] = useState<Health>(null);
  const [checking, setChecking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState(0);
  const [syncing, setSyncing] = useState(false);

  const check = useCallback(async () => {
    setChecking(true);
    setErr(null);
    try {
      setHealth(await api.health());
    } catch (e: any) {
      setHealth(null);
      setErr(e?.message || 'Cannot reach server');
    } finally {
      setChecking(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      getProfile().then(setProfile);
      getApiBase().then(setUrl);
      getPending().then((p) => setPending(p.length));
      check();
    }, [check]),
  );

  const update = (p: Partial<Profile>) => {
    const next = { ...profile, ...p };
    setProfile(next);
    saveProfile(next);
  };

  const minutes = Math.round(meetings.reduce((a, m) => a + (m.durationMs || 0), 0) / 60000);
  const actions = meetings.reduce((a, m) => a + (m.openActions || 0), 0);

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView contentContainerStyle={{ paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
        <View style={{ paddingHorizontal: 20, paddingTop: 12 }}>
          <T v="greet">Profile & settings</T>
          <T v="display" style={{ marginTop: 2 }}>Me</T>
        </View>

        <Appear i={0}>
        <HeroCard colorsOverride={heroGradientAlt} style={{ marginHorizontal: 20, marginTop: 20 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
            <Avatar name={profile.name || 'V'} size={72} />
            <View style={{ flex: 1 }}>
              <TextInput
                value={profile.name}
                onChangeText={(name) => update({ name })}
                placeholder="Your name"
                placeholderTextColor="rgba(255,255,255,0.5)"
                style={{ color: '#fff', fontFamily: font.heavy, fontSize: 24, padding: 0 }}
              />
              <TextInput
                value={profile.role || ''}
                onChangeText={(role) => update({ role })}
                placeholder="Your role, e.g. Sales lead at Calquors"
                placeholderTextColor="rgba(255,255,255,0.5)"
                style={{ color: 'rgba(255,255,255,0.9)', fontFamily: font.medium, fontSize: 14, padding: 0, marginTop: 4 }}
              />
              <T v="small" style={{ color: 'rgba(255,255,255,0.7)', marginTop: 4 }}>Notes pick out your own to-dos and sign follow-ups as you</T>
            </View>
          </View>
          <View style={{ flexDirection: 'row', marginTop: 22, gap: 10 }}>
            <Stat value={meetings.length} label="Meetings" />
            <Stat value={minutes} suffix="m" label="Recorded" />
            <Stat value={actions} label="Open actions" />
          </View>
        </HeroCard>
        </Appear>

        <Appear i={1}>
        <SectionHeader title="Account" />
        <Account pending={pending} />
        </Appear>

        <Appear i={1}>
        <SectionHeader title="Server" />
        <Card style={{ marginHorizontal: 20, gap: 14 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: health ? colors.green : checking ? colors.amber : colors.red }} />
            <T v="title" style={{ flex: 1 }}>{health ? 'Connected' : checking ? 'Checking…' : 'Not connected'}</T>
            {checking && <ActivityIndicator color={colors.textDim} />}
          </View>
          <TextInput
            value={url}
            onChangeText={setUrl}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            placeholder={defaultApiBase()}
            placeholderTextColor={colors.textMute}
            style={{ backgroundColor: colors.surface2, borderRadius: radius.md, height: 50, paddingHorizontal: 14, color: colors.text, fontFamily: font.medium }}
          />
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button small label="Save & test" kind="accent" icon="flash" onPress={async () => { await setApiBase(url); setUrl(await getApiBase()); check(); }} style={{ flex: 1 }} />
            <Button small label="Reset" kind="ghost" onPress={async () => { await setApiBase(''); setUrl(await getApiBase()); check(); }} />
          </View>
          {err && <T v="small" style={{ color: colors.red }}>{err}</T>}
          {health && (
            <View style={{ gap: 8 }}>
              <Service on={health.claude} label={`Claude · ${health.model}`} sub="Summaries, recap & Ask" />
              <Service on={health.elevenlabs} label="ElevenLabs Scribe + Voice" sub="Transcription, speakers & spoken recap" />
              {!!(health as any).stt && <T v="tiny">Speech-to-text: {(health as any).stt}</T>}
              {health.demo && <T v="small" style={{ color: colors.amber }}>Server is in demo mode (canned transcript & notes).</T>}
            </View>
          )}
        </Card>
        </Appear>

        <Appear i={2}>
        <SectionHeader title="Languages" />
        <Card style={{ marginHorizontal: 20, gap: 4 }} onPress={() => router.push('/onboarding?edit=1')}>
          <Row icon="language" title={`Notes in ${langLabel(profile.languages?.notes)}`} sub={
            profile.languages
              ? `Meetings in ${spokenLangs(profile.languages).map(langLabel).join(' + ')}`
              : 'Tap to set the languages spoken in your meetings'
          }>
            <T style={{ fontSize: 22 }}>{LANGUAGES.find((l) => l.code === (profile.languages?.notes || 'en'))?.flag}</T>
          </Row>
        </Card>
        </Appear>

        <Appear i={3}>
        <SectionHeader title="Private mode" />
        <PrivateMode profile={profile} update={update} />
        </Appear>

        <Appear i={4}>
        <SectionHeader title="Preferences" />
        <Card style={{ marginHorizontal: 20, gap: 4 }}>
          <Row icon="volume-high" title="Auto-play spoken recap" sub="Hear the ElevenLabs recap as soon as notes are ready">
            <Switch value={profile.autoPlayRecap} onValueChange={(v) => update({ autoPlayRecap: v })} trackColor={{ true: colors.accent, false: colors.surface3 }} thumbColor="#fff" />
          </Row>
          <Row icon="mic" title="Noise suppression" sub="Android: hardware echo-cancel + noise filter. Best in loud rooms; off is best for quiet meeting rooms.">
            <Switch value={!!profile.noiseSuppression} onValueChange={(v) => update({ noiseSuppression: v })} trackColor={{ true: colors.accent, false: colors.surface3 }} thumbColor="#fff" />
          </Row>
          <Row icon="cloud-upload" title="Offline queue" sub={pending ? `${pending} recording${pending > 1 ? 's' : ''} waiting to sync` : 'Everything is synced'}>
            {pending > 0 && (
              <Button small kind="ghost" label="Sync" loading={syncing} onPress={async () => { setSyncing(true); await syncPending(); setPending((await getPending()).length); setSyncing(false); }} />
            )}
          </Row>
        </Card>
        </Appear>

        <T v="tiny" style={{ textAlign: 'center', marginTop: 30 }}>Vinxa · the meeting fits in your pocket</T>
      </ScrollView>
    </SafeAreaView>
  );
}

/** Private mode: transcribe on the phone so the audio never leaves it. Google's on-device engine (default) or whisper.rn. */
function PrivateMode({ profile, update }: { profile: Profile; update: (p: Partial<Profile>) => void }) {
  const engine = profile.privateEngine || 'google';
  const model: ModelId = profile.privateModel || 'base';
  const locale = speechLocale(profile.languages);
  const [ready, setReady] = useState<Record<ModelId, boolean>>({ base: false, small: false });
  const [pack, setPack] = useState<boolean | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const refresh = useCallback(() => {
    setReady({ base: isModelReady('base'), small: isModelReady('small') });
    localeInstalled(locale).then(setPack);
  }, [locale]);
  useFocusEffect(refresh);

  const download = async (id: ModelId) => {
    setErr(null);
    setProgress(0);
    try {
      await downloadModel(id, setProgress);
      refresh();
      update({ privateModel: id, privateMode: true, privateEngine: 'whisper' });
    } catch (e: any) {
      setErr(e?.message || 'Download failed');
    } finally {
      setProgress(null);
    }
  };
  const getPack = async () => {
    setErr(null);
    try { await downloadLocale(locale); } catch (e: any) { setErr(e?.message || 'Could not open the download'); }
    setTimeout(refresh, 4000);
  };
  const pickGoogle = () => {
    if (!onDeviceSupported()) return setErr('This phone has no on-device speech engine. Use Whisper below.');
    update({ privateEngine: 'google' });
  };

  return (
    <Card style={{ marginHorizontal: 20, gap: 4 }}>
      <Row icon="lock-closed" title="Transcribe on this phone" sub="Audio never leaves the phone – only the text is sent to write your notes.">
        <Switch
          value={!!profile.privateMode}
          disabled={progress !== null}
          onValueChange={(v) => { if (v && engine === 'whisper' && !ready[model]) download(model); else update({ privateMode: v }); }}
          trackColor={{ true: colors.accent, false: colors.surface3 }}
          thumbColor="#fff"
        />
      </Row>

      <Card onPress={pickGoogle}
        style={{ padding: 12, marginTop: 6, backgroundColor: engine === 'google' ? colors.accentSoft : colors.surface2, borderColor: engine === 'google' ? colors.accent : 'transparent', borderWidth: 1 }}>
        <T v="title" style={{ fontSize: 14 }}>Google on-device · Recommended</T>
        <T v="tiny" style={{ marginTop: 2 }}>Live, real-time and much more accurate. Uses the phone's offline speech engine in {LOCALE_LABEL[locale] || locale} (from your languages).</T>
        <T v="tiny" style={{ marginTop: 6, color: pack ? colors.green : colors.textDim, fontFamily: font.semibold }}>
          {engine === 'google' ? (pack === false ? 'Offline language pack missing' : '✓ In use') : 'Tap to use'}
        </T>
        {pack === false && <Button kind="ghost" icon="download" label={`Download ${LOCALE_LABEL[locale] || locale} pack`} onPress={getPack} style={{ marginTop: 8 }} />}
      </Card>

      <T v="tiny" style={{ marginTop: 10, color: colors.textMute }}>Or Whisper (slower, less accurate on most phones):</T>
      <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
        {(Object.keys(MODELS) as ModelId[]).map((id) => {
          const m = MODELS[id];
          const on = engine === 'whisper' && model === id;
          return (
            <Card key={id} onPress={() => (ready[id] ? update({ privateModel: id, privateEngine: 'whisper' }) : download(id))}
              style={{ flex: 1, padding: 12, backgroundColor: on ? colors.accentSoft : colors.surface2, borderColor: on ? colors.accent : 'transparent', borderWidth: 1 }}>
              <T v="title" style={{ fontSize: 14 }}>{m.label} · {m.sizeMb} MB</T>
              <T v="tiny" style={{ marginTop: 2 }}>{m.note}</T>
              <T v="tiny" style={{ marginTop: 6, color: ready[id] ? colors.green : colors.textDim, fontFamily: font.semibold }}>
                {ready[id] ? (on ? '✓ In use' : 'Downloaded') : 'Tap to download'}
              </T>
            </Card>
          );
        })}
      </View>
      {progress !== null && (
        <View style={{ marginTop: 10, gap: 6 }}>
          <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.surface3, overflow: 'hidden' }}>
            <View style={{ width: `${Math.round(progress * 100)}%`, height: 6, backgroundColor: colors.accent }} />
          </View>
          <T v="tiny">Downloading model… {Math.round(progress * 100)}% (one time, use Wi-Fi)</T>
        </View>
      )}
      {err && <T v="small" style={{ color: colors.red, marginTop: 6 }}>{err}</T>}
      {ready[model] && progress === null && (
        <T v="tiny" style={{ marginTop: 8, color: colors.textMute }} onPress={() => { deleteModel(model); if (engine === 'whisper') update({ privateMode: false }); refresh(); }}>
          Remove downloaded Whisper model ({MODELS[model].sizeMb} MB)
        </T>
      )}
    </Card>
  );
}

/** Who is signed in, and the ID every meeting is stored under. */
function Account({ pending }: { pending: number }) {
  const [user, setUser] = useState<User | null>(null);
  const [counts, setCounts] = useState<{ meetings: number; projects: number } | null>(null);
  const [copied, setCopied] = useState(false);
  useFocusEffect(useCallback(() => {
    getAuth().then((a) => setUser(a?.user || null));
    api.me().then((m) => { setUser(m.user); setCounts({ meetings: m.meetings, projects: m.projects }); }).catch(() => {});
  }, []));
  if (!user) return null;

  const signOut = () => {
    Alert.alert('Sign out?', pending
      ? `${pending} recording${pending > 1 ? 's are' : ' is'} not synced yet and will be removed from this phone.`
      : 'Your meetings stay safe in your account. This phone forgets them until you sign in again.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: async () => {
        await api.logout().catch(() => {});
        await clearLocalData();
        await setAuth(null); // the root layout sends you to the sign-in screen
      } },
    ]);
  };

  return (
    <Card style={{ marginHorizontal: 20, gap: 14 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Avatar name={user.name || user.email} size={48} ring={false} />
        <View style={{ flex: 1 }}>
          <T v="title">{user.name}</T>
          <T v="small">{user.email}</T>
        </View>
      </View>
      <Pressable
        onPress={async () => { await Clipboard.setStringAsync(user.id); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, padding: 12 }}
      >
        <Ionicons name="finger-print" size={20} color={colors.text} />
        <View style={{ flex: 1 }}>
          <T v="tiny">Your account ID</T>
          <T style={{ color: colors.text, fontFamily: font.semibold, fontSize: 14, marginTop: 2 }}>{user.id}</T>
        </View>
        <T v="tiny" style={{ color: copied ? colors.green : colors.accent }}>{copied ? 'Copied' : 'Copy'}</T>
      </Pressable>
      <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
        <Ionicons name="shield-checkmark-outline" size={17} color={colors.textDim} style={{ marginTop: 1 }} />
        <T v="small" style={{ flex: 1, lineHeight: 19 }}>
          {counts ? `${counts.meetings} meeting${counts.meetings === 1 ? '' : 's'} and ${counts.projects} project${counts.projects === 1 ? '' : 's'} are stored under this ID. ` : ''}
          Other accounts can't list, open or change them.
        </T>
      </View>
      <Button small kind="ghost" label="Sign out" icon="log-out-outline" onPress={signOut} />
    </Card>
  );
}

function Stat({ value, label, suffix }: { value: number; label: string; suffix?: string }) {
  return (
    <View style={{ flex: 1, backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: 18, padding: 12 }}>
      <CountUp value={value} suffix={suffix} style={{ color: '#fff', fontFamily: font.bold, fontSize: 22, letterSpacing: -0.4 }} />
      <T v="tiny" style={{ color: 'rgba(255,255,255,0.65)', marginTop: 2 }}>{label}</T>
    </View>
  );
}

function Service({ on, label, sub }: { on: boolean; label: string; sub: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <Ionicons name={on ? 'checkmark-circle' : 'close-circle'} size={20} color={on ? colors.green : colors.red} />
      <View style={{ flex: 1 }}>
        <T v="title" style={{ fontSize: 14 }}>{label}</T>
        <T v="tiny">{on ? sub : 'API key missing on the server'}</T>
      </View>
    </View>
  );
}

function Row({ icon, title, sub, children }: { icon: any; title: string; sub: string; children?: React.ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10 }}>
      <View style={{ width: 40, height: 40, borderRadius: 14, backgroundColor: colors.surface2, alignItems: 'center', justifyContent: 'center' }}>
        <Ionicons name={icon} size={19} color={colors.accentBright} />
      </View>
      <View style={{ flex: 1 }}>
        <T v="title" style={{ fontSize: 15 }}>{title}</T>
        <T v="tiny" style={{ fontSize: 12.5, marginTop: 2 }}>{sub}</T>
      </View>
      {children}
    </View>
  );
}
