// Syncs offline recordings and queued "Send to Vinxa" taps by itself:
// the moment the network comes back, when the app returns to the foreground, and every 30 s while anything waits.
import { useEffect } from 'react';
import { AppState } from 'react-native';
import * as Network from 'expo-network';
import { getPending, getQueuedCrm, syncPending } from './storage';

export function useAutoSync() {
  useEffect(() => {
    let last = 0;
    const kick = () => {
      if (Date.now() - last < 3000) return;
      last = Date.now();
      syncPending().catch(() => {});
    };
    kick();
    const net = Network.addNetworkStateListener((e) => {
      if (e.isConnected && e.isInternetReachable !== false) kick();
    });
    const app = AppState.addEventListener('change', (st) => { if (st === 'active') kick(); });
    const t = setInterval(async () => {
      const [p, c] = await Promise.all([getPending(), getQueuedCrm()]);
      if (p.length || c.length) kick();
    }, 30000);
    return () => { net.remove(); app.remove(); clearInterval(t); };
  }, []);
}
