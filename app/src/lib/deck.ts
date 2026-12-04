// Editable PowerPoint (.pptx) export: the server builds the deck, we download it and hand it to the share sheet
// (PowerPoint, Google Slides, Keynote, Drive, WhatsApp, email…).
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { getApiBase } from './api';
import { getAuth } from './auth';

export async function shareDeck(kind: 'sessions' | 'projects', id: string, title: string) {
  const base = await getApiBase();
  const dir = new Directory(Paths.cache, 'decks');
  if (!dir.exists) dir.create();
  const safe = (title || 'Vinxa').replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 60) || 'Vinxa';
  const target = new File(dir, `${safe}.pptx`);
  if (target.exists) target.delete();
  const auth = await getAuth();
  const file = await File.downloadFileAsync(`${base}/api/${kind}/${id}/deck.pptx`, target, {
    headers: auth ? { Authorization: `Bearer ${auth.token}` } : {},
  });
  await Sharing.shareAsync(file.uri, {
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    UTI: 'org.openxmlformats.presentationml.presentation',
    dialogTitle: 'Open or share slides',
  });
}
