// The signed-in account on this phone. The token goes with every API request; the server stamps every
// meeting and project with the account's user ID and refuses everyone else.
import AsyncStorage from '@react-native-async-storage/async-storage';

export type User = { id: string; email: string; name: string; createdAt: string };
export type Auth = { token: string; user: User };

const KEY = 'vinxa.auth.v1';
let cached: Auth | null | undefined;
const listeners = new Set<(a: Auth | null) => void>();

export async function getAuth(): Promise<Auth | null> {
  if (cached !== undefined) return cached;
  try { cached = JSON.parse((await AsyncStorage.getItem(KEY)) || 'null'); } catch { cached = null; }
  return cached ?? null;
}
export async function setAuth(a: Auth | null) {
  cached = a;
  if (a) await AsyncStorage.setItem(KEY, JSON.stringify(a));
  else await AsyncStorage.removeItem(KEY);
  listeners.forEach((cb) => cb(a));
}
/** Called with the new state whenever someone signs in or out (or the server says the token is no longer valid). */
export function onAuthChange(cb: (a: Auth | null) => void) {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}
