// Accounts (hackathon-grade): email + password, a random bearer token per sign-in.
// Every meeting and project is stamped with its owner's user ID, and every API route checks it –
// so one account can never list, open, change or delete another account's data.
// Passwords are hashed with scrypt (Node's crypto, salted). Tokens don't expire. No email verification,
// no password reset, no rate limiting – fine for a demo, the first things to add for production.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './store.js';

const USERS = path.join(DATA_DIR, 'users.json');
const TOKENS = path.join(DATA_DIR, 'tokens.json');
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

let chain = Promise.resolve();
const locked = (fn) => (chain = chain.then(fn, fn));
const read = async (f, dflt) => { try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch { return dflt; } };
const write = (f, v) => fs.writeFile(f, JSON.stringify(v, null, 2));

const hash = (password, salt) => crypto.scryptSync(password, salt, 64).toString('hex');
const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, createdAt: u.createdAt });
const newId = () => `usr_${crypto.randomBytes(8).toString('hex')}`;
const newToken = () => crypto.randomBytes(32).toString('base64url');

export class AuthError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

/** Create an account. Returns { user, token, first } – first = this is the very first account on the server. */
export function register({ email, password, name }) {
  return locked(async () => {
    email = String(email || '').trim().toLowerCase();
    if (!EMAIL.test(email)) throw new AuthError(400, 'Enter a valid email address');
    if (String(password || '').length < 6) throw new AuthError(400, 'Password must be at least 6 characters');
    const users = await read(USERS, []);
    if (users.some((u) => u.email === email)) throw new AuthError(409, 'An account with this email already exists – sign in instead');
    const salt = crypto.randomBytes(16).toString('hex');
    const u = { id: newId(), email, name: String(name || '').trim().slice(0, 80) || email.split('@')[0], salt, passHash: hash(String(password), salt), createdAt: new Date().toISOString() };
    users.push(u);
    await write(USERS, users);
    const token = newToken();
    const tokens = await read(TOKENS, {});
    tokens[token] = u.id;
    await write(TOKENS, tokens);
    return { user: publicUser(u), token, first: users.length === 1 };
  });
}

export function login({ email, password }) {
  return locked(async () => {
    email = String(email || '').trim().toLowerCase();
    const u = (await read(USERS, [])).find((x) => x.email === email);
    const ok = u && crypto.timingSafeEqual(Buffer.from(hash(String(password || ''), u.salt), 'hex'), Buffer.from(u.passHash, 'hex'));
    if (!ok) throw new AuthError(401, 'Wrong email or password');
    const token = newToken();
    const tokens = await read(TOKENS, {});
    tokens[token] = u.id;
    await write(TOKENS, tokens);
    return { user: publicUser(u), token };
  });
}

export function logout(token) {
  return locked(async () => {
    const tokens = await read(TOKENS, {});
    delete tokens[token];
    await write(TOKENS, tokens);
  });
}

/** The signed-in user for a request's "Authorization: Bearer <token>", or null. */
export async function userFromRequest(req) {
  const token = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;
  const id = (await read(TOKENS, {}))[token];
  if (!id) return null;
  const u = (await read(USERS, [])).find((x) => x.id === id);
  return u ? { ...publicUser(u), token } : null;
}
