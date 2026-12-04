// Vinxa motion system (Reanimated): springy presses, staggered entrances,
// breathing glows, pulse rings, count-ups and animated progress bars.
import React, { useEffect, useState } from 'react';
import { Pressable, Text, type PressableProps, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import Animated, {
  Easing,
  FadeIn,
  FadeInDown,
  LinearTransition,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

export { Animated, FadeIn, FadeInDown, LinearTransition };
export const SPRING = { damping: 16, stiffness: 220, mass: 0.7 };
export const layout = LinearTransition.springify().damping(18).stiffness(170);

const APressable = Animated.createAnimatedComponent(Pressable);

/** Stagger-in wrapper: fades up with a soft spring. `i` = position in the list. */
export function Appear({ i = 0, children, style, delay = 0 }: { i?: number; children: React.ReactNode; style?: StyleProp<ViewStyle>; delay?: number }) {
  return (
    <Animated.View entering={FadeInDown.delay(delay + Math.min(i, 12) * 55).springify().damping(18).stiffness(150)} layout={layout} style={style}>
      {children}
    </Animated.View>
  );
}

/** Pressable that squishes on touch and springs back. */
export function PressScale({
  children, style, scaleTo = 0.96, onPress, onPressIn, onPressOut, ...rest
}: Omit<PressableProps, 'style' | 'children'> & { children: React.ReactNode; style?: StyleProp<ViewStyle>; scaleTo?: number }) {
  const s = useSharedValue(1);
  const a = useAnimatedStyle(() => ({ transform: [{ scale: s.value }] }));
  return (
    <APressable
      {...rest}
      onPress={onPress}
      onPressIn={(e) => { s.value = withSpring(scaleTo, SPRING); onPressIn?.(e); }}
      onPressOut={(e) => { s.value = withSpring(1, { damping: 10, stiffness: 260 }); onPressOut?.(e); }}
      style={[style, a]}
    >
      {children}
    </APressable>
  );
}

/** Slow scale "breath" – used on the record button and hero glows. */
export function Breathe({ children, active = true, from = 1, to = 1.06, duration = 1400, style }: { children: React.ReactNode; active?: boolean; from?: number; to?: number; duration?: number; style?: StyleProp<ViewStyle> }) {
  const v = useSharedValue(0);
  useEffect(() => {
    if (active) v.value = withRepeat(withTiming(1, { duration, easing: Easing.inOut(Easing.sin) }), -1, true);
    else { cancelAnimation(v); v.value = withTiming(0); }
  }, [active, duration, v]);
  const a = useAnimatedStyle(() => ({ transform: [{ scale: interpolate(v.value, [0, 1], [from, to]) }] }));
  return <Animated.View style={[style, a]}>{children}</Animated.View>;
}

/** A soft glowing orb that drifts and pulses behind gradient cards. */
export function GlowOrb({ size = 260, color = 'rgba(255,255,255,0.07)', style, drift = 18, duration = 5200 }: { size?: number; color?: string; style?: StyleProp<ViewStyle>; drift?: number; duration?: number }) {
  const v = useSharedValue(0);
  useEffect(() => {
    v.value = withRepeat(withTiming(1, { duration, easing: Easing.inOut(Easing.sin) }), -1, true);
  }, [v, duration]);
  const a = useAnimatedStyle(() => ({
    opacity: interpolate(v.value, [0, 1], [0.45, 0.75]),
    transform: [
      { translateX: interpolate(v.value, [0, 1], [0, -drift]) },
      { translateY: interpolate(v.value, [0, 1], [0, drift * 0.7]) },
      { scale: interpolate(v.value, [0, 1], [1, 1.12]) },
    ],
  }));
  return <Animated.View pointerEvents="none" style={[{ position: 'absolute', width: size, height: size, borderRadius: size / 2, backgroundColor: color }, style, a]} />;
}

/** Expanding rings – "we're listening" signal around the record / stop button. */
export function PulseRings({ active, size, color = '#FF4D6D', rings = 3 }: { active: boolean; size: number; color?: string; rings?: number }) {
  return (
    <>
      {Array.from({ length: rings }).map((_, i) => (
        <Ring key={i} active={active} size={size} color={color} delay={i * 700} />
      ))}
    </>
  );
}
function Ring({ active, size, color, delay }: { active: boolean; size: number; color: string; delay: number }) {
  const v = useSharedValue(0);
  useEffect(() => {
    if (active) v.value = withDelay(delay, withRepeat(withTiming(1, { duration: 2100, easing: Easing.out(Easing.quad) }), -1, false));
    else { cancelAnimation(v); v.value = withTiming(0, { duration: 200 }); }
  }, [active, delay, v]);
  const a = useAnimatedStyle(() => ({
    opacity: active ? interpolate(v.value, [0, 0.15, 1], [0, 0.45, 0]) : 0,
    transform: [{ scale: interpolate(v.value, [0, 1], [1, 1.75]) }],
  }));
  return <Animated.View pointerEvents="none" style={[{ position: 'absolute', width: size, height: size, borderRadius: size / 2, borderWidth: 2, borderColor: color }, a]} />;
}

/** Progress bar whose width springs to `pct` (0–1). */
export function AnimatedBar({ pct, color = '#fff', height = 4, track = 'rgba(255,255,255,0.2)', style }: { pct: number; color?: string; height?: number; track?: string; style?: StyleProp<ViewStyle> }) {
  const v = useSharedValue(0);
  useEffect(() => {
    v.value = withSpring(Math.max(0, Math.min(1, pct)), { damping: 20, stiffness: 90 });
  }, [pct, v]);
  const a = useAnimatedStyle(() => ({ width: `${v.value * 100}%` }));
  return (
    <Animated.View style={[{ height, backgroundColor: track, borderRadius: height, overflow: 'hidden' }, style]}>
      <Animated.View style={[{ height, backgroundColor: color, borderRadius: height }, a]} />
    </Animated.View>
  );
}

/** Number that counts up from 0 when it first appears. */
export function CountUp({ value, duration = 900, style, suffix = '' }: { value: number; duration?: number; style?: StyleProp<TextStyle>; suffix?: string }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    let raf = 0;
    const start = Date.now();
    const tick = () => {
      const t = Math.min(1, (Date.now() - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setN(Math.round(value * eased));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);
  return <Text style={style}>{n}{suffix}</Text>;
}

/** Little "pop" when something becomes true (check marks, badges). */
export function Pop({ trigger, children, style }: { trigger: unknown; children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const s = useSharedValue(1);
  const first = React.useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    s.value = withSequence(withTiming(0.7, { duration: 90 }), withSpring(1, { damping: 6, stiffness: 300 }));
  }, [trigger, s]);
  const a = useAnimatedStyle(() => ({ transform: [{ scale: s.value }] }));
  return <Animated.View style={[style, a]}>{children}</Animated.View>;
}

/** Bar that springs to a height – used for the live waveform. */
export function SpringBar({ level, height, width, color, opacity }: { level: number; height: number; width: number; color: string; opacity: number }) {
  const v = useSharedValue(level);
  useEffect(() => {
    v.value = withSpring(level, { damping: 12, stiffness: 240, mass: 0.5 });
  }, [level, v]);
  const a = useAnimatedStyle(() => ({ height: Math.max(4, v.value * height) }));
  return <Animated.View style={[{ width, borderRadius: width, backgroundColor: color, opacity }, a]} />;
}
