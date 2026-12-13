import { describe, expect, test } from '@jest/globals';

import {
  canonicalize,
  generateUserKeyPair,
  importPrivateKey,
  importPublicKey,
  signEnvelope,
  signPayload,
  validateKeyPairMatch,
  verifyEnvelope,
  verifyPayload,
} from '../../src/common/crypto.ts';
import {
  decryptPrivateKey,
  encryptPrivateKey,
} from '../../src/server/crypto.ts';

describe('web crypto identity helpers', () => {
  test('Canonicalizes objects deterministically regardless of key order', () => {
    const a = { z: 1, a: { d: 4, b: 2, c: undefined }, arr: [3, { y: 1, x: 2 }] };
    const b = { arr: [3, { x: 2, y: 1 }], a: { b: 2, d: 4 }, z: 1 };
    expect(canonicalize(a)).toBe(canonicalize(b));
  });

  test('Signs and verifies payloads and rejects tampering', async () => {
    const keyPairA = await generateUserKeyPair();
    const keyPairB = await generateUserKeyPair();

    const privA = await importPrivateKey(keyPairA.privateKeyJwk);
    const pubA = await importPublicKey(keyPairA.publicKeyJwk);
    const pubB = await importPublicKey(keyPairB.publicKeyJwk);

    const payload = { action: 'move', x: 10, y: 20 };
    const signature = await signPayload(payload, privA);

    // Same payload with different key order verifies cleanly.
    expect(
      await verifyPayload({ y: 20, x: 10, action: 'move' }, signature, pubA)
    ).toBe(true);

    // Tampered payload, wrong key, or malformed signature must fail.
    expect(
      await verifyPayload({ action: 'move', x: 11, y: 20 }, signature, pubA)
    ).toBe(false);
    expect(await verifyPayload(payload, signature, pubB)).toBe(false);
    expect(await verifyPayload(payload, 'not-a-valid-signature', pubA)).toBe(
      false
    );
  });

  test('Signs and verifies envelopes with sender binding', async () => {
    const keyPair = await generateUserKeyPair();
    const priv = await importPrivateKey(keyPair.privateKeyJwk);
    const pub = await importPublicKey(keyPair.publicKeyJwk);

    const envelope = await signEnvelope(42, 'kid-1', { vote: 'A' }, priv);
    expect(await verifyEnvelope(envelope, pub, 42)).toBe(true);
    // Mismatched expected sender ID fails.
    expect(await verifyEnvelope(envelope, pub, 99)).toBe(false);
    // Tampering with senderId fails signature check.
    expect(await verifyEnvelope({ ...envelope, senderId: 99 }, pub, 99)).toBe(
      false
    );
    // Tampering with payload fails signature check.
    expect(
      await verifyEnvelope({ ...envelope, payload: { vote: 'B' } }, pub, 42)
    ).toBe(false);
  });

  test('Validates matching key pairs and rejects malformed or mismatched pairs', async () => {
    const pairA = await generateUserKeyPair();
    const pairB = await generateUserKeyPair();

    expect(
      await validateKeyPairMatch(pairA.publicKeyJwk, pairA.privateKeyJwk)
    ).toBe(true);

    // Mismatched public and private keys.
    expect(
      await validateKeyPairMatch(pairA.publicKeyJwk, pairB.privateKeyJwk)
    ).toBe(false);

    // Public key containing private material `d` is rejected.
    expect(
      await validateKeyPairMatch(pairA.privateKeyJwk, pairA.privateKeyJwk)
    ).toBe(false);

    // Missing private key `d` is rejected.
    expect(
      await validateKeyPairMatch(pairA.publicKeyJwk, pairA.publicKeyJwk)
    ).toBe(false);

    // Null / malformed values rejected.
    expect(await validateKeyPairMatch(null, pairA.privateKeyJwk)).toBe(false);
    expect(await validateKeyPairMatch(pairA.publicKeyJwk, null)).toBe(false);
  });

  test('Encrypts and decrypts private keys at rest with AES-256-GCM', async () => {
    const pair = await generateUserKeyPair();
    const secret = 'super-secret-master-key';

    const encrypted1 = await encryptPrivateKey(pair.privateKeyJwk, secret);
    const encrypted2 = await encryptPrivateKey(pair.privateKeyJwk, secret);

    // Random IVs ensure ciphertexts differ and plaintext JWK is not leaked.
    expect(encrypted1).not.toBe(encrypted2);
    expect(encrypted1).not.toContain(pair.privateKeyJwk.d!);

    const decrypted = await decryptPrivateKey(encrypted1, secret);
    expect(decrypted).toEqual(pair.privateKeyJwk);

    // Wrong secret or tampered ciphertext fails decryption.
    await expect(
      decryptPrivateKey(encrypted1, 'wrong-secret')
    ).rejects.toThrow();
    await expect(
      decryptPrivateKey(`${encrypted1}tamper`, secret)
    ).rejects.toThrow();
  });
});
