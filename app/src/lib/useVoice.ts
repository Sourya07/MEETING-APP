// Plays ElevenLabs audio (spoken recap / spoken answers). One shared player per screen.
import { useCallback, useEffect, useState } from 'react';
import { Alert } from 'react-native';
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';

export function useVoice() {
  const player = useAudioPlayer(null);
  const status = useAudioPlayerStatus(player);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);

  useEffect(() => {
    if (status.didJustFinish) setActiveKey(null);
  }, [status.didJustFinish]);

  /** Toggle playback for `key`. `getUrl` is only called the first time (or when switching clips). */
  const toggle = useCallback(
    async (key: string, getUrl: () => Promise<string>) => {
      if (activeKey === key && status.playing) {
        player.pause();
        return;
      }
      if (activeKey === key && !status.playing && !status.didJustFinish && status.currentTime > 0) {
        player.play();
        return;
      }
      try {
        setLoadingKey(key);
        const url = await getUrl();
        // after recording Android can stay in "call" mode and play through the earpiece (barely audible):
        // force the loudspeaker and normal media mode every time
        await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true, shouldRouteThroughEarpiece: false, interruptionMode: 'doNotMix', shouldPlayInBackground: false }).catch(() => {});
        player.replace({ uri: url });
        player.volume = 1;
        player.seekTo(0);
        player.play();
        setActiveKey(key);
        // if nothing starts within 8 s, say so instead of failing silently
        setTimeout(() => {
          if (!player.playing && player.currentTime === 0) Alert.alert('Voice unavailable', 'The audio did not start. Check that the phone is not on silent and that the server is reachable.');
        }, 8000);
      } catch (e: any) {
        Alert.alert('Voice unavailable', e?.message || 'Could not generate audio');
      } finally {
        setLoadingKey(null);
      }
    },
    [activeKey, player, status.playing, status.didJustFinish, status.currentTime],
  );

  const stop = useCallback(() => {
    player.pause();
    setActiveKey(null);
  }, [player]);

  return {
    toggle,
    stop,
    activeKey,
    loadingKey,
    playing: status.playing,
    progress: status.duration ? status.currentTime / status.duration : 0,
    currentTime: status.currentTime,
    duration: status.duration,
  };
}
