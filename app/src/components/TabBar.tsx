import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { colors, font } from '../lib/theme';
import { tap } from './ui';
import * as Haptics from 'expo-haptics';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, interpolate } from 'react-native-reanimated';
import { Breathe, PressScale, PulseRings } from './motion';

/** Active indicator: the indigo pill springs open, the icon hops up a touch. */
function TabIcon({ focused, on, off }: { focused: boolean; on: any; off: any }) {
  const v = useSharedValue(focused ? 1 : 0);
  React.useEffect(() => {
    v.value = withSpring(focused ? 1 : 0, { damping: 13, stiffness: 210, mass: 0.6 });
  }, [focused, v]);
  const pill = useAnimatedStyle(() => ({
    opacity: v.value,
    transform: [{ scaleX: interpolate(v.value, [0, 1], [0.4, 1]) }, { scaleY: interpolate(v.value, [0, 1], [0.7, 1]) }],
  }));
  const icon = useAnimatedStyle(() => ({ transform: [{ translateY: interpolate(v.value, [0, 0.5, 1], [0, -3, 0]) }, { scale: interpolate(v.value, [0, 1], [1, 1.08]) }] }));
  return (
    <View style={s.iconWrap}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.accent, borderRadius: 18 }, pill]} />
      <Animated.View style={icon}>
        <Ionicons name={focused ? on : off} size={23} color={focused ? '#fff' : colors.textDim} />
      </Animated.View>
    </View>
  );
}

const ICONS: Record<string, [any, any, string]> = {
  index: ['compass', 'compass-outline', 'Home'],
  meetings: ['albums', 'albums-outline', 'Meetings'],
  new: ['mic', 'mic', 'Record'],
  actions: ['checkbox', 'checkbox-outline', 'Actions'],
  me: ['person', 'person-outline', 'Me'],
};

/** Bliz-style bottom bar: rounded top, indigo pill behind the active icon, raised record button. */
export function TabBar({ state, emitter, navigateToTab }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[s.bar, { paddingBottom: Math.max(insets.bottom, 12) }]}>
      {state.routes.map((route, i) => {
        const focused = state.index === i;
        const [on, off, label] = ICONS[route.name] || ['ellipse', 'ellipse-outline', route.name];

        if (route.name === 'new') {
          return (
            <PressScale
              key={route.key}
              style={s.item}
              scaleTo={0.86}
              onPress={() => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
                router.push('/record');
              }}
            >
              <View style={{ alignItems: 'center', justifyContent: 'center', marginTop: -26 }}>
                <PulseRings active size={56} rings={2} color="rgba(255,90,122,0.7)" />
                <Breathe from={1} to={1.05} duration={1600}>
                  <LinearGradient colors={['#FF5A7A', '#E0364F']} style={s.rec}>
                    <Ionicons name="mic" size={26} color="#fff" />
                  </LinearGradient>
                </Breathe>
              </View>
              <Text style={[s.label, { color: colors.text, marginTop: 6 }]}>{label}</Text>
            </PressScale>
          );
        }

        return (
          <Pressable
            key={route.key}
            style={s.item}
            onPress={() => {
              tap();
              const e = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
              if (!focused && !e.defaultPrevented) navigateToTab(route.key);
            }}
          >
            <TabIcon focused={focused} on={on} off={off} />
            <Text style={[s.label, focused && { color: colors.text, fontFamily: font.semibold }]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    backgroundColor: colors.black,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingTop: 12,
    paddingHorizontal: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  item: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
  iconWrap: { width: 64, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  label: { color: colors.textDim, fontSize: 12, marginTop: 5, fontFamily: font.medium },
  rec: {
    width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center',
    borderWidth: 4, borderColor: colors.black,
    shadowColor: '#FF4D6D', shadowOpacity: 0.5, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 8,
  },
});
