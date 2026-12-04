// First-run language setup (also opened from Me → Languages).
// Step 1: the languages spoken in your meetings – pick 1 to 3 (e.g. German + English, Hindi + English).
// Step 2: which of those your notes, recap, translations and Ask answers are written in.
import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack } from '../lib/nav';
import { Button, T, tap } from '../components/ui';
import { Appear } from '../components/motion';
import { colors, radius } from '../lib/theme';
import { getProfile, saveProfile } from '../lib/storage';
import { LANGUAGES, MAX_LANGUAGES, langLabel, spokenLangs, type LangCode } from '../lib/languages';

export default function Onboarding() {
  const { edit } = useLocalSearchParams<{ edit?: string }>();
  const [step, setStep] = useState<1 | 2>(1);
  const [picked, setPicked] = useState<LangCode[]>([]);
  const [notes, setNotes] = useState<LangCode | null>(null);

  useEffect(() => {
    getProfile().then((p) => {
      if (p.languages) {
        setPicked(spokenLangs(p.languages));
        setNotes(p.languages.notes);
      }
    });
  }, []);

  const toggle = (c: LangCode) => {
    tap();
    setPicked((cur) => (cur.includes(c) ? cur.filter((x) => x !== c) : cur.length >= MAX_LANGUAGES ? [...cur.slice(1), c] : [...cur, c]));
  };

  const next = () => {
    if (!picked.length) return;
    if (!notes) setNotes(picked[0]);
    setStep(2);
  };

  const finish = async (notesLang: LangCode) => {
    const p = await getProfile();
    // notes can be in any language, also one nobody speaks in the meeting (e.g. speak Hindi + English, notes in German)
    const languages = picked.includes(notesLang)
      ? { notes: notesLang, spoken: picked.filter((c) => c !== notesLang) }
      : { notes: notesLang, spoken: picked, notesOnly: true };
    await saveProfile({ ...p, languages });
    if (edit) goBack('/(tabs)');
    else router.replace('/(tabs)');
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView contentContainerStyle={{ padding: 22, paddingBottom: 40 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 26 }}>
          {[1, 2].map((n) => (
            <View key={n} style={[st.dot, { backgroundColor: step >= n ? colors.accent : colors.surface3, flex: 1 }]} />
          ))}
        </View>

        {step === 1 ? (
          <Appear key="s1">
            <T v="eyebrow" style={{ color: colors.accentBright }}>Step 1 of 2</T>
            <T v="h1" style={{ marginTop: 8 }}>Languages in your meetings</T>
            <T v="dim" style={{ marginTop: 8 }}>
              Pick every language people speak around you – up to {MAX_LANGUAGES}. For example German + English, or Hindi + English. People can switch languages mid-sentence; Vinxa follows along.
            </T>
            <View style={{ gap: 12, marginTop: 24 }}>
              {LANGUAGES.map((l) => {
                const i = picked.indexOf(l.code);
                return <LangRow key={l.code} lang={l} selected={i >= 0} badge={i >= 0 ? i + 1 : undefined} multi onPress={() => toggle(l.code)} />;
              })}
            </View>
            <T v="small" style={{ marginTop: 16, textAlign: 'center' }}>
              {picked.length ? `${picked.map(langLabel).join(' + ')}  ·  ${picked.length}/${MAX_LANGUAGES}` : 'Choose at least one'}
            </T>
          </Appear>
        ) : (
          <Appear key="s2">
            <T v="eyebrow" style={{ color: colors.accentBright }}>Step 2 of 2</T>
            <T v="h1" style={{ marginTop: 8 }}>Notes in which language?</T>
            <T v="dim" style={{ marginTop: 8 }}>
              Your notes, spoken recap, transcript translation and Ask Vinxa answers will be in this language – whatever language was spoken. It doesn't have to be one spoken in the meeting.
            </T>
            <View style={{ gap: 12, marginTop: 24 }}>
              {[...LANGUAGES.filter((l) => picked.includes(l.code)), ...LANGUAGES.filter((l) => !picked.includes(l.code))].map((l) => (
                <LangRow key={l.code} lang={l} selected={notes === l.code} onPress={() => { tap(); setNotes(l.code); }} />
              ))}
            </View>
          </Appear>
        )}
      </ScrollView>

      <View style={{ flexDirection: 'row', gap: 12, padding: 20, paddingTop: 8 }}>
        {step === 2 && <Button kind="ghost" label="Back" onPress={() => setStep(1)} />}
        {step === 1 ? (
          <Button label="Continue" icon="arrow-forward" disabled={!picked.length} onPress={next} style={{ flex: 1 }} />
        ) : (
          <Button label="Done" icon="checkmark" disabled={!notes} onPress={() => notes && finish(notes)} style={{ flex: 1 }} />
        )}
      </View>
    </SafeAreaView>
  );
}

function LangRow({ lang, selected, multi, badge, onPress }: { lang: (typeof LANGUAGES)[number]; selected: boolean; multi?: boolean; badge?: number; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[st.row, selected && { borderColor: colors.accent, backgroundColor: colors.accentSoft }]}>
      <T style={{ fontSize: 28 }}>{lang.flag}</T>
      <View style={{ flex: 1 }}>
        <T v="title">{lang.label}{lang.native !== lang.label ? `  ·  ${lang.native}` : ''}</T>
        <T v="small" style={{ marginTop: 3 }}>{lang.sample}</T>
      </View>
      {multi && badge ? (
        <View style={st.badge}><T style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>{badge}</T></View>
      ) : (
        <Ionicons
          name={selected ? 'radio-button-on' : multi ? 'square-outline' : 'radio-button-off'}
          size={24}
          color={selected ? colors.accentBright : colors.textMute}
        />
      )}
    </Pressable>
  );
}

const st = StyleSheet.create({
  dot: { height: 5, borderRadius: 3 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16,
    backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1.5, borderColor: colors.border,
  },
  badge: { width: 26, height: 26, borderRadius: 13, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' },
});
