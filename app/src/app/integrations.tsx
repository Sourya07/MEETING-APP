// Connected apps: Slack / Discord / any webhook, the team directory (who to @mention), daily task reminders,
// and the MCP endpoint so AI agents (Claude) can read meetings and post to the team.
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { goBack } from '../lib/nav';
import * as Haptics from 'expo-haptics';
import * as Clipboard from 'expo-clipboard';
import Reanimated, { FadeInDown, LinearTransition } from 'react-native-reanimated';
import { Avatar, Button, IconButton, T, tap } from '../components/ui';
import { Appear, PressScale } from '../components/motion';
import { colors, font, radius } from '../lib/theme';
import { api, getApiBase, TEAM_TARGETS, type Integrations, type Person, type TeamTarget } from '../lib/api';
import { getAuth } from '../lib/auth';
import { copyText } from '../lib/share';

const HELP: Record<TeamTarget, { placeholder: string; how: string }> = {
  slack: { placeholder: 'https://hooks.slack.com/services/…', how: 'Slack → Apps → Incoming Webhooks → Add to a channel → copy the Webhook URL.' },
  discord: { placeholder: 'https://discord.com/api/webhooks/…', how: 'Discord channel → Edit channel → Integrations → Webhooks → New webhook → Copy URL.' },
  teams: { placeholder: 'https://…logic.azure.com/workflows/…', how: 'Teams channel → ⋯ → Workflows → "Post to a channel when a webhook request is received" → copy the URL.' },
  email: { placeholder: 'hr@company.com, team@company.com', how: 'Who gets announcements by email. Task owners with an email in Team are added automatically.' },
  custom: { placeholder: 'https://your-tool.com/hook', how: 'Any https URL: Zapier, Make, n8n, Google Chat, your own server. Vinxa sends JSON.' },
};

export default function IntegrationsScreen() {
  const [cfg, setCfg] = useState<Integrations | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [mcp, setMcp] = useState<{ url: string; token: string } | null>(null);

  const load = useCallback(async () => {
    try { setCfg(await api.integrations()); setErr(null); } catch (e: any) { setErr(e.message); }
    const [base, auth] = await Promise.all([getApiBase(), getAuth()]);
    if (auth) setMcp({ url: `${base}/mcp`, token: auth.token });
  }, []);
  useEffect(() => { load(); }, [load]);

  const save = async (body: Parameters<typeof api.saveIntegrations>[0]) => {
    const next = await api.saveIntegrations(body);
    setCfg(next);
    return next;
  };

  if (!cfg) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
        {err ? <><T v="dim">{err}</T><Button small kind="ghost" label="Back" onPress={() => goBack()} /></> : <ActivityIndicator color={colors.textDim} />}
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={st.top}>
        <IconButton name="chevron-back" size={42} onPress={() => goBack()} />
        <View style={{ flex: 1 }}>
          <T v="h3">Connected apps</T>
          <T v="tiny">Send important notes and task pings to your team</T>
        </View>
      </View>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 60, gap: 14 }} keyboardShouldPersistTaps="handled">
          <PressScale onPress={() => router.push('/announcements')} scaleTo={0.97} style={[st.card, { flexDirection: 'row', alignItems: 'center', gap: 12, borderColor: colors.accent + '66' }]}>
            <View style={[st.logo, { backgroundColor: colors.accentSoft }]}><Ionicons name="megaphone" size={20} color={colors.accentBright} /></View>
            <View style={{ flex: 1 }}>
              <T v="title">Announcements</T>
              <T v="tiny">Who confirmed, link opens, tasks done, questions</T>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.textMute} />
          </PressScale>
          <SlackAgent i={0} />
          {TEAM_TARGETS.map((t, i) => <HookCard key={t.key} i={i + 1} target={t} hook={cfg[t.key]} save={save} />)}
          <Team i={6} people={cfg.people} save={save} />
          <Reminders i={7} cfg={cfg} save={save} />
          <Digest i={8} cfg={cfg} save={save} />
          {mcp && <McpCard i={9} url={mcp.url} token={mcp.token} />}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

// Quick check of a pasted link before it's sent, so a half-copied URL is caught while typing.
const LINK_OK: Partial<Record<TeamTarget, RegExp>> = {
  slack: /^https:\/\/hooks\.slack\.com\/(services|workflows|triggers)\/\S+\/\S+/,
  discord: /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d{5,}\/[\w-]{20,}/,
  teams: /^https:\/\/\S+/,
  custom: /^https:\/\/\S+/,
};
function linkState(key: TeamTarget, url: string): { ok: boolean; text: string } | null {
  const u = url.trim();
  if (!u || key === 'email') return null;
  if (LINK_OK[key]!.test(u)) return { ok: true, text: 'Link looks right' };
  if (key === 'discord' && /discord(app)?\.com\/api\/(v\d+\/)?webhooks\/?\d*\/?$/.test(u)) {
    return { ok: false, text: 'Only the start of the link was pasted. The full link has a number and a long code after /webhooks/. In Discord tap "Copy Webhook URL" again, then use Paste below.' };
  }
  if (key === 'slack' && /hooks\.slack\.com\/?(services\/?)?$/.test(u)) return { ok: false, text: 'Only the start of the Slack link was pasted. Copy the whole Webhook URL again.' };
  return { ok: false, text: `This doesn't look like a ${key === 'custom' ? 'https' : key[0].toUpperCase() + key.slice(1)} webhook link yet.` };
}

function HookCard({ i, target, hook, save }: { i: number; target: (typeof TEAM_TARGETS)[number]; hook: Integrations['slack']; save: (b: any) => Promise<Integrations> }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [name, setName] = useState(hook.name);
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const isEmail = target.key === 'email';
  const editing = !hook.connected || replacing;
  const check = linkState(target.key, url);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key); setMsg(null);
    try { await fn(); } catch (e: any) { setMsg({ ok: false, text: e.message }); Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {}); }
    finally { setBusy(null); }
  };
  const paste = async () => {
    const t = (await Clipboard.getStringAsync()).trim();
    if (!t) return setMsg({ ok: false, text: 'The clipboard is empty. Copy the webhook link first.' });
    setUrl(t); setMsg(null); tap();
  };
  const doSave = () => run('save', async () => {
    await save({ [target.key]: { url: url.trim(), name } });
    setUrl(''); setReplacing(false);
    setMsg({ ok: true, text: url.trim() ? `Connected. Tap Test to send a message to ${target.label}.` : 'Saved' });
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  });

  return (
    <Appear i={i}>
      <Reanimated.View layout={LinearTransition.springify().damping(18)} style={st.card}>
        <Pressable onPress={() => { tap(); setOpen((o) => !o); }} style={st.cardHead}>
          <View style={[st.logo, { backgroundColor: target.color + '22' }]}>
            <Ionicons name={target.icon as any} size={22} color={target.color} />
          </View>
          <View style={{ flex: 1 }}>
            <T v="title">{target.label}</T>
            <T v="tiny" style={{ color: hook.connected ? colors.green : colors.textMute }}>
              {hook.connected ? `Connected${hook.name ? ` · ${isEmail ? '' : '#'}${hook.name}` : ''} · ${hook.hint}` : 'Not connected'}
            </T>
          </View>
          <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textMute} />
        </Pressable>
        {open && (
          <Reanimated.View entering={FadeInDown.springify().damping(18)} style={{ gap: 10, paddingTop: 4 }}>
            {hook.connected && (
              <View style={st.okBox}>
                <Ionicons name="checkmark-circle" size={18} color={colors.green} />
                <T v="small" style={{ flex: 1, color: colors.text }}>
                  {isEmail ? `Sending to ${hook.hint}` : `Working: posts go to ${hook.name ? `#${hook.name}` : 'your channel'}`}
                </T>
              </View>
            )}
            {editing && <T v="tiny" style={{ lineHeight: 16 }}>{HELP[target.key].how}</T>}
            {isEmail && (hook as any).available === false && (
              <T v="tiny" style={{ color: colors.amber, lineHeight: 16 }}>Email isn't set up on the server yet: add SMTP_URL to backend/.env (e.g. Gmail with an app password).</T>
            )}
            {editing && (
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                <TextInput value={url} onChangeText={(v) => { setUrl(v); setMsg(null); }} placeholder={HELP[target.key].placeholder}
                  placeholderTextColor={colors.textMute} autoCapitalize="none" autoCorrect={false} keyboardType={isEmail ? 'email-address' : 'url'}
                  style={[st.field, { flex: 1 }, check && { borderWidth: 1, borderColor: check.ok ? colors.green : colors.amber }]} />
                {!isEmail && <Button small kind="ghost" label="Paste" icon="clipboard-outline" onPress={paste} />}
              </View>
            )}
            {editing && check && <T v="tiny" style={{ color: check.ok ? colors.green : colors.amber, lineHeight: 16 }}>{check.ok ? '✓ ' : ''}{check.text}</T>}
            <TextInput value={name} onChangeText={(v) => { setName(v); setMsg(null); }} placeholder={target.key === 'custom' ? 'Name (e.g. Zapier)' : isEmail ? 'Label (e.g. HR list)' : 'Channel name (e.g. team-sales)'}
              placeholderTextColor={colors.textMute} autoCapitalize="none" style={st.field} />
            <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
              {(editing || name !== hook.name) && (
                <Button small kind="accent" label={url.trim() || !hook.connected ? (hook.connected ? 'Save new link' : 'Connect') : 'Save name'} icon="checkmark" loading={busy === 'save'}
                  disabled={(editing && !url.trim() && !hook.connected) || (!!check && !check.ok)} style={{ flex: 1 }} onPress={doSave} />
              )}
              {hook.connected && !replacing && (
                <Button small kind="ghost" label="Test" icon="paper-plane" loading={busy === 'test'} style={{ flex: 1 }}
                  onPress={() => run('test', async () => { await api.testIntegration(target.key); setMsg({ ok: true, text: `Test message sent to ${target.label}. Check the channel.` }); Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {}); })} />
              )}
              {hook.connected && (
                <Button small kind="ghost" label={replacing ? 'Keep current' : isEmail ? 'Change' : 'Change link'} onPress={() => { tap(); setReplacing((r) => !r); setUrl(''); setMsg(null); }} />
              )}
              {hook.connected && !replacing && (
                <Button small kind="ghost" label="Remove" loading={busy === 'rm'} onPress={() => run('rm', async () => { await save({ [target.key]: null }); setMsg(null); })} />
              )}
            </View>
            {msg && <T v="small" style={{ color: msg.ok ? colors.green : colors.red }}>{msg.text}</T>}
          </Reanimated.View>
        )}
      </Reanimated.View>
    </Appear>
  );
}

function Team({ i, people, save }: { i: number; people: Person[]; save: (b: any) => Promise<Integrations> }) {
  const [list, setList] = useState<Person[]>(people);
  const [editing, setEditing] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(list) !== JSON.stringify(people);
  const set = (k: number, patch: Partial<Person>) => setList((l) => l.map((p, j) => (j === k ? { ...p, ...patch } : p)));

  return (
    <Appear i={i}>
      <View style={st.card}>
        <View style={st.cardHead}>
          <View style={[st.logo, { backgroundColor: colors.accentSoft }]}><Ionicons name="people" size={20} color={colors.accentBright} /></View>
          <View style={{ flex: 1 }}>
            <T v="title">Team</T>
            <T v="tiny">Task owners with an ID here get @mentioned, so Slack / Discord notifies them</T>
          </View>
        </View>
        {list.map((p, k) => (
          <Reanimated.View key={k} layout={LinearTransition.springify().damping(18)} style={st.person}>
            <Pressable onPress={() => { tap(); setEditing(editing === k ? null : k); }} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Avatar name={p.name || '?'} size={34} ring={false} />
              <View style={{ flex: 1 }}>
                <T v="title" style={{ fontSize: 15 }}>{p.name || 'New person'}</T>
                <T v="tiny">{[p.slack && 'Slack', p.discord && 'Discord', p.email && 'Email'].filter(Boolean).join(' · ') || 'No IDs yet'}</T>
              </View>
              <Pressable hitSlop={8} onPress={() => { tap(); setList((l) => l.filter((_, j) => j !== k)); setEditing(null); }}>
                <Ionicons name="trash-outline" size={18} color={colors.textMute} />
              </Pressable>
            </Pressable>
            {editing === k && (
              <Reanimated.View entering={FadeInDown.springify().damping(18)} style={{ gap: 8, marginTop: 10 }}>
                <TextInput value={p.name} onChangeText={(v) => set(k, { name: v })} placeholder="Name as said in meetings (e.g. Priya)" placeholderTextColor={colors.textMute} style={st.field} />
                <TextInput value={p.slack} onChangeText={(v) => set(k, { slack: v })} placeholder="Slack member ID (e.g. U04AB12CD)" placeholderTextColor={colors.textMute} autoCapitalize="characters" style={st.field} />
                <TextInput value={p.discord} onChangeText={(v) => set(k, { discord: v })} placeholder="Discord user ID (numbers)" placeholderTextColor={colors.textMute} keyboardType="number-pad" style={st.field} />
                <TextInput value={p.email} onChangeText={(v) => set(k, { email: v })} placeholder="Email (sent to your webhook)" placeholderTextColor={colors.textMute} autoCapitalize="none" keyboardType="email-address" style={st.field} />
                <T v="tiny" style={{ lineHeight: 16 }}>Slack: open their profile → ⋮ → Copy member ID. Discord: turn on Developer Mode, then right-click the name → Copy User ID.</T>
              </Reanimated.View>
            )}
          </Reanimated.View>
        ))}
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
          <Button small kind="ghost" label="Add person" icon="person-add" style={{ flex: 1 }} onPress={() => { setList((l) => [...l, { name: '' }]); setEditing(list.length); }} />
          {dirty && (
            <Button small kind="accent" label="Save team" icon="checkmark" loading={busy} style={{ flex: 1 }}
              onPress={async () => { setBusy(true); try { const n = await save({ people: list }); setList(n.people); setEditing(null); } catch (e: any) { alert(e.message); } setBusy(false); }} />
          )}
        </View>
      </View>
    </Appear>
  );
}

function Reminders({ i, cfg, save }: { i: number; cfg: Integrations; save: (b: any) => Promise<Integrations> }) {
  const [sending, setSending] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const r = cfg.reminders;
  const anyConnected = TEAM_TARGETS.some((t) => cfg[t.key].connected);
  const hourLabel = (h: number) => `${((h + 11) % 12) + 1}:00 ${h < 12 ? 'AM' : 'PM'}`;
  return (
    <Appear i={i}>
      <View style={st.card}>
        <View style={st.cardHead}>
          <View style={[st.logo, { backgroundColor: colors.amberSoft }]}><Ionicons name="alarm" size={20} color={colors.amber} /></View>
          <View style={{ flex: 1 }}>
            <T v="title">Daily task reminders</T>
            <T v="tiny">Every day, ping each person about their pending tasks</T>
          </View>
          <Switch value={r.enabled} disabled={!anyConnected} onValueChange={(v) => { tap(); save({ reminders: { enabled: v, hour: r.hour } }); }} trackColor={{ true: colors.accent, false: colors.surface3 }} thumbColor="#fff" />
        </View>
        {r.enabled && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 6 }}>
            <IconButton name="remove" size={36} onPress={() => save({ reminders: { enabled: true, hour: (r.hour + 23) % 24 } })} />
            <T v="title" style={{ flex: 1, textAlign: 'center' }}>{hourLabel(r.hour)}</T>
            <IconButton name="add" size={36} onPress={() => save({ reminders: { enabled: true, hour: (r.hour + 1) % 24 } })} />
          </View>
        )}
        <Button small kind="ghost" label="Remind everyone now" icon="notifications" loading={sending} disabled={!anyConnected} style={{ marginTop: 12 }}
          onPress={async () => {
            setSending(true); setMsg(null);
            try {
              const x = await api.remindTasks();
              setMsg(x.nothing ? 'No pending tasks – nothing to send' : `Sent ${x.count} task${x.count === 1 ? '' : 's'}${x.mentioned.length ? ` · pinged ${x.mentioned.join(', ')}` : ''}`);
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
            } catch (e: any) { setMsg(e.message); }
            setSending(false);
          }} />
        {!!msg && <T v="small" style={{ marginTop: 8 }}>{msg}</T>}
        {!anyConnected && <T v="tiny" style={{ marginTop: 8 }}>Connect an app above first.</T>}
      </View>
    </Appear>
  );
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function Digest({ i, cfg, save }: { i: number; cfg: Integrations; save: (b: any) => Promise<Integrations> }) {
  const d = cfg.digest;
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [channels, setChannels] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => { api.slackChannels().then((r) => setChannels(r.channels.filter((c) => c.member))).catch(() => {}); }, []);
  const set = (patch: Partial<Integrations['digest']>) => save({ digest: { ...d, ...patch } }).catch((e) => setMsg(e.message));
  const hourLabel = (h: number) => `${((h + 11) % 12) + 1} ${h < 12 ? 'AM' : 'PM'}`;
  return (
    <Appear i={i}>
      <View style={st.card}>
        <View style={st.cardHead}>
          <View style={[st.logo, { backgroundColor: colors.greenSoft }]}><Ionicons name="calendar" size={20} color={colors.green} /></View>
          <View style={{ flex: 1 }}>
            <T v="title">Weekly digest</T>
            <T v="tiny">AI summary of the week's meetings, decisions and open tasks</T>
          </View>
          <Switch value={d.enabled} onValueChange={(v) => { tap(); set({ enabled: v }); }} trackColor={{ true: colors.accent, false: colors.surface3 }} thumbColor="#fff" />
        </View>
        {d.enabled && (
          <Reanimated.View entering={FadeInDown.springify().damping(18)} style={{ gap: 10, marginTop: 4 }}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
              {DAYS.map((name, k) => (
                <Pressable key={name} onPress={() => { tap(); set({ day: k }); }} style={[st.pill, d.day === k && st.pillOn]}>
                  <T v="small" style={{ color: d.day === k ? colors.black : colors.text }}>{name}</T>
                </Pressable>
              ))}
            </ScrollView>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <IconButton name="remove" size={34} onPress={() => set({ hour: (d.hour + 23) % 24 })} />
              <T v="title" style={{ flex: 1, textAlign: 'center' }}>{DAYS[d.day]} · {hourLabel(d.hour)}</T>
              <IconButton name="add" size={34} onPress={() => set({ hour: (d.hour + 1) % 24 })} />
            </View>
            {channels.length > 0 && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                <Pressable onPress={() => set({ slackChannel: '' })} style={[st.pill, !d.slackChannel && st.pillOn]}><T v="small" style={{ color: !d.slackChannel ? colors.black : colors.text }}>Connected apps only</T></Pressable>
                {channels.map((c) => (
                  <Pressable key={c.id} onPress={() => set({ slackChannel: c.id })} style={[st.pill, d.slackChannel === c.id && st.pillOn]}>
                    <T v="small" style={{ color: d.slackChannel === c.id ? colors.black : colors.text }}>+ #{c.name}</T>
                  </Pressable>
                ))}
              </ScrollView>
            )}
            <T v="tiny">Goes to every connected app{d.slackChannel ? ' and the Slack channel' : ''}.</T>
          </Reanimated.View>
        )}
        <Button small kind="ghost" label="Send this week's digest now" icon="paper-plane" loading={busy} style={{ marginTop: 12 }}
          onPress={async () => {
            setBusy(true); setMsg(null);
            try { const r = await api.sendDigest(); setMsg(r.nothing ? 'No meetings in the last 7 days' : `Sent to ${r.sent.join(', ')}`); }
            catch (e: any) { setMsg(e.message); }
            setBusy(false);
          }} />
        {!!msg && <T v="small" style={{ marginTop: 8 }}>{msg}</T>}
      </View>
    </Appear>
  );
}

function SlackAgent({ i }: { i: number }) {
  const [st8, setSt8] = useState<{ enabled: boolean; links: { slack: string; at: string }[] } | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(() => api.slackAgent().then(setSt8).catch(() => {}), []);
  useEffect(() => { load(); }, [load]);
  // refresh while a code is showing, to flip to "Connected" once it's used in Slack
  useEffect(() => { if (!code) return; const t = setInterval(load, 4000); return () => clearInterval(t); }, [code, load]);
  useEffect(() => { if (code && st8?.links.length) { setCode(null); Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {}); } }, [st8?.links.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const linked = !!st8?.links.length;
  return (
    <Appear i={i}>
      <View style={st.card}>
        <View style={st.cardHead}>
          <View style={[st.logo, { backgroundColor: '#E01E5A22' }]}><Ionicons name="chatbubbles" size={20} color="#E01E5A" /></View>
          <View style={{ flex: 1 }}>
            <T v="title">Vinxa agent in Slack</T>
            <T v="tiny" style={{ color: linked ? colors.green : colors.textMute }}>
              {!st8 ? '…' : !st8.enabled ? 'Not set up on the server yet' : linked ? `Connected · ${st8.links.length} Slack account${st8.links.length > 1 ? 's' : ''}` : 'Ask about your meetings from Slack'}
            </T>
          </View>
        </View>
        <T v="tiny" style={{ lineHeight: 16 }}>Type <T v="tiny" style={{ color: colors.text, fontFamily: font.bold }}>/vinxa transcript of the last meeting</T>, @mention it or DM it. It answers with transcripts, decisions, tasks and compliance results.</T>
        {st8 && !st8.enabled && <T v="tiny" style={{ color: colors.amber, marginTop: 8, lineHeight: 16 }}>Server admin: create the Slack app (see SLACK_BOT.md in the repo), then set SLACK_BOT_TOKEN and SLACK_SIGNING_SECRET.</T>}
        {code && (
          <Reanimated.View entering={FadeInDown.springify().damping(16)} style={{ alignItems: 'center', marginTop: 12, gap: 6 }}>
            <T v="tiny">In Slack, type:</T>
            <Pressable onPress={async () => { await copyText(`/vinxa connect ${code}`); tap(); setCopied(true); setTimeout(() => setCopied(false), 1500); }} style={[st.code, { alignItems: 'center', width: '100%' }]}>
              <T style={{ color: colors.white, fontFamily: font.heavy, fontSize: 22, letterSpacing: 1 }}>/vinxa connect {code}</T>
              <T v="tiny" style={{ color: copied ? colors.green : colors.accentBright, marginTop: 4 }}>{copied ? 'Copied' : 'Tap to copy · valid 15 minutes'}</T>
            </Pressable>
          </Reanimated.View>
        )}
        {st8?.enabled && (
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
            <Button small kind={linked ? 'ghost' : 'accent'} icon="key" label={linked ? 'Connect another' : 'Get connect code'} loading={busy} style={{ flex: 1 }}
              onPress={async () => { setBusy(true); setMsg(null); try { setCode((await api.slackAgentCode()).code); } catch (e: any) { setMsg(e.message); } setBusy(false); }} />
            {linked && <Button small kind="ghost" label="Disconnect" onPress={async () => { await api.slackAgentUnlink(); load(); }} />}
          </View>
        )}
        {!!msg && <T v="small" style={{ color: colors.red, marginTop: 8 }}>{msg}</T>}
      </View>
    </Appear>
  );
}

function McpCard({ i, url, token }: { i: number; url: string; token: string }) {
  const [copied, setCopied] = useState<string | null>(null);
  const cmd = `claude mcp add --transport http vinxa ${url} --header "Authorization: Bearer ${token}"`;
  const copy = async (key: string, v: string) => { await copyText(v); tap(); setCopied(key); setTimeout(() => setCopied(null), 1500); };
  return (
    <Appear i={i}>
      <View style={st.card}>
        <View style={st.cardHead}>
          <View style={[st.logo, { backgroundColor: 'rgba(217,119,87,0.16)' }]}><Ionicons name="sparkles" size={20} color="#D97757" /></View>
          <View style={{ flex: 1 }}>
            <T v="title">Use Vinxa from Claude (MCP)</T>
            <T v="tiny">Ask an AI agent: “send yesterday’s decisions to Slack and remind Priya”</T>
          </View>
        </View>
        <T v="tiny" style={{ lineHeight: 16, marginTop: 4 }}>Tools: list_meetings, get_meeting, list_pending_tasks, send_to_team, remind_pending_tasks. Only your meetings are visible with your key.</T>
        <Pressable onPress={() => copy('cmd', cmd)} style={st.code}>
          <T style={{ color: colors.text, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 11.5 }} numberOfLines={3}>{`claude mcp add --transport http vinxa ${url} --header "Authorization: Bearer ••••"`}</T>
          <T v="tiny" style={{ color: copied === 'cmd' ? colors.green : colors.accentBright, marginTop: 6 }}>{copied === 'cmd' ? 'Copied' : 'Tap to copy the command (includes your key)'}</T>
        </Pressable>
        <T v="tiny" style={{ color: colors.amber, marginTop: 8 }}>Your key works like a password. Share it only with your own AI tools.</T>
      </View>
    </Appear>
  );
}

const st = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, padding: 14 },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 6 },
  logo: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  okBox: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.greenSoft, borderRadius: radius.md, padding: 10 },
  field: { backgroundColor: colors.surface2, borderRadius: radius.md, height: 46, paddingHorizontal: 14, color: colors.text, fontFamily: font.medium, fontSize: 14 },
  person: { paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  pill: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: radius.pill, backgroundColor: colors.surface2 },
  pillOn: { backgroundColor: colors.white },
  code: { backgroundColor: colors.bg, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, padding: 12, marginTop: 10 },
});
