// "News" tab on a meeting: the latest web news about what was discussed (companies, products, markets…),
// found by Claude with live web search right after the notes are written. Tap a card to open the article.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Button, Card, Empty, T } from './ui';
import { Appear } from './motion';
import { colors, font } from '../lib/theme';
import { api, type MeetingNews } from '../lib/api';

export function NewsTab({ sessionId }: { sessionId: string }) {
  const [news, setNews] = useState<MeetingNews | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async (refresh = false) => {
    if (timer.current) clearTimeout(timer.current);
    try {
      setErr(null);
      const n = await api.news(sessionId, refresh);
      setNews(n);
      if (n.status === 'loading' || n.status === 'waiting') timer.current = setTimeout(() => load(), 4000);
    } catch (e: any) {
      setErr(e?.message || 'Could not load news');
    }
  }, [sessionId]);

  useEffect(() => {
    load();
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [load]);

  const loading = !news || news.status === 'loading' || news.status === 'waiting';
  const items = news?.items || [];

  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 }}>
        <Ionicons name="globe-outline" size={18} color={colors.accentBright} />
        <T v="small" style={{ flex: 1 }}>
          {loading ? 'Searching the web for the latest on what you discussed…'
            : news?.fetchedAt ? `Live web search · ${new Date(news.fetchedAt).toLocaleString()}` : 'Live web search'}
        </T>
        {loading && <ActivityIndicator color={colors.textDim} />}
      </View>

      {items.map((it, i) => (
        <Appear key={it.url} i={i}>
          <Card style={{ marginBottom: 12, gap: 8 }} onPress={() => Linking.openURL(it.url).catch(() => {})}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <T v="tiny" style={{ color: colors.accentBright, fontFamily: font.bold }}>{it.source}</T>
              {!!it.date && <T v="tiny">· {it.date}</T>}
              <View style={{ flex: 1 }} />
              <Ionicons name="open-outline" size={15} color={colors.textMute} />
            </View>
            <T v="title" style={{ lineHeight: 22 }}>{it.headline}</T>
            {!!it.summary && <T v="dim">{it.summary}</T>}
            {!!it.whyItMatters && (
              <View style={{ flexDirection: 'row', gap: 8, backgroundColor: colors.accentSoft, borderRadius: 12, padding: 10 }}>
                <Ionicons name="bulb-outline" size={16} color={colors.accentBright} style={{ marginTop: 2 }} />
                <T v="small" style={{ flex: 1, color: colors.text, lineHeight: 19 }}>{it.whyItMatters}</T>
              </View>
            )}
          </Card>
        </Appear>
      ))}

      {!loading && !items.length && (
        <Empty
          icon="newspaper-outline"
          title={news?.status === 'error' ? 'News search failed' : 'No related news'}
          body={news?.status === 'error' ? news.error : 'Nothing recent and relevant turned up for the topics in this meeting.'}
        />
      )}
      {!!err && <T v="small" style={{ color: colors.red, marginBottom: 8 }}>{err}</T>}
      {!loading && <Button kind="ghost" icon="refresh" label="Search again" onPress={() => load(true)} style={{ marginTop: 4 }} />}
    </>
  );
}
