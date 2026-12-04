// Keeps every ElevenLabs clip (spoken recap, spoken Ask answers) on the phone after the first play.
// Later plays use the saved mp3 and never ask the server, so a clip is only ever paid for once.
// Clips live in the app's document folder, which Android does not clear on its own.
import { Directory, File, Paths } from 'expo-file-system';

const dir = () => {
  const d = new Directory(Paths.document, 'voice');
  if (!d.exists) d.create();
  return d;
};

// Short stable fingerprint of the spoken text: a new text (e.g. regenerated notes) gets a new clip.
function fingerprint(text: string) {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ c, 2246822519);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

/**
 * Local file URI for `text`'s clip. If it is not saved yet, `getUrl` asks the server for it (the only step that
 * can cost credits, and the server reuses its own copy too), then the mp3 is downloaded and kept.
 * If the download itself fails the remote URL is returned so playback still works.
 */
export async function cachedVoice(name: string, text: string, getUrl: () => Promise<string>): Promise<string> {
  const safe = name.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'clip';
  const target = new File(dir(), `${safe}-${fingerprint(text)}.mp3`);
  if (target.exists && (target.size ?? 0) > 0) return target.uri;

  const url = await getUrl();
  try {
    const tmp = new File(dir(), `${safe}-${Date.now()}.part`);
    await File.downloadFileAsync(url, tmp);
    if (target.exists) target.delete();
    tmp.move(target);
    return target.uri;
  } catch {
    return url;
  }
}
