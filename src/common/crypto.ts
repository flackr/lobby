import type { KeyAlgorithm, SignedEnvelope } from './types.ts';

export const DEFAULT_KEY_ALGORITHM: KeyAlgorithm = 'ECDSA-P256';
export const PREFERRED_KEY_ALGORITHM: KeyAlgorithm = 'Ed25519';

const ECDSA_KEY_GEN_PARAMS: EcKeyGenParams = {
  name: 'ECDSA',
  namedCurve: 'P-256',
};

const ECDSA_IMPORT_PARAMS: EcKeyImportParams = {
  name: 'ECDSA',
  namedCurve: 'P-256',
};

const ECDSA_SIGN_PARAMS: EcdsaParams = {
  name: 'ECDSA',
  hash: 'SHA-256',
};

const ED25519_PARAMS: AlgorithmIdentifier = {
  name: 'Ed25519',
};

export interface GenerateSigningKeyOptions {
  /** Whether the private key may be exported (defaults to `false`). */
  extractable?: boolean;
  /** Preferred signing algorithm (`'auto'` tries `Ed25519` and falls back to `ECDSA-P256`). */
  algorithm?: KeyAlgorithm | 'auto';
}

const textEncoder = new TextEncoder();

export interface GeneratedKeyPair {
  algorithm: KeyAlgorithm;
  publicKeyJwk: JsonWebKey;
  privateKeyJwk: JsonWebKey;
}

export interface GeneratedSigningKeyPair {
  algorithm: KeyAlgorithm;
  publicKeyJwk: JsonWebKey;
  publicKey: CryptoKey;
  privateKey: CryptoKey;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(base64Url: string): Uint8Array<ArrayBuffer> {
  const padded = base64Url
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(base64Url.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Deterministically serializes JSON-compatible values by sorting object keys
 * recursively, ensuring identical canonical strings across JS engines and round-trips.
 */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalize(item))).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`).join(',')}}`;
}

/**
 * Infers the Lobby `KeyAlgorithm` from a JWK's `kty` and `crv` fields.
 */
export function inferKeyAlgorithmFromJwk(jwk: JsonWebKey): KeyAlgorithm | null {
  if (jwk.kty === 'OKP' && jwk.crv === 'Ed25519') {
    return 'Ed25519';
  }
  if (jwk.kty === 'EC' && jwk.crv === 'P-256') {
    return 'ECDSA-P256';
  }
  return null;
}

function signParamsForKey(key: CryptoKey): AlgorithmIdentifier | EcdsaParams {
  if (key.algorithm.name === 'Ed25519') {
    return ED25519_PARAMS;
  }
  return ECDSA_SIGN_PARAMS;
}

/**
 * Generates a Web Crypto signing key pair with a non-extractable private key
 * by default, exporting only the sanitized public JWK.
 *
 * When `algorithm` is `'auto'` (the default), tries `Ed25519` first (~2x faster
 * than ECDSA P-256 on modern browsers/Node) and automatically falls back to
 * `ECDSA-P256` if the runtime does not support Web Crypto Ed25519.
 */
export async function generateSigningKeyPair(
  subtle: SubtleCrypto = globalThis.crypto.subtle,
  extractableOrOptions: boolean | GenerateSigningKeyOptions = false
): Promise<GeneratedSigningKeyPair> {
  const options: GenerateSigningKeyOptions =
    typeof extractableOrOptions === 'boolean'
      ? { extractable: extractableOrOptions, algorithm: 'auto' }
      : extractableOrOptions;
  const extractable = options.extractable ?? false;
  const preferred = options.algorithm ?? 'auto';

  if (preferred === 'Ed25519' || preferred === 'auto') {
    try {
      const keyPair = (await subtle.generateKey(
        ED25519_PARAMS,
        extractable,
        ['sign', 'verify']
      )) as CryptoKeyPair;
      const publicKeyJwk = await subtle.exportKey('jwk', keyPair.publicKey);
      return {
        algorithm: 'Ed25519',
        publicKeyJwk: sanitizePublicJwk(publicKeyJwk),
        publicKey: keyPair.publicKey,
        privateKey: keyPair.privateKey,
      };
    } catch (err) {
      if (preferred === 'Ed25519') {
        throw err;
      }
      // Runtime lacks Web Crypto Ed25519 support; fall back cleanly to ECDSA P-256.
    }
  }

  const keyPair = await subtle.generateKey(ECDSA_KEY_GEN_PARAMS, extractable, [
    'sign',
    'verify',
  ]);
  const publicKeyJwk = await subtle.exportKey('jwk', keyPair.publicKey);
  return {
    algorithm: 'ECDSA-P256',
    publicKeyJwk: sanitizePublicJwk(publicKeyJwk),
    publicKey: keyPair.publicKey,
    privateKey: keyPair.privateKey,
  };
}

/**
 * Generates an ECDSA P-256 Web Crypto key pair and exports both JWKs.
 */
export async function generateUserKeyPair(
  subtle: SubtleCrypto = globalThis.crypto.subtle
): Promise<GeneratedKeyPair> {
  const keyPair = await subtle.generateKey(ECDSA_KEY_GEN_PARAMS, true, [
    'sign',
    'verify',
  ]);
  const [publicKeyJwk, privateKeyJwk] = await Promise.all([
    subtle.exportKey('jwk', keyPair.publicKey),
    subtle.exportKey('jwk', keyPair.privateKey),
  ]);
  return {
    algorithm: DEFAULT_KEY_ALGORITHM,
    publicKeyJwk: sanitizePublicJwk(publicKeyJwk),
    privateKeyJwk,
  };
}

/**
 * Strips private key components and retains only public JWK fields
 * (supports both ECDSA P-256 and Ed25519).
 */
export function sanitizePublicJwk(jwk: JsonWebKey): JsonWebKey {
  if (jwk.kty === 'OKP' && jwk.crv === 'Ed25519') {
    return {
      kty: 'OKP',
      crv: 'Ed25519',
      x: jwk.x,
      ext: true,
      key_ops: ['verify'],
    };
  }
  return {
    kty: jwk.kty,
    crv: jwk.crv,
    x: jwk.x,
    y: jwk.y,
    ext: true,
    key_ops: ['verify'],
  };
}

export async function importPublicKey(
  publicKeyJwk: JsonWebKey,
  subtle: SubtleCrypto = globalThis.crypto.subtle,
  algorithm?: KeyAlgorithm
): Promise<CryptoKey> {
  const resolved = algorithm ?? inferKeyAlgorithmFromJwk(publicKeyJwk) ?? 'ECDSA-P256';
  const importParams =
    resolved === 'Ed25519' ? ED25519_PARAMS : ECDSA_IMPORT_PARAMS;
  return subtle.importKey(
    'jwk',
    sanitizePublicJwk(publicKeyJwk),
    importParams,
    false,
    ['verify']
  );
}

export async function importPrivateKey(
  privateKeyJwk: JsonWebKey,
  subtle: SubtleCrypto = globalThis.crypto.subtle,
  algorithm?: KeyAlgorithm
): Promise<CryptoKey> {
  const resolved = algorithm ?? inferKeyAlgorithmFromJwk(privateKeyJwk) ?? 'ECDSA-P256';
  if (resolved === 'Ed25519') {
    return subtle.importKey(
      'jwk',
      {
        kty: 'OKP',
        crv: 'Ed25519',
        x: privateKeyJwk.x,
        d: privateKeyJwk.d,
        ext: false,
        key_ops: ['sign'],
      },
      ED25519_PARAMS,
      false,
      ['sign']
    );
  }
  return subtle.importKey(
    'jwk',
    {
      kty: privateKeyJwk.kty,
      crv: privateKeyJwk.crv,
      x: privateKeyJwk.x,
      y: privateKeyJwk.y,
      d: privateKeyJwk.d,
      ext: false,
      key_ops: ['sign'],
    },
    ECDSA_IMPORT_PARAMS,
    false,
    ['sign']
  );
}

export async function signPayload(
  payload: unknown,
  privateKey: CryptoKey,
  subtle: SubtleCrypto = globalThis.crypto.subtle
): Promise<string> {
  const encoded = textEncoder.encode(canonicalize(payload));
  const signatureBuffer = await subtle.sign(
    signParamsForKey(privateKey),
    privateKey,
    encoded
  );
  return bytesToBase64Url(new Uint8Array(signatureBuffer));
}

export async function verifyPayload(
  payload: unknown,
  signature: string,
  publicKey: CryptoKey,
  subtle: SubtleCrypto = globalThis.crypto.subtle
): Promise<boolean> {
  if (typeof signature !== 'string' || signature.length === 0) {
    return false;
  }
  try {
    const encoded = textEncoder.encode(canonicalize(payload));
    const sigBytes = base64UrlToBytes(signature);
    return await subtle.verify(
      signParamsForKey(publicKey),
      publicKey,
      sigBytes,
      encoded
    );
  } catch {
    return false;
  }
}

export async function signEnvelope<T>(
  senderId: number,
  kid: string,
  payload: T,
  privateKey: CryptoKey,
  subtle: SubtleCrypto = globalThis.crypto.subtle
): Promise<SignedEnvelope<T>> {
  const signature = await signPayload(
    { senderId, kid, payload },
    privateKey,
    subtle
  );
  return { senderId, kid, payload, signature };
}

export async function verifyEnvelope<T>(
  envelope: SignedEnvelope<T>,
  publicKey: CryptoKey,
  expectedSenderId?: number,
  subtle: SubtleCrypto = globalThis.crypto.subtle
): Promise<boolean> {
  if (
    expectedSenderId !== undefined &&
    envelope.senderId !== expectedSenderId
  ) {
    return false;
  }
  if (!envelope.kid || !envelope.signature) {
    return false;
  }
  return verifyPayload(
    {
      senderId: envelope.senderId,
      kid: envelope.kid,
      payload: envelope.payload,
    },
    envelope.signature,
    publicKey,
    subtle
  );
}

/**
 * Validates that a client-supplied value is a valid ECDSA P-256 or Ed25519
 * public JWK (without private material `d`) that Web Crypto can import for
 * verification. When `expectedAlgorithm` is supplied, the JWK must match it.
 */
export async function validatePublicKeyJwk(
  publicKeyJwk: unknown,
  subtle: SubtleCrypto = globalThis.crypto.subtle,
  expectedAlgorithm?: KeyAlgorithm
): Promise<boolean> {
  if (!publicKeyJwk || typeof publicKeyJwk !== 'object') {
    return false;
  }
  const pub = publicKeyJwk as JsonWebKey;
  // Public key must never carry private material `d`.
  if (pub.d !== undefined) {
    return false;
  }
  const inferred = inferKeyAlgorithmFromJwk(pub);
  if (!inferred) {
    return false;
  }
  if (expectedAlgorithm && inferred !== expectedAlgorithm) {
    return false;
  }
  if (inferred === 'Ed25519') {
    if (typeof pub.x !== 'string' || pub.x.length === 0) {
      return false;
    }
  } else {
    if (
      typeof pub.x !== 'string' ||
      typeof pub.y !== 'string' ||
      pub.x.length === 0 ||
      pub.y.length === 0
    ) {
      return false;
    }
  }
  try {
    await importPublicKey(pub, subtle, inferred);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates that a client-supplied public and private JWK form a valid, matching
 * ECDSA P-256 key pair (including a live sign/verify proof-of-possession check).
 */
export async function validateKeyPairMatch(
  publicKeyJwk: unknown,
  privateKeyJwk: unknown,
  subtle: SubtleCrypto = globalThis.crypto.subtle
): Promise<boolean> {
  if (
    !publicKeyJwk ||
    typeof publicKeyJwk !== 'object' ||
    !privateKeyJwk ||
    typeof privateKeyJwk !== 'object'
  ) {
    return false;
  }
  const pub = publicKeyJwk as JsonWebKey;
  const priv = privateKeyJwk as JsonWebKey;

  if (
    pub.kty !== 'EC' ||
    pub.crv !== 'P-256' ||
    priv.kty !== 'EC' ||
    priv.crv !== 'P-256'
  ) {
    return false;
  }
  // Public key must never carry private material `d`.
  if (pub.d !== undefined) {
    return false;
  }
  if (
    typeof pub.x !== 'string' ||
    typeof pub.y !== 'string' ||
    typeof priv.x !== 'string' ||
    typeof priv.y !== 'string' ||
    typeof priv.d !== 'string' ||
    pub.x.length === 0 ||
    pub.y.length === 0 ||
    priv.d.length === 0
  ) {
    return false;
  }
  if (pub.x !== priv.x || pub.y !== priv.y) {
    return false;
  }

  try {
    const [importedPub, importedPriv] = await Promise.all([
      importPublicKey(pub, subtle),
      importPrivateKey(priv, subtle),
    ]);
    const challenge = { purpose: 'lobby-key-validation', x: pub.x, y: pub.y };
    const sig = await signPayload(challenge, importedPriv, subtle);
    return await verifyPayload(challenge, sig, importedPub, subtle);
  } catch {
    return false;
  }
}
