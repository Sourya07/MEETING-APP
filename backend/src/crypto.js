// Encryption at rest: AES-256-GCM for every file Vinxa keeps (meetings, audio, recaps, accounts, settings).
//
//  • Master key (KEK): 32 random bytes kept OUTSIDE the data folder – VINXA_MASTER_KEY (base64) or the file at
//    VINXA_KEY_FILE (default ~/.vinxa/master.key, created on first start with 0600 permissions).
//  • Each meeting has its own data key (DEK), stored only wrapped by the master key in sessions/<id>/key.bin.
//    Deleting a meeting deletes its key, so nothing of it can ever be decrypted again (crypto-shredding).
//  • File format: "VXE1" | 12-byte IV | 16-byte GCM tag | ciphertext. The file's logical name is bound as AAD,
//    so an encrypted file can't be swapped into another meeting or renamed without failing to decrypt.
// A stolen disk, backup or copy of backend/data is unreadable without the master key.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fss from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAGIC = Buffer.from('VXE1');
const ALG = 'aes-256-gcm';
let master = null;
let keySource = '';

/** Load (or create) the master key. Refuses a key file inside the data folder. */
export function initKeys(dataDir) {
  if (process.env.VINXA_MASTER_KEY) {
    master = Buffer.from(process.env.VINXA_MASTER_KEY, 'base64');
    keySource = 'VINXA_MASTER_KEY';
  } else {
    const file = path.resolve(process.env.VINXA_KEY_FILE || path.join(os.homedir(), '.vinxa', 'master.key'));
    if (file.startsWith(path.resolve(dataDir) + path.sep)) throw new Error('The master key must not live inside the data folder (VINXA_KEY_FILE)');
    if (!fss.existsSync(file)) {
      fss.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fss.writeFileSync(file, crypto.randomBytes(32).toString('base64') + '\n', { mode: 0o600, flag: 'wx' });
      console.log(`\n  🔐 Created a new master key at ${file}\n     BACK IT UP somewhere safe (not with the data): without it the data can never be read.\n`);
    }
    master = Buffer.from(fss.readFileSync(file, 'utf8').trim(), 'base64');
    keySource = file;
  }
  if (master.length !== 32) throw new Error('The master key must be 32 bytes (base64). Generate one with: openssl rand -base64 32');
  return keySource;
}
export const keyInfo = () => ({ enabled: Boolean(master), source: keySource.startsWith('/') ? 'key file' : keySource, algorithm: 'AES-256-GCM' });

function need() { if (!master) throw new Error('Encryption keys are not loaded'); }

export function encrypt(key, plain, aad) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv(ALG, key, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), body]);
}
export function decrypt(key, data, aad) {
  if (!isEncrypted(data)) throw new Error('Not an encrypted Vinxa file');
  const d = crypto.createDecipheriv(ALG, key, data.subarray(4, 16));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(data.subarray(16, 32));
  return Buffer.concat([d.update(data.subarray(32)), d.final()]);
}
export const isEncrypted = (buf) => buf.length >= 32 && buf.subarray(0, 4).equals(MAGIC);

// ------------------------------------------------------------------ keys per meeting
const keyCache = new Map();
/** The meeting's data key: unwrap it from key.bin, or create one the first time. */
export async function sessionKey(dir, id) {
  need();
  if (keyCache.has(id)) return keyCache.get(id);
  const file = path.join(dir, 'key.bin');
  let dek;
  try {
    dek = decrypt(master, await fs.readFile(file), `dek:${id}`);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    dek = crypto.randomBytes(32);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(file, encrypt(master, dek, `dek:${id}`), { flag: 'wx' }).catch(async (err) => {
      if (err.code !== 'EEXIST') throw err;
      dek = decrypt(master, await fs.readFile(file), `dek:${id}`); // another request created it first
    });
  }
  keyCache.set(id, dek);
  return dek;
}
export const forgetSessionKey = (id) => keyCache.delete(id);
/** Key for account-wide stores (users, tokens, settings…), derived from the master key. */
const storeKey = () => { need(); return crypto.createHash('sha256').update(Buffer.concat([master, Buffer.from('vinxa-store-v1')])).digest(); };

// ------------------------------------------------------------------ files
async function atomicWrite(file, buf) {
  const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.part`;
  await fs.writeFile(tmp, buf, { mode: 0o600 });
  await fs.rename(tmp, file);
}

/** Write a meeting file encrypted (adds ".enc"). name = file name inside the meeting folder. */
export async function writeSessionFile(dir, id, name, plain) {
  await atomicWrite(path.join(dir, `${name}.enc`), encrypt(await sessionKey(dir, id), plain, `${id}/${name}`));
}
/** Read a meeting file: the encrypted copy, or a not-yet-migrated plaintext one. */
export async function readSessionFile(dir, id, name) {
  try {
    return decrypt(await sessionKey(dir, id), await fs.readFile(path.join(dir, `${name}.enc`)), `${id}/${name}`);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return fs.readFile(path.join(dir, name)); // legacy plaintext (migrated on start-up)
  }
}
/** Encrypt an existing plaintext file in place (writes name.enc, removes the original). */
export async function sealSessionFile(dir, id, plainPath, name = path.basename(plainPath)) {
  const plain = await fs.readFile(plainPath);
  await writeSessionFile(dir, id, name, plain);
  const back = await readSessionFile(dir, id, name);
  if (!back.equals(plain)) throw new Error(`verify failed for ${name}`);
  await fs.rm(plainPath, { force: true });
}

/** JSON stores (users.json, integrations.json, projects/x.json…): encrypted with the store key. */
export async function readJson(file, dflt) {
  const aad = path.basename(file);
  try {
    return JSON.parse(decrypt(storeKey(), await fs.readFile(`${file}.enc`), aad).toString('utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') { if (/authenticate/.test(e.message)) throw new Error(`Cannot decrypt ${aad}: wrong master key?`); throw e; }
  }
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return dflt; }
}
export async function writeJson(file, value) {
  await atomicWrite(`${file}.enc`, encrypt(storeKey(), Buffer.from(JSON.stringify(value)), path.basename(file)));
  await fs.rm(file, { force: true }); // drop any old plaintext copy
}
/** Encrypted blob not tied to a meeting (spoken answers cache). */
export async function writeBlob(file, buf) { await atomicWrite(`${file}.enc`, encrypt(storeKey(), buf, path.basename(file))); }
export async function readBlob(file) { return decrypt(storeKey(), await fs.readFile(`${file}.enc`), path.basename(file)); }

// ------------------------------------------------------------------ plaintext work area (audio processing)
// ffmpeg / speech-to-text need real files. They get a private temp folder outside the data folder,
// wiped right after each job and on every start-up.
export const WORK_DIR = path.join(os.tmpdir(), 'vinxa-work');
export async function wipeWork() { await fs.rm(WORK_DIR, { recursive: true, force: true }); await fs.mkdir(WORK_DIR, { recursive: true, mode: 0o700 }); }
export async function workDir(tag) {
  const d = path.join(WORK_DIR, `${tag}-${crypto.randomBytes(5).toString('hex')}`);
  await fs.mkdir(d, { recursive: true, mode: 0o700 });
  return d;
}
