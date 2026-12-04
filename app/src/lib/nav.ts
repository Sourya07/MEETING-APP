// Safe "back": screens opened from a link (or as the first screen) have no history, so router.back() does nothing
// and Android's back gesture would close the app. Go back when we can, otherwise to a sensible parent screen.
import { useEffect } from 'react';
import { BackHandler } from 'react-native';
import { router } from 'expo-router';

export function goBack(fallback: string = '/') {
  if (router.canGoBack()) router.back();
  else router.replace(fallback as any);
}

/** Android hardware back / gesture: when there's no history, open the fallback screen instead of exiting the app. */
export function useHardwareBackFallback(fallback: string) {
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (router.canGoBack()) return false; // normal back
      router.replace(fallback as any);
      return true;
    });
    return () => sub.remove();
  }, [fallback]);
}
