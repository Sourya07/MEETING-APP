import React, { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import Reanimated, { FadeInUp, FadeOutUp } from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { onSynced } from '../lib/storage';
import { getAuth, onAuthChange } from '../lib/auth';
import { useAutoSync } from '../lib/useAutoSync';
import { T } from '../components/ui';
import { Stack, SplashScreen, ThemeProvider, DarkTheme, router } from 'expo-router';
import { getProfile } from '../lib/storage';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  useFonts,
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  Inter_800ExtraBold,
} from '@expo-google-fonts/inter';
import { colors, font } from '../lib/theme';

SplashScreen.preventAutoHideAsync().catch(() => {});

const theme = {
  ...DarkTheme,
  colors: { ...DarkTheme.colors, background: colors.bg, card: colors.bg, primary: colors.accent, text: colors.text, border: colors.border },
};

export default function RootLayout() {
  const [loaded, error] = useFonts({ Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold, Inter_800ExtraBold });
  useAutoSync();
  // an offline recording just synced → its draft was replaced by Claude's full notes
  const [upgraded, setUpgraded] = useState<{ sessionId: string; title: string } | null>(null);
  useEffect(() => onSynced((e) => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    setUpgraded({ sessionId: e.sessionId, title: e.title });
  }), []);
  useEffect(() => {
    if (!upgraded) return;
    const t = setTimeout(() => setUpgraded(null), 7000);
    return () => clearTimeout(t);
  }, [upgraded]);

  useEffect(() => {
    if (loaded || error) SplashScreen.hideAsync().catch(() => {});
  }, [loaded, error]);

  // signed out → sign-in screen; signed in for the first time → pick languages
  useEffect(() => {
    if (!loaded && !error) return;
    (async () => {
      if (!(await getAuth())) return setTimeout(() => router.replace('/auth'), 0);
      const p = await getProfile();
      if (!p.languages) setTimeout(() => router.replace('/onboarding'), 0);
    })().catch(() => {});
    return onAuthChange((a) => { if (!a) router.replace('/auth'); });
  }, [loaded, error]);

  if (!loaded && !error) return <View style={{ flex: 1, backgroundColor: colors.bg }} />;

  return (
    <SafeAreaProvider>
      <ThemeProvider value={theme}>
        <StatusBar style="light" />
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg }, animation: 'slide_from_right' }}>
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="record" options={{ presentation: 'fullScreenModal', animation: 'slide_from_bottom', gestureEnabled: false }} />
          <Stack.Screen name="meeting/[id]" />
          <Stack.Screen name="onboarding" options={{ gestureEnabled: false, animation: 'fade' }} />
          <Stack.Screen name="auth" options={{ gestureEnabled: false, animation: 'fade' }} />
        </Stack>
        {upgraded && (
          <Reanimated.View entering={FadeInUp.springify().damping(16)} exiting={FadeOutUp} style={{ position: 'absolute', top: 56, left: 16, right: 16 }}>
            <Pressable
              onPress={() => { const id = upgraded.sessionId; setUpgraded(null); router.push(`/meeting/${id}?upgraded=1`); }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.surface2, borderColor: colors.border, borderWidth: 1, borderRadius: 18, padding: 14 }}
            >
              <Ionicons name="sparkles" size={22} color={colors.accentBright} />
              <View style={{ flex: 1 }}>
                <T v="title" style={{ fontSize: 14, fontFamily: font.bold }}>Full notes are ready</T>
                <T v="tiny" numberOfLines={1}>{upgraded.title} · back online, draft upgraded</T>
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.textDim} />
            </Pressable>
          </Reanimated.View>
        )}
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
