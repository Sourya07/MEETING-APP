import React, { useEffect, useRef } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type PressableProps,
  type StyleProp,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { colors, font, heroGradient, radius } from '../lib/theme';
import { initials } from '../lib/format';
import { PressScale, GlowOrb, SpringBar, SPRING } from './motion';
import Reanimated, { useAnimatedStyle, useSharedValue, withSpring, withTiming, interpolateColor } from 'react-native-reanimated';

export type IconName = React.ComponentProps<typeof Ionicons>['name'];
export const tap = () => Haptics.selectionAsync().catch(() => {});

// ---------------------------------------------------------------- Text
const variants: Record<string, TextStyle> = {
  display: { fontFamily: font.heavy, fontSize: 40, letterSpacing: -1.2, color: colors.text, lineHeight: 46 },
  h1: { fontFamily: font.heavy, fontSize: 30, letterSpacing: -0.8, color: colors.text, lineHeight: 36 },
  h2: { fontFamily: font.bold, fontSize: 22, letterSpacing: -0.4, color: colors.text },
  h3: { fontFamily: font.bold, fontSize: 17, letterSpacing: -0.2, color: colors.text },
  title: { fontFamily: font.semibold, fontSize: 16, color: colors.text },
  body: { fontFamily: font.regular, fontSize: 15, color: colors.text, lineHeight: 22 },
  dim: { fontFamily: font.regular, fontSize: 15, color: colors.textDim, lineHeight: 21 },
  small: { fontFamily: font.medium, fontSize: 13, color: colors.textDim },
  tiny: { fontFamily: font.medium, fontSize: 11, color: colors.textMute },
  eyebrow: { fontFamily: font.bold, fontSize: 12, letterSpacing: 1.6, color: 'rgba(255,255,255,0.78)', textTransform: 'uppercase' },
  greet: { fontFamily: font.medium, fontSize: 17, color: colors.textDim },
};
export function T({ v = 'body', style, ...p }: TextProps & { v?: keyof typeof variants; style?: StyleProp<TextStyle> }) {
  return <Text {...p} style={[variants[v], style]} />;
}

// ---------------------------------------------------------------- Buttons
export function IconButton({
  name, onPress, size = 52, bg = colors.surface2, color = colors.text, iconSize = 22, style, badge,
}: { name: IconName; onPress?: () => void; size?: number; bg?: string; color?: string; iconSize?: number; style?: StyleProp<ViewStyle>; badge?: number }) {
  return (
    <PressScale
      onPress={() => { tap(); onPress?.(); }}
      scaleTo={0.88}
      style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }, style]}
      hitSlop={6}
    >
      <Ionicons name={name} size={iconSize} color={color} />
      {!!badge && (
        <View style={s.badge}><Text style={s.badgeText}>{badge > 9 ? '9+' : badge}</Text></View>
      )}
    </PressScale>
  );
}

export function Button({
  label, onPress, icon, kind = 'white', loading, style, small, disabled,
}: { label: string; onPress?: () => void; icon?: IconName; kind?: 'white' | 'accent' | 'ghost' | 'danger'; loading?: boolean; style?: StyleProp<ViewStyle>; small?: boolean; disabled?: boolean }) {
  const bg = { white: colors.white, accent: colors.accent, ghost: 'transparent', danger: colors.red }[kind];
  const fg = kind === 'white' ? colors.black : colors.white;
  return (
    <PressScale
      disabled={disabled || loading}
      onPress={() => { tap(); onPress?.(); }}
      scaleTo={0.94}
      style={[
        { backgroundColor: bg, borderRadius: radius.pill, paddingHorizontal: small ? 16 : 26, height: small ? 40 : 54, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, opacity: disabled ? 0.5 : 1 },
        kind === 'ghost' && { borderWidth: 1, borderColor: colors.border },
        style,
      ]}
    >
      {loading ? <ActivityIndicator color={fg} /> : icon ? <Ionicons name={icon} size={small ? 16 : 19} color={fg} /> : null}
      <Text style={{ color: fg, fontFamily: font.bold, fontSize: small ? 14 : 17 }}>{label}</Text>
    </PressScale>
  );
}

// ---------------------------------------------------------------- Pills (Bliz-style filter chips)
export function Pills<K extends string>({ items, value, onChange, style }: { items: { key: K; label: string; count?: number }[]; value: K; onChange: (k: K) => void; style?: StyleProp<ViewStyle> }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[{ gap: 10, paddingHorizontal: 20 }, style]}>
      {items.map((it) => (
        <Pill key={it.key} label={it.label} count={it.count} active={it.key === value} onPress={() => { tap(); onChange(it.key); }} />
      ))}
    </ScrollView>
  );
}

/** One filter pill – background morphs to white and springs when selected. */
function Pill({ label, count, active, onPress }: { label: string; count?: number; active: boolean; onPress: () => void }) {
  const v = useSharedValue(active ? 1 : 0);
  const sc = useSharedValue(1);
  React.useEffect(() => {
    v.value = withTiming(active ? 1 : 0, { duration: 220 });
    if (active) { sc.value = 0.92; sc.value = withSpring(1, { damping: 9, stiffness: 260 }); }
  }, [active, v, sc]);
  const bgStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(v.value, [0, 1], [colors.surface2, colors.white]),
    transform: [{ scale: sc.value }],
  }));
  return (
    <PressScale onPress={onPress} scaleTo={0.93}>
      <Reanimated.View style={[s.pill, bgStyle]}>
        <Text style={[s.pillText, active && { color: colors.black }]}>{label}</Text>
        {count != null && count > 0 && (
          <View style={[s.pillCount, active && { backgroundColor: colors.black }]}>
            <Text style={[s.pillCountText, active && { color: colors.white }]}>{count}</Text>
          </View>
        )}
      </Reanimated.View>
    </PressScale>
  );
}

export function Chip({ icon, label, color = colors.textDim, bg = colors.surface2, style }: { icon?: IconName; label: string; color?: string; bg?: string; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: bg, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 7 }, style]}>
      {icon && <Ionicons name={icon} size={14} color={color} />}
      <Text style={{ color, fontFamily: font.semibold, fontSize: 13 }}>{label}</Text>
    </View>
  );
}

// ---------------------------------------------------------------- Cards
export function Card({ children, style, onPress }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; onPress?: PressableProps['onPress'] }) {
  if (!onPress) return <View style={[s.card, style]}>{children}</View>;
  return (
    <PressScale onPress={(e) => { tap(); onPress(e); }} scaleTo={0.975} style={[s.card, style]}>
      {children}
    </PressScale>
  );
}

/** Big gradient card with a soft glow – the signature Vinxa/Bliz hero */
export function HeroCard({ children, colorsOverride, style, glow = 'rgba(255,255,255,0.07)' }: { children: React.ReactNode; colorsOverride?: readonly [string, string, ...string[]]; style?: StyleProp<ViewStyle>; glow?: string }) {
  return (
    <View style={[{ borderRadius: radius.xl, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border }, style]}>
      <LinearGradient colors={colorsOverride ?? heroGradient} start={{ x: 1, y: 0 }} end={{ x: 0, y: 1 }} style={StyleSheet.absoluteFill} />
      <GlowOrb size={260} color={glow} style={{ right: -80, top: -90 }} />
      <GlowOrb size={180} color="rgba(255,255,255,0.04)" style={{ left: -60, bottom: -110 }} drift={-14} duration={6800} />
      <View style={{ padding: 22 }}>{children}</View>
    </View>
  );
}

export function GlyphBadge({ name, size = 44, bg = 'rgba(255,255,255,0.12)', color = colors.white }: { name: IconName; size?: number; bg?: string; color?: string }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
      <Ionicons name={name} size={size * 0.46} color={color} />
    </View>
  );
}

// ---------------------------------------------------------------- Avatar
export function Avatar({ name, size = 56, color = '#333639', ring = true, icon }: { name?: string; size?: number; color?: string; ring?: boolean; icon?: IconName }) {
  const inner = (
    <LinearGradient colors={[color, shade(color)]} style={{ width: ring ? size - 8 : size, height: ring ? size - 8 : size, borderRadius: size, alignItems: 'center', justifyContent: 'center' }}>
      {icon ? <Ionicons name={icon} size={size * 0.4} color="#fff" /> : <Text style={{ color: '#fff', fontFamily: font.bold, fontSize: size * 0.34 }}>{initials(name)}</Text>}
    </LinearGradient>
  );
  if (!ring) return inner;
  return <View style={{ width: size, height: size, borderRadius: size, borderWidth: 2.5, borderColor: colors.black, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}>{inner}</View>;
}
function shade(hex: string) {
  const n = parseInt(hex.replace('#', ''), 16);
  const r = Math.max(0, ((n >> 16) & 255) - 60), g = Math.max(0, ((n >> 8) & 255) - 60), b = Math.max(0, (n & 255) - 40);
  return `rgb(${r},${g},${b})`;
}

// ---------------------------------------------------------------- Misc
export function SectionHeader({ title, action, onAction, style }: { title: string; action?: string; onAction?: () => void; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, marginTop: 28, marginBottom: 14 }, style]}>
      <T v="h3" style={{ fontSize: 20 }}>{title}</T>
      {action && (
        <Pressable onPress={() => { tap(); onAction?.(); }} hitSlop={10}>
          <Text style={{ color: colors.accentBright, fontFamily: font.semibold, fontSize: 14 }}>{action}</Text>
        </Pressable>
      )}
    </View>
  );
}

export function PriorityTag({ p }: { p: 'high' | 'medium' | 'low' | 'critical' | 'normal' }) {
  const map = {
    critical: [colors.pinkSoft, colors.pink], high: [colors.pinkSoft, colors.pink],
    medium: [colors.amberSoft, colors.amber], low: [colors.greenSoft, colors.green], normal: [colors.accentSoft, colors.accentBright],
  } as const;
  const [bg, fg] = map[p] || map.normal;
  return (
    <View style={{ backgroundColor: bg, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 4 }}>
      <Text style={{ color: fg, fontFamily: font.bold, fontSize: 10.5, letterSpacing: 0.6, textTransform: 'uppercase' }}>{p}</Text>
    </View>
  );
}

export function Empty({ icon, title, body, action, onAction }: { icon: IconName; title: string; body?: string; action?: string; onAction?: () => void }) {
  return (
    <View style={{ alignItems: 'center', paddingVertical: 40, paddingHorizontal: 30, gap: 10 }}>
      <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: colors.surface2, alignItems: 'center', justifyContent: 'center', marginBottom: 6 }}>
        <Ionicons name={icon} size={30} color={colors.textDim} />
      </View>
      <T v="h3" style={{ textAlign: 'center' }}>{title}</T>
      {body && <T v="dim" style={{ textAlign: 'center' }}>{body}</T>}
      {action && <Button label={action} small kind="ghost" onPress={onAction} style={{ marginTop: 8 }} />}
    </View>
  );
}

export function PulseDot({ color = colors.red, size = 10, active = true }: { color?: string; size?: number; active?: boolean }) {
  const a = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!active) { a.stopAnimation(); a.setValue(0); return; }
    const loop = Animated.loop(Animated.timing(a, { toValue: 1, duration: 1300, easing: Easing.out(Easing.quad), useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [active, a]);
  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={{ position: 'absolute', width: size, height: size, borderRadius: size, backgroundColor: color, opacity: a.interpolate({ inputRange: [0, 1], outputRange: [0.6, 0] }), transform: [{ scale: a.interpolate({ inputRange: [0, 1], outputRange: [1, 2.6] }) }] }} />
      <View style={{ width: size, height: size, borderRadius: size, backgroundColor: active ? color : colors.textMute }} />
    </View>
  );
}

/** Live waveform from mic metering */
export function Waveform({ levels, color = colors.white, height = 64, barWidth = 3.5, gap = 3, dim = false }: { levels: number[]; color?: string; height?: number; barWidth?: number; gap?: number; dim?: boolean }) {
  return (
    <View style={{ height, flexDirection: 'row', alignItems: 'center', gap, justifyContent: 'center' }}>
      {levels.map((l, i) => (
        <SpringBar key={i} level={l} height={height} width={barWidth} color={color} opacity={dim ? 0.25 : 0.35 + 0.65 * (i / levels.length)} />
      ))}
    </View>
  );
}

export function TypingDots({ color = colors.textDim }: { color?: string }) {
  const vals = [useRef(new Animated.Value(0)).current, useRef(new Animated.Value(0)).current, useRef(new Animated.Value(0)).current];
  useEffect(() => {
    const anims = vals.map((v, i) =>
      Animated.loop(Animated.sequence([Animated.delay(i * 160), Animated.timing(v, { toValue: 1, duration: 360, useNativeDriver: true }), Animated.timing(v, { toValue: 0, duration: 360, useNativeDriver: true }), Animated.delay((2 - i) * 160)])),
    );
    anims.forEach((a) => a.start());
    return () => anims.forEach((a) => a.stop());
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <View style={{ flexDirection: 'row', gap: 5, alignItems: 'center', height: 16 }}>
      {vals.map((v, i) => (
        <Animated.View key={i} style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color, opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.3, 1] }), transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [0, -4] }) }] }} />
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  pill: { height: 50, paddingHorizontal: 24, borderRadius: radius.pill, backgroundColor: colors.surface2, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8 },
  pillText: { color: colors.text, fontFamily: font.semibold, fontSize: 16 },
  pillCount: { backgroundColor: colors.surface3, borderRadius: 999, minWidth: 22, height: 22, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  pillCountText: { color: colors.text, fontFamily: font.bold, fontSize: 12 },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  glow: { position: 'absolute', width: 260, height: 260, borderRadius: 130, right: -80, top: -90, opacity: 0.55 },
  glow2: { position: 'absolute', width: 180, height: 180, borderRadius: 90, left: -60, bottom: -110, backgroundColor: 'rgba(255,255,255,0.04)' },
  badge: { position: 'absolute', top: -2, right: -2, backgroundColor: colors.red, minWidth: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4, borderWidth: 2, borderColor: colors.bg },
  badgeText: { color: '#fff', fontSize: 10, fontFamily: font.bold },
});
