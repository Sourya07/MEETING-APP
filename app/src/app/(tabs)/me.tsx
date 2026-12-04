// Me: a profile page (cover, avatar, name, bio, stats) with tabs for Activity, Settings, Privacy and Account.
// Motion: the cover stretches when you pull down and drifts up as you scroll, the avatar shrinks into the cover,
// a compact title bar fades in, and the tab underline springs between tabs.
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Switch, TextInput, View, type LayoutChangeEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useFocusEffect } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import Reanimated, {
  Extrapolation, FadeIn, FadeInDown, SlideInDown, SlideOutDown, FadeOut,
  interpolate, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, withSpring,
} from 'react-native-reanimated';
import { LANGUAGES, langLabel, spokenLangs } from '../../lib/languages';
import { Avatar, Button, Card, Empty, T, tap, type IconName } from '../../components/ui';
import { Appear, CountUp, GlowOrb, Pop, PressScale } from '../../components/motion';
import { MeetingCard } from '../../components/MeetingCard';
import { colors, font, radius } from '../../lib/theme';
import { api, defaultApiBase, getApiBase, setApiBase } from '../../lib/api';
import { clearLocalData, getPending, getProfile, saveProfile, syncPending, type Profile } from '../../lib/storage';
import { getAuth, setAuth, type User } from '../../lib/auth';
import { useMeetings } from '../../lib/useMeetings';
import { MODELS, deleteModel, downloadModel, isModelReady, type ModelId } from '../../lib/onDevice';
import { LOCALE_LABEL, downloadLocale, localeInstalled, onDeviceSupported, speechLocale } from '../../lib/googleSpeech';

type Health = Awaited<ReturnType<typeof api.health>> | null;
type Tab = 'activity' | 'settings' | 'privacy' | 'account';
const TABS: { key: Tab; label: string; icon: IconName }[] = [
  { key: 'activity', label: 'Activity', icon: 'pulse' },
  { key: 'settings', label: 'Settings', icon: 'options-outline' },
  { key: 'privacy', label: 'Privacy', icon: 'lock-closed-outline' },
  { key: 'account', label: 'Account', icon: 'person-circle-outline' },
];
const COVER = 150;
const AVATAR = 92;
const SPRING = { damping: 18, stiffness: 190, mass: 0.8 };

export default function Me() {
  const insets = useSafeAreaInsets();
  const coverH = COVER + insets.top;
  const { meetings } = useMeetings();
  const [profile, setProfile] = useState<Profile>({ name: '', autoPlayRecap: false });
  const [user, setUser] = useState<User | null>(null);
  const [counts, setCounts] = useState<{ meetings: number; projects: number } | null>(null);
  const [url, setUrl] = useState('');
  const [health, setHealth] = useState<Health>(null);
  const [checking, setChecking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [tab, setTab] = useState<Tab>('activity');
  const [editing, setEditing] = useState(false);
  const [copied, setCopied] = useState(false);

  const check = useCallback(async () => {
    setChecking(true);
    setErr(null);
    try { setHealth(await api.health()); }
    catch (e: any) { setHealth(null); setErr(e?.message || 'Cannot reach server'); }
    finally { setChecking(false); }
  }, []);

  useFocusEffect(useCallback(() => {
    getProfile().then(setProfile);
    getApiBase().then(setUrl);
    getPending().then((p) => setPending(p.length));
    getAuth().then((a) => setUser(a?.user || null));
    api.me().then((m) => { setUser(m.user); setCounts({ meetings: m.meetings, projects: m.projects }); }).catch(() => {});
    check();
  }, [check]));

  const update = (p: Partial<Profile>) => {
    const next = { ...profile, ...p };
    setProfile(next);
    saveProfile(next);
  };

  const copyId = async () => {
    if (!user) return;
    await Clipboard.setStringAsync(user.id);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const minutes = Math.round(meetings.reduce((a, m) => a + (m.durationMs || 0), 0) / 60000);
  const actions = meetings.reduce((a, m) => a + (m.openActions || 0), 0);
  const name = profile.name || user?.name || 'Your name';
  const handle = user ? `@${user.email.split('@')[0].toLowerCase()}` : '@vinxa';
  const joined = user?.createdAt ? new Date(user.createdAt).toLocaleDateString('en', { month: 'long', year: 'numeric' }) : null;
  const notesFlag = LANGUAGES.find((l) => l.code === (profile.languages?.notes || 'en'))?.flag;

  // ---------- scroll-driven motion
  const sy = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => { sy.value = e.contentOffset.y; });
  const coverStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: sy.value < 0 ? sy.value / 2 : -sy.value * 0.45 }, // pull: stays pinned; scroll: drifts up slower than content
      { scale: sy.value < 0 ? 1 + -sy.value / coverH : 1 }, // pull: stretches
    ],
  }));
  const avatarStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: interpolate(sy.value, [0, 70], [0, 14], Extrapolation.CLAMP) },
      { scale: interpolate(sy.value, [-80, 0, 70], [1.08, 1, 0.62], Extrapolation.CLAMP) },
    ],
  }));
  const barStyle = useAnimatedStyle(() => ({
    opacity: interpolate(sy.value, [coverH - 40, coverH + 10], [0, 1], Extrapolation.CLAMP),
    transform: [{ translateY: interpolate(sy.value, [coverH - 40, coverH + 10], [8, 0], Extrapolation.CLAMP) }],
  }));

  // ---------- tab underline that springs between tabs
  const [tabLayouts, setTabLayouts] = useState<Record<string, { x: number; w: number }>>({});
  const lineX = useSharedValue(0);
  const lineW = useSharedValue(0);
  useEffect(() => {
    const l = tabLayouts[tab];
    if (!l) return;
    lineX.value = withSpring(l.x + l.w * 0.2, SPRING);
    lineW.value = withSpring(l.w * 0.6, SPRING);
  }, [tab, tabLayouts, lineX, lineW]);
  const lineStyle = useAnimatedStyle(() => ({ transform: [{ translateX: lineX.value }], width: lineW.value }));
  const onTabLayout = (k: Tab) => (e: LayoutChangeEvent) => {
    const { x, width } = e.nativeEvent.layout;
    setTabLayouts((t) => (t[k]?.x === x && t[k]?.w === width ? t : { ...t, [k]: { x, w: width } }));
  };
  const pickTab = (k: Tab) => { if (k !== tab) { Haptics.selectionAsync().catch(() => {}); setTab(k); } };

  const status = health ? { color: colors.green, label: 'Connected' } : checking ? { color: colors.amber, label: 'Connecting' } : { color: colors.red, label: 'Offline' };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      {/* cover */}
      <Reanimated.View pointerEvents="none" style={[{ position: 'absolute', top: 0, left: 0, right: 0, height: coverH, overflow: 'hidden' }, coverStyle]}>
        <LinearGradient colors={['#2A2D33', '#121315', '#000000']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
        <GlowOrb size={240} color="rgba(29,155,240,0.22)" style={{ right: -60, top: -80 }} />
        <GlowOrb size={200} color="rgba(255,255,255,0.08)" style={{ left: -70, bottom: -120 }} drift={-16} duration={6400} />
        <View style={{ position: 'absolute', left: 0, right: 0, top: insets.top + 26, alignItems: 'center' }}>
          <T style={{ color: 'rgba(255,255,255,0.16)', fontFamily: font.heavy, fontSize: 48, lineHeight: 58, letterSpacing: 8 }}>VINXA</T>
          <T style={{ color: 'rgba(255,255,255,0.45)', fontFamily: font.medium, fontSize: 13, lineHeight: 18 }}>the meeting fits in your pocket</T>
        </View>
      </Reanimated.View>

      {/* compact title bar that fades in once the profile scrolls away */}
      <Reanimated.View pointerEvents="none" style={[{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: 5, paddingTop: insets.top + 8, paddingBottom: 10, alignItems: 'center', backgroundColor: colors.bg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }, barStyle]}>
        <T v="title" numberOfLines={1}>{name}</T>
        <T v="tiny">{meetings.length} meeting{meetings.length === 1 ? '' : 's'}</T>
      </Reanimated.View>

      {/* floating cover buttons */}
      <View style={{ position: 'absolute', zIndex: 6, top: insets.top + 8, right: 16, flexDirection: 'row', gap: 10 }}>
        <CircleButton icon={checking ? 'sync' : 'refresh'} onPress={check} />
        <CircleButton icon="settings-outline" onPress={() => pickTab('settings')} />
      </View>

      <Reanimated.ScrollView onScroll={onScroll} scrollEventThrottle={16} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 120 }}>
        {/* ---------- profile header */}
        <View style={{ paddingTop: coverH - AVATAR / 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: 16 }}>
            <Reanimated.View style={[{ transformOrigin: 'left bottom' } as any, avatarStyle]}>
              <PressScale onPress={() => { tap(); setEditing(true); }} scaleTo={0.94}>
                <Avatar name={name} size={AVATAR} color="#3A3D42" />
              </PressScale>
            </Reanimated.View>
          </View>

          <Appear i={0} style={{ paddingHorizontal: 16, marginTop: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <T style={{ color: colors.white, fontFamily: font.heavy, fontSize: 26, lineHeight: 34, letterSpacing: -0.6 }} numberOfLines={1}>{name}</T>
              <PressScale onPress={() => pickTab('privacy')} style={st.badge}>
                <Ionicons name={profile.privateMode ? 'lock-closed' : 'checkmark-circle'} size={14} color={profile.privateMode ? colors.white : colors.accent} />
                <T style={{ color: colors.text, fontFamily: font.semibold, fontSize: 13 }}>{profile.privateMode ? 'Private mode' : 'Cloud notes'}</T>
              </PressScale>
            </View>
            <T style={{ color: colors.textMute, fontFamily: font.medium, fontSize: 15, marginTop: 2 }}>{handle}</T>
          </Appear>

          <Appear i={1} style={{ paddingHorizontal: 16, marginTop: 12 }}>
            <Pressable onPress={() => setEditing(true)}>
              {profile.role
                ? <T style={{ color: colors.text, fontFamily: font.medium, fontSize: 15.5, lineHeight: 22 }}>{profile.role}</T>
                : <T style={{ color: colors.accent, fontFamily: font.medium, fontSize: 15.5 }}>+ Add your role, so notes pick out your own to-dos</T>}
            </Pressable>
          </Appear>

          <Appear i={2} style={{ paddingHorizontal: 16, marginTop: 12, flexDirection: 'row', flexWrap: 'wrap', gap: 14, rowGap: 8 }}>
            <Meta icon="language-outline" label={`${notesFlag ?? ''} Notes in ${langLabel(profile.languages?.notes)}`} onPress={() => router.push('/onboarding?edit=1')} link />
            {joined && <Meta icon="calendar-outline" label={`Joined ${joined}`} />}
            <Meta dot={status.color} label={status.label} onPress={() => pickTab('account')} />
          </Appear>

          <Appear i={3} style={{ paddingHorizontal: 16, marginTop: 12, flexDirection: 'row', gap: 18 }}>
            <Stat value={meetings.length} label="Meetings" />
            <Stat value={minutes} label="Minutes" />
            <Stat value={actions} label="Open actions" onPress={() => router.push('/actions')} />
          </Appear>

          <Appear i={4} style={{ paddingHorizontal: 16, marginTop: 18, flexDirection: 'row', gap: 10 }}>
            <PillButton label="Edit profile" icon="create-outline" onPress={() => setEditing(true)} />
            <PillButton label={copied ? 'ID copied' : 'Copy ID'} icon={copied ? 'checkmark' : 'finger-print'} onPress={copyId} active={copied} />
          </Appear>
        </View>

        {/* ---------- tabs */}
        <View style={{ backgroundColor: colors.bg, marginTop: 18, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }}>
          <View style={{ flexDirection: 'row' }}>
            {TABS.map((t) => {
              const on = tab === t.key;
              return (
                <Pressable key={t.key} onLayout={onTabLayout(t.key)} onPress={() => pickTab(t.key)} style={{ flex: 1, alignItems: 'center', paddingVertical: 14, flexDirection: 'row', justifyContent: 'center', gap: 5 }}>
                  {on && <Reanimated.View entering={FadeIn.duration(180)}><Ionicons name={t.icon} size={16} color={colors.white} /></Reanimated.View>}
                  <T style={{ color: on ? colors.white : colors.textMute, fontFamily: on ? font.bold : font.semibold, fontSize: 14 }} numberOfLines={1}>{t.label}</T>
                </Pressable>
              );
            })}
          </View>
          <Reanimated.View style={[{ position: 'absolute', bottom: 0, height: 4, borderRadius: 2, backgroundColor: colors.accent }, lineStyle]} />
        </View>

        {/* ---------- tab content */}
        <Reanimated.View key={tab} entering={FadeIn.duration(220)} style={{ paddingTop: 16 }}>
          {tab === 'activity' && (
            meetings.length ? (
              <>
                {meetings.slice(0, 6).map((m, i) => <Appear key={m.id} i={i}><MeetingCard m={m} /></Appear>)}
                {meetings.length > 6 && <Button kind="ghost" label={`See all ${meetings.length} meetings`} onPress={() => router.push('/meetings')} style={{ marginHorizontal: 20 }} />}
              </>
            ) : (
              <Empty icon="mic-outline" title="No meetings yet" body="Record your first meeting and it shows up here." action="Record a meeting" onAction={() => router.push('/record')} />
            )
          )}

          {tab === 'settings' && (
            <>
              <Group title="Languages" i={0}>
                <Item icon="language" title={`Notes in ${langLabel(profile.languages?.notes)}`} sub={profile.languages ? `Meetings in ${spokenLangs(profile.languages).map(langLabel).join(' + ')}` : 'Set the languages spoken in your meetings'} onPress={() => router.push('/onboarding?edit=1')} chevron />
              </Group>
              <Group title="Playback & recording" i={1}>
                <Item icon="volume-high" title="Auto-play spoken recap" sub="Hear the ElevenLabs recap as soon as notes are ready">
                  <Toggle value={profile.autoPlayRecap} onChange={(v) => update({ autoPlayRecap: v })} />
                </Item>
                <Item icon="mic" title="Noise suppression" sub="Echo-cancel + noise filter. Best in loud rooms; off is best for quiet ones.">
                  <Toggle value={!!profile.noiseSuppression} onChange={(v) => update({ noiseSuppression: v })} />
                </Item>
              </Group>
              <Group title="Team & apps" i={2}>
                <Item icon="megaphone" title="Announcements" sub="Who confirmed, opened and finished their tasks" onPress={() => router.push('/announcements')} chevron />
                <Item icon="logo-slack" title="Connected apps" sub="Slack, Discord, Teams, email, webhooks, reminders, weekly digest, MCP" onPress={() => router.push('/integrations')} chevron />
                <Item icon="shield-checkmark" title="Compliance checklists" sub="What must be said in a meeting – scored after every call" onPress={() => router.push('/checklists')} chevron />
              </Group>
              <Group title="Sync" i={3}>
                <Item icon="cloud-upload" title="Offline queue" sub={pending ? `${pending} recording${pending > 1 ? 's' : ''} waiting to sync` : 'Everything is synced'}>
                  {pending > 0 ? (
                    <Button small kind="ghost" label="Sync" loading={syncing} onPress={async () => { setSyncing(true); await syncPending(); setPending((await getPending()).length); setSyncing(false); }} />
                  ) : <Ionicons name="checkmark-circle" size={22} color={colors.green} />}
                </Item>
              </Group>
            </>
          )}

          {tab === 'privacy' && (
            <Appear i={0}>
              <View style={{ paddingHorizontal: 20, marginBottom: 12 }}>
                <T v="h3" style={{ fontSize: 20 }}>Private mode</T>
                <T v="small" style={{ marginTop: 4 }}>Transcribe on this phone. Only text leaves the device.</T>
              </View>
              <PrivateMode profile={profile} update={update} />
            </Appear>
          )}

          {tab === 'account' && (
            <>
              <Group title="Account" i={0}>
                {user && <Item icon="mail-outline" title={user.name} sub={user.email} />}
                {user && (
                  <Item icon="finger-print" title="Account ID" sub={user.id} onPress={copyId}>
                    <T v="tiny" style={{ color: copied ? colors.green : colors.accent, fontFamily: font.semibold }}>{copied ? 'Copied' : 'Copy'}</T>
                  </Item>
                )}
                <Item icon="shield-checkmark-outline" title="Only you can see your meetings" sub={`${counts ? `${counts.meetings} meeting${counts.meetings === 1 ? '' : 's'} and ${counts.projects} project${counts.projects === 1 ? '' : 's'} are stored under this ID. ` : ''}Other accounts can't list, open or change them.`} />
              </Group>
              <Group title="Server" i={1}>
                <ServerCard url={url} setUrl={setUrl} health={health} checking={checking} err={err} check={check} />
              </Group>
              <Appear i={2}>
                <SignOut pending={pending} />
              </Appear>
            </>
          )}
        </Reanimated.View>

        <T v="tiny" style={{ textAlign: 'center', marginTop: 30 }}>Vinxa · the meeting fits in your pocket</T>
      </Reanimated.ScrollView>

      <EditProfile open={editing} profile={profile} onClose={() => setEditing(false)} onSave={(p) => { update(p); setEditing(false); }} />
    </View>
  );
}

// ---------------------------------------------------------------- profile pieces
function CircleButton({ icon, onPress }: { icon: IconName; onPress: () => void }) {
  return (
    <PressScale onPress={() => { tap(); onPress(); }} scaleTo={0.88} style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center' }}>
      <Ionicons name={icon} size={19} color={colors.white} />
    </PressScale>
  );
}

function Meta({ icon, dot, label, onPress, link }: { icon?: IconName; dot?: string; label: string; onPress?: () => void; link?: boolean }) {
  const body = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
      {icon && <Ionicons name={icon} size={15} color={colors.textMute} />}
      {dot && <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dot }} />}
      <T style={{ color: link ? colors.accent : colors.textMute, fontFamily: font.medium, fontSize: 14 }}>{label}</T>
      {onPress && !link && <Ionicons name="chevron-forward" size={13} color={colors.textMute} />}
    </View>
  );
  return onPress ? <Pressable onPress={() => { tap(); onPress(); }} hitSlop={6}>{body}</Pressable> : body;
}

function Stat({ value, label, onPress }: { value: number; label: string; onPress?: () => void }) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} style={{ flexDirection: 'row', alignItems: 'baseline', gap: 5 }}>
      <CountUp value={value} style={{ color: colors.white, fontFamily: font.bold, fontSize: 15 }} />
      <T style={{ color: colors.textMute, fontFamily: font.medium, fontSize: 14 }}>{label}</T>
    </Pressable>
  );
}

function PillButton({ label, icon, onPress, active }: { label: string; icon: IconName; onPress: () => void; active?: boolean }) {
  return (
    <PressScale onPress={() => { tap(); onPress(); }} scaleTo={0.95} style={[st.pill, active && { borderColor: colors.green }]}>
      <Pop trigger={label}><Ionicons name={icon} size={16} color={active ? colors.green : colors.white} /></Pop>
      <T style={{ color: active ? colors.green : colors.white, fontFamily: font.bold, fontSize: 15 }}>{label}</T>
    </PressScale>
  );
}

// ---------------------------------------------------------------- settings list
function Group({ title, i = 0, children }: { title: string; i?: number; children: React.ReactNode }) {
  const items = React.Children.toArray(children).filter(Boolean);
  return (
    <Appear i={i} style={{ marginBottom: 22 }}>
      <T style={{ color: colors.textMute, fontFamily: font.bold, fontSize: 12.5, letterSpacing: 0.8, textTransform: 'uppercase', paddingHorizontal: 20, marginBottom: 8 }}>{title}</T>
      <View style={{ marginHorizontal: 16, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, overflow: 'hidden' }}>
        {items.map((c, k) => (
          <View key={k} style={k > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border } : undefined}>{c}</View>
        ))}
      </View>
    </Appear>
  );
}

function Item({ icon, title, sub, onPress, chevron, children }: { icon: IconName; title: string; sub?: string; onPress?: () => void; chevron?: boolean; children?: React.ReactNode }) {
  const body = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 14, paddingVertical: 13 }}>
      <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: colors.surface2, alignItems: 'center', justifyContent: 'center' }}>
        <Ionicons name={icon} size={18} color={colors.white} />
      </View>
      <View style={{ flex: 1 }}>
        <T v="title" style={{ fontSize: 15 }} numberOfLines={1}>{title}</T>
        {!!sub && <T v="tiny" style={{ fontSize: 12.5, marginTop: 2, lineHeight: 17 }}>{sub}</T>}
      </View>
      {children}
      {chevron && <Ionicons name="chevron-forward" size={18} color={colors.textMute} />}
    </View>
  );
  return onPress ? <PressScale onPress={() => { tap(); onPress(); }} scaleTo={0.985}>{body}</PressScale> : body;
}

function Toggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return <Switch value={value} onValueChange={(v) => { tap(); onChange(v); }} trackColor={{ true: colors.accent, false: colors.surface3 }} thumbColor="#fff" />;
}

function ServerCard({ url, setUrl, health, checking, err, check }: { url: string; setUrl: (s: string) => void; health: Health; checking: boolean; err: string | null; check: () => void }) {
  return (
    <View style={{ padding: 14, gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: health ? colors.green : checking ? colors.amber : colors.red }} />
        <T v="title" style={{ flex: 1 }}>{health ? 'Connected' : checking ? 'Checking…' : 'Not connected'}</T>
        {checking && <ActivityIndicator color={colors.textDim} />}
      </View>
      <TextInput
        value={url} onChangeText={setUrl} autoCapitalize="none" autoCorrect={false} keyboardType="url"
        placeholder={defaultApiBase()} placeholderTextColor={colors.textMute}
        style={{ backgroundColor: colors.surface2, borderRadius: radius.md, height: 48, paddingHorizontal: 14, color: colors.text, fontFamily: font.medium }}
      />
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button small label="Save & test" kind="accent" icon="flash" onPress={async () => { await setApiBase(url); setUrl(await getApiBase()); check(); }} style={{ flex: 1 }} />
        <Button small label="Reset" kind="ghost" onPress={async () => { await setApiBase(''); setUrl(await getApiBase()); check(); }} />
      </View>
      {err && <T v="small" style={{ color: colors.red }}>{err}</T>}
      {health && (
        <Reanimated.View entering={FadeInDown.springify().damping(16)} style={{ gap: 8 }}>
          <Service on={health.claude} label={`Claude · ${health.model}`} sub="Summaries, recap & Ask" />
          <Service on={health.elevenlabs} label="ElevenLabs Scribe + Voice" sub="Transcription, speakers & spoken recap" />
          {!!(health as any).stt && <T v="tiny">Speech-to-text: {(health as any).stt}</T>}
          {health.demo && <T v="small" style={{ color: colors.amber }}>Server is in demo mode (canned transcript & notes).</T>}
        </Reanimated.View>
      )}
    </View>
  );
}

function SignOut({ pending }: { pending: number }) {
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
    <PressScale onPress={() => { tap(); signOut(); }} scaleTo={0.97} style={[st.pill, { marginHorizontal: 16, flex: 0, borderColor: 'rgba(244,33,46,0.5)' }]}>
      <Ionicons name="log-out-outline" size={17} color={colors.red} />
      <T style={{ color: colors.red, fontFamily: font.bold, fontSize: 15 }}>Sign out</T>
    </PressScale>
  );
}

/** Bottom sheet to edit name and role. */
function EditProfile({ open, profile, onClose, onSave }: { open: boolean; profile: Profile; onClose: () => void; onSave: (p: Partial<Profile>) => void }) {
  const insets = useSafeAreaInsets();
  const [name, setName] = useState(profile.name);
  const [role, setRole] = useState(profile.role || '');
  useEffect(() => { if (open) { setName(profile.name); setRole(profile.role || ''); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal visible={open} transparent animationType="none" onRequestClose={onClose} statusBarTranslucent>
      {open && (
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1, justifyContent: 'flex-end' }}>
          <Reanimated.View entering={FadeIn.duration(200)} exiting={FadeOut.duration(160)} style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.7)' }]}>
            <Pressable style={{ flex: 1 }} onPress={onClose} />
          </Reanimated.View>
          <Reanimated.View entering={SlideInDown.springify().damping(20).stiffness(180)} exiting={SlideOutDown.duration(200)} style={[st.sheet, { paddingBottom: insets.bottom + 20 }]}>
            <View style={{ alignSelf: 'center', width: 40, height: 5, borderRadius: 3, backgroundColor: colors.surface3, marginBottom: 16 }} />
            <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 20 }}>
              <T v="h3" style={{ flex: 1, fontSize: 20 }}>Edit profile</T>
              <Pressable onPress={onClose} hitSlop={10}><Ionicons name="close" size={24} color={colors.textDim} /></Pressable>
            </View>
            <View style={{ alignItems: 'center', marginBottom: 20 }}>
              <Pop trigger={name.trim().slice(0, 2)}><Avatar name={name || 'V'} size={80} color="#3A3D42" /></Pop>
            </View>
            <Field label="Name" value={name} onChange={setName} placeholder="Your name" />
            <Field label="Role" value={role} onChange={setRole} placeholder="e.g. Sales lead at Calquors" hint="Notes pick out your own to-dos and sign follow-up emails as you." />
            <Button label="Save" icon="checkmark" onPress={() => onSave({ name: name.trim(), role: role.trim() })} style={{ marginTop: 8 }} />
          </Reanimated.View>
        </KeyboardAvoidingView>
      )}
    </Modal>
  );
}

function Field({ label, value, onChange, placeholder, hint }: { label: string; value: string; onChange: (s: string) => void; placeholder: string; hint?: string }) {
  const [focus, setFocus] = useState(false);
  return (
    <View style={{ marginBottom: 16 }}>
      <View style={[st.field, focus && { borderColor: colors.accent }]}>
        <T style={{ color: focus ? colors.accent : colors.textMute, fontFamily: font.semibold, fontSize: 12.5 }}>{label}</T>
        <TextInput value={value} onChangeText={onChange} placeholder={placeholder} placeholderTextColor={colors.textMute}
          onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
          style={{ color: colors.text, fontFamily: font.medium, fontSize: 16, padding: 0, marginTop: 4 }} />
      </View>
      {hint && <T v="tiny" style={{ marginTop: 6, paddingHorizontal: 4 }}>{hint}</T>}
    </View>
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
        <Ionicons name={icon} size={19} color={colors.white} />
      </View>
      <View style={{ flex: 1 }}>
        <T v="title" style={{ fontSize: 15 }}>{title}</T>
        <T v="tiny" style={{ fontSize: 12.5, marginTop: 2 }}>{sub}</T>
      </View>
      {children}
    </View>
  );
}

const st = StyleSheet.create({
  badge: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 11, paddingVertical: 5, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border },
  pill: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, height: 44, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bg },
  sheet: { backgroundColor: colors.bgElevated, borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingHorizontal: 20, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  field: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: colors.surface },
});
