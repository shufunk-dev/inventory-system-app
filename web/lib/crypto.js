import crypto from 'crypto';

const PREFIX = 'enc:v1:';

function getEncryptionKey() {
  const isProdRuntime =
    process.env.NODE_ENV === 'production' &&
    process.env.NEXT_PHASE !== 'phase-production-build';
  const secret =
    process.env.DB_ENCRYPTION_KEY ||
    process.env.SESSION_SECRET ||
    process.env.LICENSE_SALT;

  if (!secret) {
    if (isProdRuntime) {
      throw new Error(
        '[crypto] DB_ENCRYPTION_KEY (or SESSION_SECRET / LICENSE_SALT) environment variable is required in production.'
      );
    }
    return crypto.createHash('sha256').update('local-inventory-fallback-secret-key').digest();
  }

  return crypto.createHash('sha256').update(secret).digest();
}

/**
 * Encrypts a sensitive string using AES-256-GCM.
 * Returns null/empty values as-is, and is idempotent if already encrypted.
 */
export function encryptSecret(plaintext) {
  if (plaintext === null || plaintext === undefined || plaintext === '') {
    return plaintext;
  }
  const str = String(plaintext);
  if (str.startsWith(PREFIX)) {
    return str;
  }

  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(str, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypts a value encrypted by encryptSecret().
 * Plaintext values (without the enc:v1: prefix) are returned unchanged
 * for seamless backwards compatibility with existing databases.
 */
export function decryptSecret(value) {
  if (value === null || value === undefined || typeof value !== 'string') {
    return value;
  }
  if (!value.startsWith(PREFIX)) {
    return value;
  }

  try {
    const parts = value.slice(PREFIX.length).split(':');
    if (parts.length !== 3) {
      return '';
    }
    const [ivB64, tagB64, dataB64] = parts;
    const key = getEncryptionKey();
    const iv = Buffer.from(ivB64, 'base64');
    const authTag = Buffer.from(tagB64, 'base64');
    const ciphertext = Buffer.from(dataB64, 'base64');

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (err) {
    console.error('[crypto] Failed to decrypt secret:', err.message);
    return '';
  }
}

export function encryptJsonSetting(obj) {
  return encryptSecret(JSON.stringify(obj));
}

export function decryptJsonSetting(rawValue, fallback = {}) {
  if (!rawValue) return fallback;
  try {
    const decrypted = decryptSecret(rawValue);
    if (!decrypted) return fallback;
    return JSON.parse(decrypted) ?? fallback;
  } catch {
    return fallback;
  }
}
