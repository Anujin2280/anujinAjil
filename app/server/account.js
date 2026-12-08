import {createHash, createHmac} from 'node:crypto';
import {getServerSession} from 'next-auth';
import CredentialsProvider from 'next-auth/providers/credentials';
import {matchesPassword} from './passwords.mjs';
import {ADMIN_EMAIL, normalizeEmail, readAccounts} from './accounts';

export const hostedMode = () => process.env.INKWELL_PRIVATE_MODE === '1';

function hostedConfigured() {
  const {NEXTAUTH_SECRET, NEXTAUTH_URL, INKWELL_DATA_DIR} = process.env;
  if (!NEXTAUTH_SECRET || NEXTAUTH_SECRET.length < 32 || !NEXTAUTH_URL || !INKWELL_DATA_DIR) return false;
  try {
    const url = new URL(NEXTAUTH_URL);
    return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname));
  } catch {
    return false;
  }
}

export async function hostedReady() {
  return hostedConfigured() && (await readAccounts()).size > 0;
}

export async function hasAccount(email) {
  return (await readAccounts()).has(normalizeEmail(email));
}

const limits = globalThis[Symbol.for('inkwell.loginLimits')] ??= {checks: {}, attempts: new Map(), verifying: 0};

function takeAttempt(state, maximum, duration) {
  const now = Date.now();
  if (!state.until || state.until <= now) {
    state.until = now + duration;
    state.count = 0;
  }
  if (state.count >= maximum) return false;
  state.count += 1;
  return true;
}

export function canCheckAccount() {
  return takeAttempt(limits.checks, 120, 60_000);
}

export function sessionId(email, hash) {
  return createHmac('sha256', process.env.NEXTAUTH_SECRET).update(`inkwell-password:${email}:${hash}`).digest('hex');
}

async function authorize(credentials) {
  const email = normalizeEmail(credentials?.email);
  const hash = (await readAccounts()).get(email);
  if (!hash || !credentials.password) return null;

  const attempts = limits.attempts.get(email) || {};
  limits.attempts.set(email, attempts);
  if (limits.verifying >= 4 || !takeAttempt(attempts, 8, 10 * 60_000)) throw new Error('RetryLater');
  limits.verifying += 1;
  try {
    if (!await matchesPassword(credentials.password, hash)) return null;
    limits.attempts.delete(email);
    return {id: sessionId(email, hash), email};
  } finally {
    limits.verifying -= 1;
  }
}

export function authOptions() {
  return {
    secret: process.env.NEXTAUTH_SECRET,
    providers: [CredentialsProvider({
      credentials: {email: {label: 'Gmail', type: 'email'}, password: {label: 'Password', type: 'password'}},
      authorize,
    })],
    session: {strategy: 'jwt', maxAge: 7 * 24 * 60 * 60},
    pages: {signIn: '/', error: '/'},
    callbacks: {
      session({session, token}) {
        session.user.id = token.sub;
        return session;
      },
    },
  };
}

export async function currentAccount() {
  if (!hostedConfigured()) return null;
  const user = (await getServerSession(authOptions()))?.user;
  const email = normalizeEmail(user?.email);
  if (!email) return null;
  const hash = (await readAccounts()).get(email);
  if (!hash || user.id !== sessionId(email, hash)) return null;
  return {id: createHash('sha256').update(email).digest('hex'), email, admin: email === ADMIN_EMAIL, session: user.id};
}

export function sameSiteMutation(request) {
  return request.headers.get('origin') === new URL(process.env.NEXTAUTH_URL).origin;
}
