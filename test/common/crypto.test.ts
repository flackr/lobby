import { describe, expect, test } from '@jest/globals';

import {
  canonicalize,
  generateSigningKeyPair,
  generateUserKeyPair,
  importPrivateKey,
  importPublicKey,
  signEnvelope,
  signPayload,
  validateKeyPairMatch,
  validatePublicKeyJwk,
  verifyEnvelope,
  verifyPayload,
} from '../../src/common/crypto.ts';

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

  test('Generates non-extractable signing key pairs and validates public JWKs', async () => {
    const signingPair = await generateSigningKeyPair();
    expect(signingPair.privateKey.extractable).toBe(false);
    expect(signingPair.publicKey.extractable).toBe(true);
    expect(signingPair.publicKeyJwk.d).toBeUndefined();
    expect(await validatePublicKeyJwk(signingPair.publicKeyJwk)).toBe(true);

    // Private key cannot be exported.
    await expect(
      globalThis.crypto.subtle.exportKey('jwk', signingPair.privateKey)
    ).rejects.toThrow();

    // Can sign and verify envelopes using the non-extractable private key.
    const pub = await importPublicKey(signingPair.publicKeyJwk);
    const envelope = await signEnvelope(
      7,
      'kid-non-ext',
      { move: 'knight-f3' },
      signingPair.privateKey
    );
    expect(await verifyEnvelope(envelope, pub, 7)).toBe(true);

    // validatePublicKeyJwk rejects private material `d`, bad curves, and malformed values.
    const exportablePair = await generateUserKeyPair();
    expect(await validatePublicKeyJwk(exportablePair.privateKeyJwk)).toBe(
      false
    );
    expect(
      await validatePublicKeyJwk({
        ...signingPair.publicKeyJwk,
        crv: 'P-384',
      })
    ).toBe(false);
    expect(await validatePublicKeyJwk(null)).toBe(false);
    expect(await validatePublicKeyJwk({ kty: 'EC', crv: 'P-256' })).toBe(false);
  });
});
