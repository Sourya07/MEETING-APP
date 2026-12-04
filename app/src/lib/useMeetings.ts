import { useCallback, useEffect, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { api } from './api';
import { getCachedSession, getCachedSummaries, getPending, onSynced, syncPending } from './storage';
import type { SessionSummary } from './types';

/** Meetings from the server, falling back to the on-device cache when offline. Includes unsynced recordings. */
export function useMeetings() {
  const [meetings, setMeetings] = useState<SessionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const pending = await getPending();
    if (pending.length) await syncPending();
    const stillPending = await Promise.all((await getPending()).map<Promise<SessionSummary>>(async (p) => {
      const draft = await getCachedSession(p.localId); // offline draft notes made on the phone
      return {
        id: p.localId,
        title: draft?.notes?.title || (p.title === 'Meeting' ? 'Unsynced recording' : p.title),
        template: p.template,
        createdAt: p.createdAt,
        durationMs: p.durationMs,
        status: 'processing',
        tldr: draft?.notes?.tldr || '',
        topics: [],
        speakerCount: draft?.speakers.length || 0,
        openActions: draft?.notes?.actionItems.length || 0,
        shareUrl: '',
        pendingSync: true,
        hasDraft: !!draft?.draft,
      };
    }));
    try {
      const list = await api.listSessions();
      setMeetings([...stillPending, ...list.filter((m) => m.status !== 'recording')]);
      setOffline(false);
    } catch {
      setMeetings([...stillPending, ...(await getCachedSummaries())]);
      setOffline(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  useEffect(() => onSynced(() => { load(); }), [load]);

  return { meetings, loading, offline, reload: load };
}
