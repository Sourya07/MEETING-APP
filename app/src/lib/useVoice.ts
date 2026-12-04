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
        await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
        player.replace({ uri: url });
        player.seekTo(0);
        player.play();
        setActiveKey(key);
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
