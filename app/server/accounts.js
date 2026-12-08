import {randomUUID} from 'node:crypto';
import {mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {hashPassword, matchesPassword, validPasswordHash} from './passwords.mjs';

export const ADMIN_EMAIL = 'anujinanuk11@gmail.com';

export function normalizeEmail(email) {
  if (typeof email !== 'string') return '';
  const normalized = email.trim().toLowerCase();
  return normalized.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) ? normalized : '';
}

function parseAccounts(raw) {
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid account configuration');
  const accounts = new Map();
  for (const [email, hash] of Object.entries(parsed)) {
    const normalized = normalizeEmail(email);
    if (!normalized || !validPasswordHash(hash) || accounts.has(normalized)) throw new Error('Invalid account configuration');
    accounts.set(normalized, hash);
  }
  return accounts;
}

function accountPath() {
  return join(process.env.INKWELL_DATA_DIR, 'accounts.json');
}

export async function readAccounts() {
  try {
    return parseAccounts(await readFile(accountPath(), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  try {
    return parseAccounts(process.env.INKWELL_ACCOUNTS_JSON || '{}');
  } catch {
    return new Map();
  }
}

async function writeAccounts(accounts) {
  const path = accountPath();
  const draft = `${path}.${randomUUID()}.tmp`;
  await mkdir(process.env.INKWELL_DATA_DIR, {recursive: true, mode: 0o700});
  try {
    await writeFile(draft, JSON.stringify(Object.fromEntries(accounts)), {flag: 'wx', mode: 0o600});
    await rename(draft, path);
  } finally {
    await rm(draft, {force: true});
  }
}

export function accountList(accounts) {
  return [...accounts.keys()].sort().map(email => ({email, admin: email === ADMIN_EMAIL}));
}

export class AccountError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

// The private service uses one instance. Serialize mutations across its route bundles.
const mutations = globalThis[Symbol.for('inkwell.accountMutations')] ??= {pending: Promise.resolve()};
const accountListeners = globalThis[Symbol.for('inkwell.accountListeners')] ??= new Map();

export function watchAccount(email, listener) {
  const listeners = accountListeners.get(email) || new Set();
  listeners.add(listener);
  accountListeners.set(email, listeners);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) accountListeners.delete(email);
  };
}

export async function changeAccounts(action, input, authorized) {
  const email = normalizeEmail(input?.email);
  if (!email) throw new AccountError('Gmail хаягаа зөв оруулна уу.', 422);
  if (action === 'revoke' && email === ADMIN_EMAIL) {
    throw new AccountError('Админы нэвтрэх эрхийг цуцлах боломжгүй.', 403);
  }
  const password = input.password;
  if (action !== 'revoke' && (typeof password !== 'string' || password.length < 12 || password.length > 256)) {
    throw new AccountError('Нууц үг 12–256 тэмдэгттэй байх ёстой.', 422);
  }

  const update = mutations.pending.then(async () => {
    const accounts = await readAccounts();
    if (!authorized(accounts.get(ADMIN_EMAIL))) throw new AccountError('Дахин нэвтэрнэ үү.', 401);
    if (action === 'add' && accounts.has(email)) throw new AccountError('Энэ хаяг бүртгэлтэй байна.', 409);
    if (action !== 'add' && !accounts.has(email)) throw new AccountError('Бүртгэл олдсонгүй.', 404);
    if (action === 'reset' && email === ADMIN_EMAIL) {
      if (!await matchesPassword(input.currentPassword, accounts.get(email))) {
        throw new AccountError('Одоогийн Inkwell нууц үг буруу байна.', 422);
      }
      if (password === input.currentPassword) throw new AccountError('Өөр шинэ нууц үг сонгоно уу.', 422);
    }

    if (action === 'revoke') accounts.delete(email);
    else accounts.set(email, await hashPassword(password));
    await writeAccounts(accounts);
    for (const listener of accountListeners.get(email) || []) listener(accounts.get(email));
    return accountList(accounts);
  });
  mutations.pending = update.catch(() => {});
  return update;
}
