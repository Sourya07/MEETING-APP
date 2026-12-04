// "Send to team": an editable, important-only update for one meeting, written by AI, changed by hand or by chatting
// with the AI ("shorter", "add pricing"), then posted to Slack / Discord / a webhook. Owners of the picked tasks
// get @mentioned so they're notified about their own assignment.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import Reanimated, { FadeIn, FadeInDown, LinearTransition } from 'react-native-reanimated';
import { Avatar, Button, IconButton, PriorityTag, T, tap } from '../../components/ui';
import { Appear, PressScale } from '../../components/motion';
import { colors, font, radius } from '../../lib/theme';
import { api, TEAM_TARGETS, type Person, type TeamTarget, type TeamUpdate } from '../../lib/api';
import { findPerson, pingWhere } from '../../lib/team';
import { timeAgo } from '../../lib/format';
import type { Segment, Session } from '../../lib/types';

const QUICK = ['Shorter', 'Only decisions', 'More detail', 'Friendlier tone', 'Write in Hindi', 'Bullet points only'];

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
  const [targets, setTargets] = useState<Set<TeamTarget>>(new Set());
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
        setTargets(new Set(u.connected));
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

  const send = async () => {
    if (!id || !targets.size) return;
    setSending(true); setResult(null);
    try {
      const r = await api.pushToTeam(id, { text, targets: [...targets], actionIds: [...picked], notifyAssignees: notify });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      const where = r.sent.map((t) => TEAM_TARGETS.find((x) => x.key === t)?.label).join(', ');
      const who = r.mentioned.length ? ` · notified ${r.mentioned.join(', ')}` : '';
      const failed = r.failed.length ? ` · failed: ${r.failed.map((f) => f.target).join(', ')}` : '';
      setResult({ ok: true, msg: `Sent to ${where}${who}${failed}` });
      if (r.pushes) setInfo((x) => (x ? { ...x, pushes: r.pushes! } : x));
    } catch (e: any) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      setResult({ ok: false, msg: e.message });
    } finally { setSending(false); }
  };

  if (!info) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
        {err ? <><T v="dim">{err}</T><Button small kind="ghost" label="Back" onPress={() => router.back()} /></> : <ActivityIndicator color={colors.textDim} />}
      </SafeAreaView>
    );
  }

  const none = info.connected.length === 0;
  const people: Person[] = info.people;

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={st.top}>
        <IconButton name="chevron-back" size={42} onPress={() => router.back()} />
        <View style={{ flex: 1 }}>
          <T v="h3">Send to team</T>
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
            <T v="eyebrow" style={{ color: colors.textMute, marginBottom: 10 }}>Send to</T>
            {none ? (
              <PressScale onPress={() => router.push('/integrations')} scaleTo={0.97} style={[st.box, { padding: 16, flexDirection: 'row', alignItems: 'center', gap: 12 }]}>
                <Ionicons name="link" size={20} color={colors.accentBright} />
                <View style={{ flex: 1 }}>
                  <T v="title" style={{ fontSize: 15 }}>Connect Slack, Discord or a webhook</T>
                  <T v="tiny">Takes a minute. Paste the webhook link once.</T>
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.textMute} />
              </PressScale>
            ) : (
              <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
                {TEAM_TARGETS.filter((t) => info.connected.includes(t.key)).map((t) => {
                  const on = targets.has(t.key);
                  return (
                    <PressScale key={t.key} scaleTo={0.93} onPress={() => { tap(); setTargets((s) => { const n = new Set(s); on ? n.delete(t.key) : n.add(t.key); return n; }); }}
                      style={[st.target, on && { borderColor: t.color, backgroundColor: t.color + '22' }]}>
                      <Ionicons name={t.icon as any} size={18} color={on ? t.color : colors.textDim} />
                      <T style={{ color: on ? colors.white : colors.textDim, fontFamily: font.bold, fontSize: 14 }}>{t.label}</T>
                      {on && <Ionicons name="checkmark" size={16} color={t.color} />}
                    </PressScale>
                  );
                })}
              </View>
            )}
          </Appear>

          {result && (
            <Reanimated.View entering={FadeInDown.springify().damping(16)} style={[st.result, { borderColor: result.ok ? colors.green : colors.red, backgroundColor: result.ok ? colors.greenSoft : colors.redSoft }]}>
              <Ionicons name={result.ok ? 'checkmark-circle' : 'alert-circle'} size={20} color={result.ok ? colors.green : colors.red} />
              <T v="small" style={{ flex: 1, color: colors.text }}>{result.msg}</T>
            </Reanimated.View>
          )}

          {info.pushes.length > 0 && (
            <T v="tiny" style={{ textAlign: 'center' }}>
              Last sent {timeAgo(info.pushes[info.pushes.length - 1].at)}{info.pushes[info.pushes.length - 1].via === 'mcp' ? ' by an AI agent (MCP)' : ''}
            </T>
          )}
        </ScrollView>

        <View style={st.footer}>
          <Button
            label={sending ? 'Sending…' : targets.size ? `Send to ${[...targets].map((t) => TEAM_TARGETS.find((x) => x.key === t)?.label).join(' + ')}` : 'Pick where to send'}
            icon="paper-plane" kind="accent" loading={sending} disabled={!targets.size || !!writing || (!text.trim() && !(notify && picked.size))}
            onPress={send}
          />
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const st = StyleSheet.create({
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
