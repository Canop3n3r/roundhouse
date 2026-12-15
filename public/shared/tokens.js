import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function newToken() {
  return `rh_${randomBytes(32).toString('base64url')}`;
}

export function newId(prefix) {
  return `${prefix}_${randomBytes(9).toString('base64url')}`;
}

export function newRoomCode() {
  const bytes = randomBytes(5);
  let code = '';
  for (let i = 0; i < 5; i += 1) code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return code;
}

/** SHA-256 hex of the UTF-8 token. Matches Postgres extensions.digest(..., 'sha256'). */
export function hashToken(token) {
  return createHash('sha256').update(String(token), 'utf8').digest('hex');
}

export function tokenMatches(token, hash) {
  if (typeof token !== 'string' || token.length < 10) return false;
  if (typeof hash !== 'string' || hash.length !== 64) return false;
  const actual = createHash('sha256').update(token, 'utf8').digest();
  const expected = Buffer.from(hash, 'hex');
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(actual, expected);
}
