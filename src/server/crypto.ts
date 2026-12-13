import { base64UrlToBytes, bytesToBase64Url } from '../common/crypto.ts';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const ENCRYPTION_VERSION = 'v1';
const IV_LENGTH_BYTES = 12;

async function deriveEncryptionKey(
  secret: string,
  subtle: SubtleCrypto
): Promise<CryptoKey> {
  const hash = await subtle.digest('SHA-256', textEncoder.encode(secret));
  return subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

/**
 * Encrypts a user's private JWK at rest using AES-256-GCM.
 */
export async function encryptPrivateKey(
  privateKeyJwk: JsonWebKey,
  secret: string,
  cryptoImpl: Crypto = globalThis.crypto
): Promise<string> {
  if (!secret) {
    throw new Error('Missing key encryption secret');
  }
  const aesKey = await deriveEncryptionKey(secret, cryptoImpl.subtle);
  const iv = cryptoImpl.getRandomValues(new Uint8Array(IV_LENGTH_BYTES));
  const plaintext = textEncoder.encode(JSON.stringify(privateKeyJwk));
  const ciphertext = await cryptoImpl.subtle.encrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    plaintext
  );
  return `${ENCRYPTION_VERSION}.${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(ciphertext))}`;
}

/**
 * Decrypts an AES-256-GCM encrypted private JWK stored on the server.
 */
export async function decryptPrivateKey(
  encrypted: string,
  secret: string,
  cryptoImpl: Crypto = globalThis.crypto
): Promise<JsonWebKey> {
  if (!secret) {
    throw new Error('Missing key encryption secret');
  }
  const parts = encrypted.split('.');
  if (parts.length !== 3 || parts[0] !== ENCRYPTION_VERSION) {
    throw new Error('Unsupported encrypted private key format');
  }
  const aesKey = await deriveEncryptionKey(secret, cryptoImpl.subtle);
  const iv = base64UrlToBytes(parts[1]);
  const ciphertext = base64UrlToBytes(parts[2]);
  const plaintext = await cryptoImpl.subtle.decrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    ciphertext
  );
  return JSON.parse(textDecoder.decode(plaintext)) as JsonWebKey;
}
