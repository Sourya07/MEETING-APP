// Vinxa design tokens – black & white (X-style): pure black, grey surfaces, white pill buttons,
// one blue for links and highlights. Colour is kept only where it carries meaning (recording red, status).
export const colors = {
  bg: '#000000',
  bgElevated: '#0A0A0A',
  surface: '#0F0F10',
  surface2: '#16181C',
  surface3: '#202327',
  border: '#2F3336',
  text: '#E7E9EA',
  textDim: '#9BA1A6',
  textMute: '#71767B',
  accent: '#1D9BF0',
  accentBright: '#4AB3F4',
  accentSoft: 'rgba(29, 155, 240, 0.14)',
  white: '#FFFFFF',
  black: '#000000',
  red: '#F4212E',
  redSoft: 'rgba(244, 33, 46, 0.14)',
  green: '#00BA7C',
  greenSoft: 'rgba(0, 186, 124, 0.14)',
  amber: '#FFAD1F',
  amberSoft: 'rgba(255, 173, 31, 0.13)',
  pink: '#F91880',
  pinkSoft: 'rgba(249, 24, 128, 0.13)',
  gold: '#FFD400',
};

export const heroGradient = ['#202327', '#16181C', '#0A0A0A'] as const;
export const heroGradientAlt = ['#16181C', '#0F0F10', '#000000'] as const;
export const recordGradient = ['#1C1C1E', '#0D0D0E', '#000000'] as const;

export const SPEAKER_COLORS = ['#FFFFFF', '#1D9BF0', '#00BA7C', '#FFD400', '#F91880', '#A78BFA'];
export const speakerColor = (id: string, order: string[] = []) => {
  const i = order.indexOf(id);
  const n = i >= 0 ? i : Math.max(0, parseInt(String(id).replace(/\D/g, ''), 10) - 1) || 0;
  return SPEAKER_COLORS[n % SPEAKER_COLORS.length];
};

export const font = {
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
  heavy: 'Inter_800ExtraBold',
};

export const radius = { sm: 12, md: 18, lg: 24, xl: 30, pill: 999 };
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 28 };
