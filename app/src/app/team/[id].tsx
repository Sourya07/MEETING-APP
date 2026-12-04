// "Send to team": an announcement about one meeting. The AI writes the important points (edit by hand or by chat,
// or start from a template); post it to Slack channels via the Vinxa bot (with ✅ Got it / Mark done buttons and
// tracking) and/or Slack, Discord, Teams, email or a webhook – each in its own language, now, later, or after approval.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack } from '../../lib/nav';
import * as Haptics from 'expo-haptics';
import Reanimated, { FadeIn, FadeInDown, LinearTransition } from 'react-native-reanimated';
import { Avatar, Button, IconButton, PriorityTag, T, tap } from '../../components/ui';
import { Appear, PressScale } from '../../components/motion';
import { colors, font, radius } from '../../lib/theme';
import { api, TEAM_TARGETS, type Destination, type Person, type SlackChannel, type TeamUpdate } from '../../lib/api';
import { LANGUAGES } from '../../lib/languages';
import { findPerson, pingWhere } from '../../lib/team';
import { timeAgo } from '../../lib/format';
import type { Segment, Session } from '../../lib/types';

const QUICK = ['Shorter', 'Only decisions', 'More detail', 'Friendlier tone', 'Bullet points only'];
const TEMPLATES: { label: string; icon: any; instruction: string }[] = [
  { label: 'All-hands summary', icon: 'megaphone', instruction: 'Rewrite as an all-hands announcement for the whole company: a friendly opening line, what was decided, what changes for everyone, and what people need to do.' },
  { label: 'Policy update', icon: 'document-text', instruction: 'Rewrite as an HR policy update: what is changing, from when, who it applies to, and what employees must do. Formal and clear.' },
  { label: 'Client call brief', icon: 'briefcase', instruction: 'Rewrite as a client call brief for the account team: client situation, what was agreed, risks, and next steps.' },
  { label: 'Daily standup', icon: 'sunny', instruction: 'Rewrite as a short standup update: done, doing next, blockers. Three short sections.' },
];
const NUDGE = [{ h: 0, label: 'Off' }, { h: 4, label: '4 h' }, { h: 24, label: '24 h' }, { h: 48, label: '2 days' }];
const at9 = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(9, 0, 0, 0); return d; };
const nextMonday = () => { const d = at9(1); while (d.getDay() !== 1) d.setDate(d.getDate() + 1); return d; };
const WHEN: { key: string; label: string; at: () => Date | null }[] = [
  { key: 'now', label: 'Now', at: () => null },
  { key: '1h', label: 'In 1 hour', at: () => new Date(Date.now() + 3600_000) },
  { key: 'tom', label: 'Tomorrow 9 AM', at: () => at9(1) },
  { key: 'mon', label: 'Monday 9 AM', at: nextMonday },
];
const langShort = (code?: string | null) => (code ? LANGUAGES.find((l) => l.code === code)?.flag + ' ' + LANGUAGES.find((l) => l.code === code)?.label : 'As written');
const nextLang = (code?: string | null) => { const order = [null, ...LANGUAGES.map((l) => l.code)]; return order[(order.indexOf((code ?? null) as any) + 1) % order.length] as string | null; };

export default function TeamUpdateScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [info, setInfo] = useState<TeamUpdate | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [text, setText] = useState('');
  const [history, setHistory] = useState<string[]>([]); // earlier versions, for undo
  const [writing, setWriting] = useState<string | null>(null); // what the AI is doing right now
  const [ask, setAsk] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [notify, setNotify] = useState(true);
  // where it goes: key "slackbot:C123" or a webhook type → destination with its own language
  const [dests, setDests] = useState<Record<string, Destination>>({});
  const [channels, setChannels] = useState<SlackChannel[] | null>(null);
  const [botOn, setBotOn] = useState(false);
  const [showAllChannels, setShowAllChannels] = useState(false);
  const [ack, setAck] = useState(true);
  const [nudgeH, setNudgeH] = useState(24);
  const [when, setWhen] = useState('now');
  const [approver, setApprover] = useState<Person | null>(null);
  const [quotes, setQuotes] = useState(false);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const textRef = useRef('');
  textRef.current = text;

  const aiWrite = useCallback(async (instruction = '', base?: string) => {
    if (!id) return;
    setWriting(instruction ? instruction : 'Writing the important points…');
    try {
      const r = await api.draftTeamUpdate(id, base ?? '', instruction);
      const prev = textRef.current;
      if (prev.trim() && prev !== r.text) setHistory((h) => [...h.slice(-9), prev]);
      setText(r.text);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } catch (e: any) { setErr(e.message); }
    finally { setWriting(null); }
  }, [id]);

  useEffect(() => {
    if (!id) return;
    (async () => {
      try {
        const [u, s] = await Promise.all([api.teamUpdate(id), api.getSession(id)]);
        setInfo(u); setSession(s); setText(u.text);
        setPicked(new Set(u.actions.map((a) => a.id)));
        setDests(Object.fromEntries(u.connected.map((t) => [t, { type: t, lang: null }])));
        api.slackChannels().then((r) => { setBotOn(r.enabled); setChannels(r.channels); }).catch(() => setChannels([]));
        if (u.ai) aiWrite('', ''); // replace the quick draft with an AI one, important points only
      } catch (e: any) { setErr(e.message); }
    })();
  }, [id, aiWrite]);

  const lines: Segment[] = useMemo(() => (session?.transcript?.length ? session.transcript : session?.liveTranscript || []), [session]);
  const speaker = (sid: string) => session?.speakers.find((x) => x.id === sid)?.name || sid;
  const quote = (g: Segment) => {
    tap();
    setText((t) => `${t.trimEnd()}\n\n> “${g.text.trim()}” — ${speaker(g.speaker)}`);
  };

  const revise = (instruction: string) => {
    if (!instruction.trim() || writing) return;
    setAsk('');
    aiWrite(instruction.trim(), text);
  };
  const undo = () => {
    if (!history.length) return;
    tap();
    setText(history[history.length - 1]);
    setHistory(history.slice(0, -1));
  };

  const toggleDest = (key: string, d: Destination) => { tap(); setDests((x) => { const n = { ...x }; if (n[key]) delete n[key]; else n[key] = d; return n; }); };
  const cycleLang = (key: string) => { tap(); setDests((x) => ({ ...x, [key]: { ...x[key], lang: nextLang(x[key].lang) } })); };
  const hasBot = Object.values(dests).some((d) => d.type === 'slackbot');

  const send = async () => {
    if (!id || !Object.keys(dests).length) return;
    setSending(true); setResult(null);
    try {
      const at = WHEN.find((w) => w.key === when)!.at();
      const a = await api.createAnnouncement({
        sessionId: id, text, actionIds: notify ? [...picked] : [], destinations: Object.values(dests),
        ackRequired: ack, nudgeAfterHours: ack ? nudgeH : 0, scheduleAt: at ? at.toISOString() : null,
        approver: approver?.slack ? { name: approver.name, slack: approver.slack } : null,
      });
      Haptics.notificationAsync(a.status === 'failed' ? Haptics.NotificationFeedbackType.Error : Haptics.NotificationFeedbackType.Success).catch(() => {});
      router.replace(`/announcements/${a.id}`);
    } catch (e: any) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      setResult({ ok: false, msg: e.message });
    } finally { setSending(false); }
  };

  if (!info) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
        {err ? <><T v="dim">{err}</T><Button small kind="ghost" label="Back" onPress={() => goBack()} /></> : <ActivityIndicator color={colors.textDim} />}
      </SafeAreaView>
    );
  }

  const none = info.connected.length === 0 && !botOn;
  const chList = (channels || []).filter((c) => showAllChannels || c.member || dests[`slackbot:${c.id}`]);
  const approvers = info.people.filter((p) => p.slack);
  const people: Person[] = info.people;

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={st.top}>
        <IconButton name="chevron-back" size={42} onPress={() => goBack()} />
        <View style={{ flex: 1 }}>
          <T v="h3">Announce to team</T>
          <T v="tiny" numberOfLines={1}>{session?.notes?.title || session?.title}</T>
        </View>
        {history.length > 0 && <IconButton name="arrow-undo" size={42} onPress={undo} />}
      </View>

      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 30, gap: 18 }} keyboardShouldPersistTaps="handled">
          {/* the message */}
          <Appear i={0}>
            <View style={st.editor}>
              <View style={st.editorHead}>
                <Ionicons name="sparkles" size={15} color={colors.accentBright} />
                <T v="small" style={{ flex: 1, color: colors.accentBright, fontFamily: font.semibold }}>Important points only · tap to edit</T>
                {info.ai && !writing && (
                  <Pressable onPress={() => aiWrite('', '')} hitSlop={8}><T v="tiny" style={{ color: colors.textDim }}>Rewrite</T></Pressable>
                )}
              </View>
              {writing ? (
                <Reanimated.View entering={FadeIn} style={{ paddingVertical: 28, alignItems: 'center', gap: 10 }}>
                  <ActivityIndicator color={colors.accentBright} />
                  <T v="small">{writing}</T>
                </Reanimated.View>
              ) : (
                <TextInput
                  value={text} onChangeText={setText} multiline textAlignVertical="top" scrollEnabled={false}
                  placeholder="Write the update for your team…" placeholderTextColor={colors.textMute}
                  style={st.input}
                />
              )}
            </View>
          </Appear>

          {/* chat with the AI to change it */}
          {info.ai && (
            <Appear i={1}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginBottom: 8 }}>
                {TEMPLATES.map((t) => (
                  <PressScale key={t.label} onPress={() => { tap(); revise(t.instruction); }} scaleTo={0.94} style={[st.quick, { flexDirection: 'row', alignItems: 'center', gap: 6, borderColor: colors.accent + '66' }]}>
                    <Ionicons name={t.icon} size={14} color={colors.accentBright} />
                    <T v="small" style={{ color: colors.text }}>{t.label}</T>
                  </PressScale>
                ))}
              </ScrollView>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                {QUICK.map((q) => (
                  <PressScale key={q} onPress={() => { tap(); revise(q); }} scaleTo={0.94} style={st.quick}>
                    <T v="small" style={{ color: colors.text }}>{q}</T>
                  </PressScale>
                ))}
              </ScrollView>
              <View style={st.chat}>
                <TextInput
                  value={ask} onChangeText={setAsk} placeholder="Tell AI what to change…" placeholderTextColor={colors.textMute}
                  style={st.chatInput} onSubmitEditing={() => revise(ask)} returnKeyType="send"
                />
                <IconButton name="arrow-up" size={38} bg={ask.trim() ? colors.accent : colors.surface3} color={colors.white} iconSize={18} onPress={() => revise(ask)} />
              </View>
            </Appear>
          )}

          {/* quote transcript lines */}
          {lines.length > 0 && (
            <Appear i={2}>
              <Pressable onPress={() => { tap(); setQuotes((q) => !q); }} style={st.rowHead}>
                <Ionicons name="chatbox-ellipses-outline" size={18} color={colors.text} />
                <T v="title" style={{ flex: 1, fontSize: 15 }}>Quote from the transcript</T>
                <Ionicons name={quotes ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textMute} />
              </Pressable>
              {quotes && (
                <Reanimated.View entering={FadeInDown.springify().damping(18)} layout={LinearTransition} style={st.box}>
                  {lines.slice(0, 80).map((g) => (
                    <Pressable key={g.id} onPress={() => quote(g)} style={({ pressed }) => [st.line, pressed && { backgroundColor: colors.surface2 }]}>
                      <T v="tiny" style={{ width: 70, color: colors.accentBright }} numberOfLines={1}>{speaker(g.speaker)}</T>
                      <T v="small" style={{ flex: 1, color: colors.text }} numberOfLines={3}>{g.text}</T>
                      <Ionicons name="add-circle-outline" size={18} color={colors.textMute} />
                    </Pressable>
                  ))}
                </Reanimated.View>
              )}
            </Appear>
          )}

          {/* who gets notified */}
          {info.actions.length > 0 && (
            <Appear i={3}>
              <View style={st.rowHead}>
                <Ionicons name="notifications-outline" size={18} color={colors.text} />
                <T v="title" style={{ flex: 1, fontSize: 15 }}>Notify people about their tasks</T>
                <Pressable onPress={() => { tap(); setNotify((n) => !n); }} hitSlop={8}>
                  <Ionicons name={notify ? 'toggle' : 'toggle-outline'} size={34} color={notify ? colors.accent : colors.textMute} />
                </Pressable>
              </View>
              {notify && (
                <View style={st.box}>
                  {info.actions.map((a) => {
                    const on = picked.has(a.id);
                    const p = findPerson(people, a.owner);
                    const where = pingWhere(p);
                    return (
                      <Pressable key={a.id} onPress={() => { tap(); setPicked((s) => { const n = new Set(s); on ? n.delete(a.id) : n.add(a.id); return n; }); }} style={st.task}>
                        <Ionicons name={on ? 'checkbox' : 'square-outline'} size={22} color={on ? colors.accent : colors.textMute} />
                        <Avatar name={a.owner} size={30} ring={false} />
                        <View style={{ flex: 1 }}>
                          <T v="small" style={{ color: colors.text }} numberOfLines={2}>{a.task}</T>
                          <T v="tiny" style={{ marginTop: 2, color: where ? colors.green : colors.textMute }}>
                            {where ? `@${p!.name} · pinged on ${where}` : `${a.owner} · add them in Team to ping`}
                          </T>
                        </View>
                        <PriorityTag p={a.priority} />
                      </Pressable>
                    );
                  })}
                  <Pressable onPress={() => router.push('/integrations')} style={{ paddingVertical: 10, alignItems: 'center' }}>
                    <T v="tiny" style={{ color: colors.accentBright }}>Edit team (Slack / Discord IDs)</T>
                  </Pressable>
                </View>
              )}
            </Appear>
          )}

          {/* where */}
          <Appear i={4}>
            <T v="eyebrow" style={{ color: colors.textMute, marginBottom: 10 }}>Post to</T>
            {none ? (
              <PressScale onPress={() => router.push('/integrations')} scaleTo={0.97} style={[st.box, { padding: 16, flexDirection: 'row', alignItems: 'center', gap: 12 }]}>
                <Ionicons name="link" size={20} color={colors.accentBright} />
                <View style={{ flex: 1 }}>
                  <T v="title" style={{ fontSize: 15 }}>Connect Slack, Discord, Teams or email</T>
                  <T v="tiny">Takes a minute. Paste the webhook link once.</T>
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.textMute} />
              </PressScale>
            ) : (
              <View style={st.box}>
                {botOn && (
                  <>
                    <View style={st.groupHead}>
                      <Ionicons name="logo-slack" size={15} color="#E01E5A" />
                      <T v="tiny" style={{ flex: 1, fontFamily: font.bold, color: colors.textDim }}>SLACK CHANNELS · with ✅ buttons & tracking</T>
                      {!!channels?.length && <Pressable onPress={() => setShowAllChannels((v) => !v)} hitSlop={8}><T v="tiny" style={{ color: colors.accentBright }}>{showAllChannels ? 'Fewer' : 'All channels'}</T></Pressable>}
                    </View>
                    {channels === null && <ActivityIndicator color={colors.textDim} style={{ padding: 10 }} />}
                    {chList.map((c) => {
                      const key = `slackbot:${c.id}`;
                      const d = dests[key];
                      return (
                        <DestRow key={key} on={!!d} icon={c.private ? 'lock-closed' : 'chatbubbles'} color="#E01E5A" label={`#${c.name}`} sub={`${c.members} members${c.member ? '' : ' · bot not in channel'}`}
                          lang={d?.lang} onToggle={() => toggleDest(key, { type: 'slackbot', channel: c.id, channelName: c.name, lang: null })} onLang={() => cycleLang(key)} />
                      );
                    })}
                    {channels?.length === 0 && <T v="tiny" style={{ padding: 12 }}>No channels found. Invite the bot with /invite @Vinxa.</T>}
                  </>
                )}
                {info.connected.length > 0 && (
                  <View style={st.groupHead}>
                    <Ionicons name="git-network-outline" size={15} color={colors.textDim} />
                    <T v="tiny" style={{ flex: 1, fontFamily: font.bold, color: colors.textDim }}>CONNECTED APPS · delivery + link opens</T>
                  </View>
                )}
                {TEAM_TARGETS.filter((t) => info.connected.includes(t.key)).map((t) => (
                  <DestRow key={t.key} on={!!dests[t.key]} icon={t.icon} color={t.color} label={t.label} sub={t.key === 'email' ? 'Recipients + task owners' : 'Webhook'}
                    lang={dests[t.key]?.lang} onToggle={() => toggleDest(t.key, { type: t.key, lang: null })} onLang={() => cycleLang(t.key)} />
                ))}
              </View>
            )}
          </Appear>

          {/* tracking, timing, approval */}
          {!none && (
            <Appear i={5}>
              <View style={[st.box, { padding: 14, gap: 14 }]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <Ionicons name="checkmark-done-circle" size={20} color={colors.green} />
                  <View style={{ flex: 1 }}>
                    <T v="title" style={{ fontSize: 15 }}>Ask people to confirm</T>
                    <T v="tiny">{hasBot ? 'Adds a ✅ Got it button and tracks who pressed it' : 'Works on Slack channels posted by the Vinxa bot'}</T>
                  </View>
                  <Pressable onPress={() => { tap(); setAck((v) => !v); }} hitSlop={8}>
                    <Ionicons name={ack ? 'toggle' : 'toggle-outline'} size={34} color={ack ? colors.accent : colors.textMute} />
                  </Pressable>
                </View>
                {ack && hasBot && (
                  <Choice label="Nudge people who haven't confirmed after" items={NUDGE.map((n) => ({ key: String(n.h), label: n.label }))} value={String(nudgeH)} onChange={(k) => setNudgeH(Number(k))} />
                )}
                <Choice label="Send" items={WHEN.map((w) => ({ key: w.key, label: w.label }))} value={when} onChange={setWhen} />
                {botOn && (
                  <Choice label="Approval before posting" items={[{ key: '', label: 'Not needed' }, ...approvers.map((p) => ({ key: p.slack!, label: p.name }))]}
                    value={approver?.slack || ''} onChange={(k) => setApprover(approvers.find((p) => p.slack === k) || null)} />
                )}
                {botOn && !approvers.length && <T v="tiny">To use approval, add the approver with their Slack ID in Connected apps → Team.</T>}
              </View>
            </Appear>
          )}

          {result && (
            <Reanimated.View entering={FadeInDown.springify().damping(16)} style={[st.result, { borderColor: result.ok ? colors.green : colors.red, backgroundColor: result.ok ? colors.greenSoft : colors.redSoft }]}>
              <Ionicons name={result.ok ? 'checkmark-circle' : 'alert-circle'} size={20} color={result.ok ? colors.green : colors.red} />
              <T v="small" style={{ flex: 1, color: colors.text }}>{result.msg}</T>
            </Reanimated.View>
          )}

          {info.pushes.length > 0 && (
            <Pressable onPress={() => router.push('/announcements')}>
              <T v="tiny" style={{ textAlign: 'center' }}>
                Last sent {timeAgo(info.pushes[info.pushes.length - 1].at)}{info.pushes[info.pushes.length - 1].via === 'mcp' ? ' by an AI agent (MCP)' : ''} · <T v="tiny" style={{ color: colors.accentBright }}>See announcements</T>
              </T>
            </Pressable>
          )}
        </ScrollView>

        <View style={st.footer}>
          <Button
            label={sending ? 'Sending…' : !Object.keys(dests).length ? 'Pick where to post' : approver ? `Send to ${approver.name} for approval` : when !== 'now' ? `Schedule · ${WHEN.find((w) => w.key === when)!.label}` : `Post to ${Object.keys(dests).length} channel${Object.keys(dests).length > 1 ? 's' : ''}`}
            icon={approver ? 'shield-checkmark' : when !== 'now' ? 'time' : 'megaphone'} kind="accent" loading={sending}
            disabled={!Object.keys(dests).length || !!writing || (!text.trim() && !(notify && picked.size))}
            onPress={send}
          />
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function DestRow({ on, icon, color, label, sub, lang, onToggle, onLang }: { on: boolean; icon: any; color: string; label: string; sub: string; lang?: string | null; onToggle: () => void; onLang: () => void }) {
  return (
    <Pressable onPress={onToggle} style={st.dest}>
      <Ionicons name={on ? 'checkbox' : 'square-outline'} size={22} color={on ? color : colors.textMute} />
      <Ionicons name={icon} size={17} color={on ? color : colors.textDim} />
      <View style={{ flex: 1 }}>
        <T v="title" style={{ fontSize: 14.5 }} numberOfLines={1}>{label}</T>
        <T v="tiny" numberOfLines={1}>{sub}</T>
      </View>
      {on && (
        <Pressable onPress={onLang} hitSlop={6} style={st.lang}>
          <T v="tiny" style={{ color: colors.text, fontFamily: font.semibold }}>{langShort(lang)}</T>
        </Pressable>
      )}
    </Pressable>
  );
}

function Choice({ label, items, value, onChange }: { label: string; items: { key: string; label: string }[]; value: string; onChange: (k: string) => void }) {
  return (
    <View style={{ gap: 8 }}>
      <T v="small">{label}</T>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
        {items.map((it) => {
          const on = it.key === value;
          return (
            <PressScale key={it.key || 'none'} onPress={() => { tap(); onChange(it.key); }} scaleTo={0.94}
              style={[st.quick, on && { backgroundColor: colors.white, borderColor: colors.white }]}>
              <T v="small" style={{ color: on ? colors.black : colors.text, fontFamily: on ? font.bold : font.medium }}>{it.label}</T>
            </PressScale>
          );
        })}
      </ScrollView>
    </View>
  );
}

const st = StyleSheet.create({
  groupHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingTop: 12, paddingBottom: 4 },
  dest: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 11 },
  lang: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: radius.pill, backgroundColor: colors.surface3 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  editor: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.accent + '55', overflow: 'hidden' },
  editorHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingTop: 12 },
  input: { color: colors.text, fontFamily: font.regular, fontSize: 15.5, lineHeight: 23, padding: 14, paddingTop: 8, minHeight: 180 },
  quick: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: radius.pill, backgroundColor: colors.surface2, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  chat: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10, backgroundColor: colors.surface2, borderRadius: radius.pill, paddingLeft: 16, paddingRight: 5, height: 48 },
  chatInput: { flex: 1, color: colors.text, fontFamily: font.medium, fontSize: 15 },
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 },
  box: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, marginTop: 8, overflow: 'hidden' },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingHorizontal: 12, paddingVertical: 10 },
  task: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 11, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  target: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, height: 46, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  result: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: radius.md, borderWidth: 1 },
  footer: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 18, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, backgroundColor: colors.bg },
});
