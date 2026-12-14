import crypto from 'node:crypto';

const SCRYPT_KEY_LEN = 64;
const DEFAULT_SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
export const MAX_PASSWORD_LENGTH = 1024;
const DUMMY_SALT = '00000000000000000000000000000000';

function scryptAsync(
  password: string,
  salt: string,
  keylen: number,
  options: crypto.ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

function parseStoredScrypt(
  stored: string,
): { salt: string; expected: Buffer; params: { N: number; r: number; p: number } } | null {
  const parts = stored.split('$');
  let salt = '';
  let expectedHex = '';
  let params = DEFAULT_SCRYPT_PARAMS;

  if (parts.length === 3 && parts[0] === 'scrypt') {
    [, salt, expectedHex] = parts;
  } else if (parts.length === 6 && parts[0] === 'scrypt') {
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    if (
      !Number.isInteger(N) ||
      !Number.isInteger(r) ||
      !Number.isInteger(p) ||
      N < 1024 ||
      N > 131072 ||
      r < 1 ||
      r > 16 ||
      p < 1 ||
      p > 4
    ) {
      return null;
    }
    params = { N, r, p };
    salt = parts[4];
    expectedHex = parts[5];
  } else {
    return null;
  }

  if (!salt || !expectedHex) return null;
  try {
    const expected = Buffer.from(expectedHex, 'hex');
    if (expected.length === 0) return null;
    return { salt, expected, params };
  } catch {
    return null;
  }
}

/**
 * Hashes a plaintext password using scrypt with a random 16-byte salt and embedded parameters.
 */
export function hashPassword(plain: string): string {
  if (typeof plain !== 'string' || plain.length === 0 || plain.length > MAX_PASSWORD_LENGTH) {
    throw new Error(`Password must be between 1 and ${MAX_PASSWORD_LENGTH} characters.`);
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const { N, r, p } = DEFAULT_SCRYPT_PARAMS;
  const derived = crypto.scryptSync(plain, salt, SCRYPT_KEY_LEN, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt}$${derived.toString('hex')}`;
}

export async function hashPasswordAsync(plain: string): Promise<string> {
  if (typeof plain !== 'string' || plain.length === 0 || plain.length > MAX_PASSWORD_LENGTH) {
    throw new Error(`Password must be between 1 and ${MAX_PASSWORD_LENGTH} characters.`);
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const { N, r, p } = DEFAULT_SCRYPT_PARAMS;
  const derived = await scryptAsync(plain, salt, SCRYPT_KEY_LEN, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt}$${derived.toString('hex')}`;
}

/**
 * Verifies a plaintext password against a stored `scrypt$N$r$p$salt$hash` (or legacy
 * `scrypt$salt$hash`) string in constant time.
 */
export function verifyPasswordHash(plain: string, stored: string): boolean {
  if (typeof plain !== 'string' || plain.length > MAX_PASSWORD_LENGTH) return false;
  const parsed = parseStoredScrypt(stored);
  if (!parsed) return false;
  try {
    const actual = crypto.scryptSync(plain, parsed.salt, parsed.expected.length, parsed.params);
    if (actual.length !== parsed.expected.length) return false;
    return crypto.timingSafeEqual(actual, parsed.expected);
  } catch {
    return false;
  }
}

export async function verifyPasswordHashAsync(plain: string, stored: string): Promise<boolean> {
  if (typeof plain !== 'string' || plain.length > MAX_PASSWORD_LENGTH) return false;
  const parsed = parseStoredScrypt(stored);
  if (!parsed) return false;
  try {
    const actual = await scryptAsync(plain, parsed.salt, parsed.expected.length, parsed.params);
    if (actual.length !== parsed.expected.length) return false;
    return crypto.timingSafeEqual(actual, parsed.expected);
  } catch {
    return false;
  }
}

/**
 * Performs a constant-cost dummy scrypt derivation on unknown usernames to prevent
 * timing-based username enumeration.
 */
export function dummyPasswordVerify(candidate: string): void {
  const bounded = typeof candidate === 'string' ? candidate.slice(0, MAX_PASSWORD_LENGTH) : '';
  try {
    crypto.scryptSync(bounded, DUMMY_SALT, SCRYPT_KEY_LEN, DEFAULT_SCRYPT_PARAMS);
  } catch {
    // ignore
  }
}

export async function dummyPasswordVerifyAsync(candidate: string): Promise<void> {
  const bounded = typeof candidate === 'string' ? candidate.slice(0, MAX_PASSWORD_LENGTH) : '';
  try {
    await scryptAsync(bounded, DUMMY_SALT, SCRYPT_KEY_LEN, DEFAULT_SCRYPT_PARAMS);
  } catch {
    // ignore
  }
}

/**
 * Computes a short revision fingerprint of a user's password hash so changing a password
 * immediately invalidates previously issued session Bearer tokens.
 */
export function passwordRevision(passwordHash: string | null): string {
  return crypto
    .createHash('sha256')
    .update(passwordHash ?? '')
    .digest('hex')
    .slice(0, 12);
}
