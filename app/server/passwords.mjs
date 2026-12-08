import {randomBytes, scrypt, timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';

const derive = promisify(scrypt);
const options = {N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024};
const hashPattern = /^scrypt:([0-9a-f]{32}):([0-9a-f]{64})$/;

export const validPasswordHash = hash => typeof hash === 'string' && hashPattern.test(hash);

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256) {
    throw new Error('Use a password between 12 and 256 characters.');
  }
  const salt = randomBytes(16);
  const key = await derive(password, salt, 32, options);
  return `scrypt:${salt.toString('hex')}:${key.toString('hex')}`;
}

export async function matchesPassword(password, hash) {
  if (typeof password !== 'string' || !password || password.length > 256) return false;
  const parts = hashPattern.exec(hash);
  if (!parts) return false;
  const [, salt, expected] = parts;
  const actual = await derive(password, Buffer.from(salt, 'hex'), 32, options);
  return timingSafeEqual(actual, Buffer.from(expected, 'hex'));
}
