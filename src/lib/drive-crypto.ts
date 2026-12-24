import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * drive-crypto.ts — AES-256-GCM encryption for Google Drive OAuth tokens
 * at rest (SaaS v2, Workstream B).
 *
 * Key: env `DRIVE_TOKEN_ENCRYPTION_KEY`. Accepts either a 64-char hex
 * string (32 raw bytes — generate with
 * `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`)
 * or any other string, which is SHA-256-hashed to 32 bytes. A DIFFERENT
 * key from SESSION_SECRET on purpose: rotating the session secret must
 * never invalidate stored Drive tokens, and vice versa.
 *
 * Format: `v1:<iv-b64>:<tag-b64>:<ciphertext-b64>`. The `v1` prefix leaves
 * room for a future algorithm change. Tokens are NEVER logged — neither
 * this module nor any caller prints a plaintext token.
 */
export class DriveEncryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DriveEncryptionError";
  }
}

function encryptionKey(): Buffer {
  const raw = process.env.DRIVE_TOKEN_ENCRYPTION_KEY;
  if (!raw) {
    throw new DriveEncryptionError(
      "DRIVE_TOKEN_ENCRYPTION_KEY is not set. Generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"",
    );
  }
  if (/^[0-9a-fA-F]{64}$/.test(raw.trim())) {
    return Buffer.from(raw.trim(), "hex");
  }
  return createHash("sha256").update(raw).digest();
}

/** Encrypt a plaintext token for storage. Returns the `v1:…` envelope. */
export function encryptToken(plaintext: string): string {
  const key = encryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
}

/** Decrypt a `v1:…` envelope back to the plaintext token. */
export function decryptToken(envelope: string): string {
  const parts = envelope.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new DriveEncryptionError("Stored Drive token is not a recognised v1 envelope.");
  }
  const key = encryptionKey();
  const iv = Buffer.from(parts[1], "base64");
  const tag = Buffer.from(parts[2], "base64");
  const ciphertext = Buffer.from(parts[3], "base64");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new DriveEncryptionError("Stored Drive token could not be decrypted (wrong key or tampered data).");
  }
}

/** Is an encryption key configured (so a Drive connection CAN be saved)? */
export function isDriveEncryptionConfigured(): boolean {
  return !!process.env.DRIVE_TOKEN_ENCRYPTION_KEY;
}
