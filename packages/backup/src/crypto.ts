/**
 * Backup file encryption: AES-256-GCM, streamed.
 *
 * File layout: MAGIC (8 bytes) | IV (12) | ciphertext | auth tag (16).
 * The key is derived with HKDF-SHA256 from TOKEN_ENCRYPTION_KEY, so backups can only be read with
 * the same deploy/.env. Keep a copy of that key somewhere safe: without it no backup can be restored.
 */
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { Transform, type Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const MAGIC = Buffer.from('EMPBAK1\n');
const IV_LEN = 12;
const TAG_LEN = 16;
const HEADER_LEN = MAGIC.length + IV_LEN;

export function backupKey(tokenEncryptionKey: string): Buffer {
  const ikm = Buffer.from(tokenEncryptionKey, 'base64');
  if (ikm.length < 32) throw new Error('TOKEN_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
  return Buffer.from(hkdfSync('sha256', ikm, 'emp-backup', 'backup-file-v1', 32));
}

export interface WrittenFile {
  sizeBytes: number;
  sha256: string;
}

/** Encrypt `source` into `path`; returns the file's size and SHA-256 (of the encrypted file). */
export async function encryptToFile(
  source: Readable,
  path: string,
  key: Buffer,
): Promise<WrittenFile> {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const hash = createHash('sha256');
  let size = 0;
  const count = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      hash.update(chunk);
      size += chunk.length;
      cb(null, chunk);
    },
  });
  const header = Buffer.concat([MAGIC, iv]);
  const withFrame = new Transform({
    construct(cb) {
      this.push(header);
      cb();
    },
    transform(chunk: Buffer, _enc, cb) {
      cb(null, cipher.update(chunk));
    },
    flush(cb) {
      this.push(cipher.final());
      this.push(cipher.getAuthTag());
      cb();
    },
  });
  await pipeline(source, withFrame, count, createWriteStream(path, { mode: 0o600, flags: 'wx' }));
  return { sizeBytes: size, sha256: hash.digest('hex') };
}

/**
 * Decrypt `path` into `dest`. The tag is checked at the end, so `dest` may already have received
 * data from a tampered file when this throws: check with `verifyFile` before restoring.
 */
export async function decryptFile(path: string, key: Buffer, dest: Writable): Promise<void> {
  const { size } = await stat(path);
  if (size < HEADER_LEN + TAG_LEN) throw new Error('Not a backup file (too small)');
  const fh = await open(path, 'r');
  const head = Buffer.alloc(HEADER_LEN);
  const tag = Buffer.alloc(TAG_LEN);
  try {
    await fh.read(head, 0, HEADER_LEN, 0);
    await fh.read(tag, 0, TAG_LEN, size - TAG_LEN);
  } finally {
    await fh.close();
  }
  if (!head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Not a backup file');
  const decipher = createDecipheriv('aes-256-gcm', key, head.subarray(MAGIC.length));
  decipher.setAuthTag(tag);
  const body = createReadStream(path, { start: HEADER_LEN, end: size - TAG_LEN - 1 });
  await pipeline(body, decipher, dest);
}

/** Decrypt to nowhere: proves the file is intact and was made with this key. */
export async function verifyFile(path: string, key: Buffer): Promise<void> {
  const { Writable } = await import('node:stream');
  await decryptFile(
    path,
    key,
    new Writable({
      write(_c, _e, cb) {
        cb();
      },
    }),
  ).catch((err: Error) => {
    throw new Error(
      /auth|unable to authenticate/i.test(err.message)
        ? 'The backup file is damaged or was made with a different TOKEN_ENCRYPTION_KEY'
        : err.message,
    );
  });
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}
