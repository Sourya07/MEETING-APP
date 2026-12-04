// Private mode engine: the phone's own speech recognizer (Google's on-device engine on Android,
// Apple's on-device recognizer on iOS). It runs live, in real time, and with `requiresOnDeviceRecognition`
// the audio is never sent anywhere – if the offline language pack is missing it fails instead of using the cloud.
import { Platform } from 'react-native';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import { spokenLangs, type LanguagePrefs } from './languages';

export const GOOGLE_PKG = 'com.google.android.as'; // Android System Intelligence: Google's on-device recognizer

/**
 * One recognition language per meeting (Android 13 can't switch languages mid-stream).
 * English or Hinglish anywhere → Indian English, which also copes with Indian names and mixed-in Hindi words.
 * Only Hindi → Hindi. Only German → German. Only Spanish → Spanish.
 */
export function speechLocale(l?: LanguagePrefs): string {
  const spoken: string[] = l ? spokenLangs(l) : ['en'];
  if (spoken.includes('en') || spoken.includes('hinglish')) return 'en-IN';
  if (spoken.includes('hi')) return 'hi-IN';
  if (spoken.includes('de')) return 'de-DE';
  if (spoken.includes('es')) return 'es-ES';
  return 'en-IN';
}

export const LOCALE_LABEL: Record<string, string> = { 'en-IN': 'English (India)', 'hi-IN': 'Hindi', 'de-DE': 'German', 'es-ES': 'Spanish' };

export function onDeviceSupported(): boolean {
  try {
    return ExpoSpeechRecognitionModule.supportsOnDeviceRecognition();
  } catch {
    return false;
  }
}

/** Is the offline language pack for `locale` installed? null = can't tell (keep going, start() will say). */
export async function localeInstalled(locale: string): Promise<boolean | null> {
  try {
    const r = await ExpoSpeechRecognitionModule.getSupportedLocales(Platform.OS === 'android' ? { androidRecognitionServicePackage: GOOGLE_PKG } : {});
    if (!r.installedLocales?.length && !r.locales?.length) return null;
    const want = locale.toLowerCase();
    const lang = want.split('-')[0];
    const inst = (r.installedLocales || []).map((x) => x.toLowerCase().replace('_', '-'));
    return inst.includes(want) || (Platform.OS === 'ios' && inst.some((x) => x.startsWith(lang)));
  } catch {
    return null;
  }
}

/** Ask Android to download the offline pack (opens Google's download dialog on Android 13). */
export async function downloadLocale(locale: string) {
  if (Platform.OS !== 'android') return;
  await ExpoSpeechRecognitionModule.androidTriggerOfflineModelDownload({ locale });
}
