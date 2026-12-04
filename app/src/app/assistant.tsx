// Vinxa assistant: one chat over ALL your meetings. Ask by date, person or topic; get transcripts, tasks,
// compliance and privacy results; tap a meeting chip to open it; listen to any answer; ask by voice.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';
import Reanimated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { HeroCard, IconButton, T, TypingDots, tap } from '../components/ui';
import { Appear } from '../components/motion';
import { colors, font, radius } from '../lib/theme';
import { api, type AssistantMeeting } from '../lib/api';
import { useVoice } from '../lib/useVoice';
import { cachedVoice } from '../lib/voiceCache';
import { goBack, useHardwareBackFallback } from '../lib/nav';

type Msg = { id: string; role: 'user' | 'assistant'; content: string; meetings?: AssistantMeeting[]; error?: boolean };
const KEY = 'vinxa.assistant.chat.v1';
const SUGGEST = [
  'What happened in my last meeting?',
  'Which meetings did I have this week?',
  'What are my pending tasks?',
  'Who said what about the price?',
  'Kal ki meeting mein kya decide hua?',
];

export default function Assistant() {
  const insets = useSafeAreaInsets();
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const voice = useVoice();

  useEffect(() => { AsyncStorage.getItem(KEY).then((v) => v && setMsgs(JSON.parse(v))).catch(() => {}); }, []);
  useEffect(() => { AsyncStorage.setItem(KEY, JSON.stringify(msgs.slice(-40))).catch(() => {}); }, [msgs]);
  const bottom = () => setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 120);

  const ask = useCallback(async (text: string) => {
    const question = text.trim();
    if (!question || busy) return;
    setQ('');
    const mine: Msg = { id: `u${Date.now()}`, role: 'user', content: question };
    const history = msgs.filter((m) => !m.error).slice(-12).map(({ role, content }) => ({ role, content }));
    setMsgs((m) => [...m, mine]);
    setBusy(true); bottom();
    try {
      const r = await api.assistant(question, history);
      setMsgs((m) => [...m, { id: `a${Date.now()}`, role: 'assistant', content: r.reply, meetings: r.meetings }]);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } catch (e: any) {
      setMsgs((m) => [...m, { id: `e${Date.now()}`, role: 'assistant', content: e.message || 'Something went wrong', error: true }]);
    } finally { setBusy(false); bottom(); }
  }, [busy, msgs]);

  // ---------- voice question (phone speech recognizer, Indian English: copes with Hinglish)
  useSpeechRecognitionEvent('result', (e) => { const t = e.results?.[0]?.transcript; if (t) setQ(t); if (e.isFinal && t) { setListening(false); ask(t); } });
  useSpeechRecognitionEvent('end', () => setListening(false));
  useSpeechRecognitionEvent('error', (e) => { setListening(false); if (e.error !== 'no-speech' && e.error !== 'aborted') Alert.alert('Could not hear you', e.message || e.error); });
  const mic = async () => {
    if (listening) { ExpoSpeechRecognitionModule.stop(); return; }
    const p = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!p.granted) return Alert.alert('Microphone', 'Allow the microphone to ask by voice.');
    voice.stop();
    setQ(''); setListening(true); tap();
    ExpoSpeechRecognitionModule.start({ lang: 'en-IN', interimResults: true, continuous: false });
  };

  // opened from a link or a notification there is no screen behind it: go Home instead of doing nothing
  const back = () => { voice.stop(); goBack(); };
  useHardwareBackFallback('/');

  const clear = () => Alert.alert('New chat', 'Clear this conversation?', [{ text: 'Cancel', style: 'cancel' }, { text: 'Clear', style: 'destructive', onPress: () => { voice.stop(); setMsgs([]); } }]);

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={st.top}>
        <IconButton name="chevron-back" size={42} onPress={back} />
        <View style={{ flex: 1 }}>
          <T v="h3">Vinxa assistant</T>
          <T v="tiny">Knows every meeting: when, who, what was said</T>
        </View>
        {msgs.length > 0 && <IconButton name="create-outline" size={42} onPress={clear} />}
      </View>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView ref={scroll} contentContainerStyle={{ padding: 16, paddingBottom: 24 }} keyboardShouldPersistTaps="handled" onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}>
          {!msgs.length && (
            <View>
              <HeroCard style={{ marginBottom: 18 }}>
                <T v="eyebrow">Ask Vinxa</T>
                <T v="h2" style={{ color: '#fff', marginTop: 8 }}>Anything about any meeting</T>
                <T style={{ color: 'rgba(255,255,255,0.75)', marginTop: 6 }}>
                  By date ("27 Nov"), by person ("what did Priya say?"), by topic. Works in English, Hindi and Hinglish, even when speakers weren't named.
                </T>
              </HeroCard>
              {SUGGEST.map((s, i) => (
                <Appear key={s} i={i + 1}>
                  <Pressable onPress={() => ask(s)} style={st.suggestion}>
                    <Ionicons name="sparkles" size={15} color={colors.accentBright} />
                    <T v="title" style={{ fontSize: 14.5, flex: 1 }}>{s}</T>
                    <Ionicons name="arrow-forward" size={16} color={colors.textMute} />
                  </Pressable>
                </Appear>
              ))}
            </View>
          )}

          {msgs.map((m) => (
            <Reanimated.View key={m.id} entering={FadeInDown.springify().damping(15)} style={[st.bubble, m.role === 'user' ? st.userBubble : st.aiBubble, m.error && { backgroundColor: colors.redSoft }]}>
              {m.role === 'user' ? <T v="body" style={{ color: '#fff' }}>{m.content}</T> : <Rich text={m.content} />}
              {!!m.meetings?.length && (
                <View style={{ gap: 6, marginTop: 10 }}>
                  {m.meetings.map((mt) => (
                    <Pressable key={mt.id} onPress={() => { tap(); router.push(`/meeting/${mt.id}`); }} style={st.chip}>
                      <Ionicons name="document-text" size={14} color={colors.accentBright} />
                      <View style={{ flex: 1 }}>
                        <T v="small" numberOfLines={1} style={{ color: colors.text, fontFamily: font.semibold }}>{mt.title}</T>
                        <T v="tiny">{mt.when}</T>
                      </View>
                      <Ionicons name="chevron-forward" size={14} color={colors.textMute} />
                    </Pressable>
                  ))}
                </View>
              )}
              {m.role === 'assistant' && !m.error && (
                <Pressable onPress={() => voice.toggle(m.id, () => cachedVoice('assistant', m.content, async () => (await api.tts(speakable(m.content))).url))} style={st.speak} hitSlop={8}>
                  {voice.loadingKey === m.id ? <ActivityIndicator size="small" color={colors.textDim} /> : <Ionicons name={voice.activeKey === m.id && voice.playing ? 'pause' : 'volume-high'} size={16} color={colors.textDim} />}
                  <T v="tiny">{voice.activeKey === m.id && voice.playing ? 'Playing' : 'Listen'}</T>
                </Pressable>
              )}
            </Reanimated.View>
          ))}
          {busy && (
            <Reanimated.View entering={FadeIn} style={[st.bubble, st.aiBubble, { paddingVertical: 16, flexDirection: 'row', alignItems: 'center', gap: 10 }]}>
              <TypingDots />
              <T v="tiny">Looking through your meetings…</T>
            </Reanimated.View>
          )}
        </ScrollView>

        <View style={[st.inputBar, { paddingBottom: Math.max(insets.bottom, 12) }]}>
          <TextInput value={q} onChangeText={setQ} placeholder={listening ? 'Listening…' : 'Ask about any meeting…'} placeholderTextColor={listening ? colors.accentBright : colors.textMute}
            style={st.input} multiline onSubmitEditing={() => ask(q)} returnKeyType="send" />
          {q.trim() && !listening
            ? <IconButton name="arrow-up" onPress={() => ask(q)} size={46} bg={colors.accent} />
            : <IconButton name={listening ? 'stop' : 'mic'} onPress={mic} size={46} bg={listening ? colors.red : colors.surface3} />}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/** Text for the voice: no markdown symbols, no [0:16] stamps read out. */
const speakable = (t: string) => t.replace(/\*\*/g, '').replace(/\[\d+:\d{2}\]/g, '').replace(/^- /gm, '').trim();

/** Light markdown: **bold**, "- " bullets, paragraphs. */
function Rich({ text }: { text: string }) {
  const inline = (line: string, k: string) => line.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**')
      ? <T key={`${k}${i}`} v="body" style={{ fontFamily: font.bold, color: colors.white }}>{part.slice(2, -2)}</T>
      : <T key={`${k}${i}`} v="body" style={{ color: colors.text }}>{part}</T>);
  return (
    <View style={{ gap: 6 }}>
      {text.split('\n').filter((l, i, a) => l.trim() || (i > 0 && a[i - 1].trim())).map((line, i) => {
        const bullet = /^\s*[-•]\s+/.test(line);
        const indent = /^\s{2,}[-•]/.test(line);
        if (!line.trim()) return <View key={i} style={{ height: 2 }} />;
        return (
          <View key={i} style={{ flexDirection: 'row', gap: 8, paddingLeft: indent ? 16 : 0 }}>
            {bullet && <T v="body" style={{ color: colors.accentBright }}>•</T>}
            <T v="body" style={{ flex: 1, color: colors.text, lineHeight: 22 }}>{inline(line.replace(/^\s*[-•]\s+/, ''), `l${i}`)}</T>
          </View>
        );
      })}
    </View>
  );
}

const st = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  suggestion: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.surface, borderRadius: radius.md, padding: 16, marginBottom: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  bubble: { maxWidth: '90%', borderRadius: 22, paddingHorizontal: 16, paddingVertical: 12, marginBottom: 10 },
  userBubble: { alignSelf: 'flex-end', backgroundColor: colors.accent, borderBottomRightRadius: 6 },
  aiBubble: { alignSelf: 'flex-start', width: '92%', maxWidth: '92%', backgroundColor: colors.surface2, borderBottomLeftRadius: 6 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.bg, borderRadius: radius.md, paddingHorizontal: 10, paddingVertical: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  speak: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10, alignSelf: 'flex-start' },
  inputBar: { flexDirection: 'row', alignItems: 'flex-end', gap: 10, paddingHorizontal: 16, paddingTop: 10, backgroundColor: colors.bgElevated, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  input: { flex: 1, minHeight: 46, maxHeight: 120, backgroundColor: colors.surface2, borderRadius: 23, paddingHorizontal: 18, paddingTop: 13, paddingBottom: 13, color: colors.text, fontFamily: font.medium, fontSize: 15 },
});
