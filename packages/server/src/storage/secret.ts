import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Resolves a 32-byte AES-256-GCM key from APP_SECRET or auto-generates
 * a persistent key file at `${dataDir}/.secret` with mode 0600.
 */
export function resolveMasterKey(dataDir: string, envSecret?: string): Buffer {
  if (envSecret && envSecret.trim().length > 0) {
    return crypto.createHash('sha256').update(envSecret.trim(), 'utf8').digest();
  }

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dataDir, 0o700);
  } catch {
    // ignore on filesystems without POSIX permissions
  }
  const secretPath = path.join(dataDir, '.secret');
  if (fs.existsSync(secretPath)) {
    const raw = fs.readFileSync(secretPath, 'utf8').trim();
    if (raw.length < 32) {
      throw new Error(
        `Refusing to overwrite existing secret file at ${secretPath} (corrupted or truncated: ${raw.length} chars). Restore from backup or set APP_SECRET.`,
      );
    }
    return crypto.createHash('sha256').update(raw, 'utf8').digest();
  }

  const generated = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(secretPath, generated, { mode: 0o600, flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
      const existing = fs.readFileSync(secretPath, 'utf8').trim();
      if (existing.length < 32) {
        throw new Error(`Existing secret file at ${secretPath} is corrupted.`);
      }
      return crypto.createHash('sha256').update(existing, 'utf8').digest();
    }
    throw err;
  }
  try {
    fs.chmodSync(secretPath, 0o600);
  } catch {
    // ignore on filesystems without POSIX permissions
  }
  return crypto.createHash('sha256').update(generated, 'utf8').digest();
}

export function encryptString(plaintext: string, key: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptString(payload: string, key: Buffer): string {
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Invalid encrypted payload format');
  }
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const ciphertext = Buffer.from(parts[3], 'base64');
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error('Invalid AES-256-GCM IV or authentication tag length');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
