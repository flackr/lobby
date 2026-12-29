import { beforeAll, describe, expect, test } from '@jest/globals';

import { MockEnvironment, MockClient } from '../mock/environment.ts';
import { clock, lobbyDb, createLobbyServer } from '../mock/lobby.ts';
import type { RegistrationData } from '../../src/server/user.ts';
import type {
  UserInfo,
  UserKeyBundle,
  UserPublicKey,
} from '../../src/common/types.ts';
import {
  generateSigningKeyPair,
  generateUserKeyPair,
  importPublicKey,
  signEnvelope,
  verifyEnvelope,
} from '../../src/common/crypto.ts';

describe('user management', () => {
  beforeAll(async () => {
    await lobbyDb.initialized;
  }, 15_000);

  const tryCreate = async (
    client: MockClient,
    address: string,
    fields: Partial<RegistrationData>
  ) => {
    const generatedKeys =
      fields.publicKeyJwk === undefined && fields.privateKeyJwk === undefined
        ? await generateUserKeyPair()
        : null;
    const data: RegistrationData = {
      username: 'user',
      password: 'supersecret',
      alias: 'Bob',
      email: null,
      algorithm: generatedKeys?.algorithm,
      publicKeyJwk: generatedKeys ? generatedKeys.publicKeyJwk : null,
      privateKeyJwk: generatedKeys ? generatedKeys.privateKeyJwk : null,
      ...fields,
    };
    const formData = new FormData();
    for (const [key, value] of Object.entries(data)) {
      if (value !== null && value !== undefined) {
        formData.set(
          key,
          typeof value === 'string' ? value : JSON.stringify(value)
        );
      }
    }
    const response = await client.fetch(`${address}/api/register`, {
      method: 'POST',
      body: formData,
    });
    return response;
  };

  const tryLogin = async (
    client: MockClient,
    address: string,
    username: string,
    password: string
  ) => {
    const formData = new FormData();
    formData.set('username', username);
    formData.set('password', password);
    return client.fetch(`${address}/api/login`, {
      method: 'POST',
      body: formData,
    });
  };

  const extractVerificationCode = (text: string): string => {
    const codeMatch = text.match(/please enter.*:\s*([a-z0-9]{6})\s*/m);
    expect(codeMatch).not.toBeNull();
    return (codeMatch && codeMatch[1]) || '';
  };

  test('Registers a new user, verifies email and tests login', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server, transport } = createLobbyServer(world, {
      emailFrom: 'lobby-auth@example.com',
    });
    const address = await server.listen();

    const client = world.createClient();
    let response = await tryCreate(client, address, {
      username: 'verify-test',
      email: 'test@test.com',
    });
    expect(response.status).toBe(200);

    const lastMail = transport.getLastMail();
    if (!lastMail) {
      throw new Error('No e-mails sent');
    }
    expect(lastMail.from).toBe('lobby-auth@example.com');
    expect(lastMail.to).toBe('test@test.com');
    const code = extractVerificationCode(lastMail.text);
    expect(code).not.toBe('');

    const formData = new FormData();
    formData.set('email', 'test@test.com');
    formData.set('code', code);
    response = await client.fetch(`${address}/api/verify`, {
      method: 'POST',
      body: formData,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: 'ok' });

    // Verify session
    response = await client.fetch(`${address}/api/userinfo`);
    expect(response.status).toBe(200);
    let userInfo = (await response.json()) as UserInfo;
    expect(userInfo.user.username).toBe('verify-test');
    expect(userInfo.user.email).toBe('test@test.com');
    expect(userInfo.sessions[0].active_ip_address).toBe(client.ip);

    const client2 = world.createClient();
    response = await tryLogin(client2, address, 'verify-test', 'supersecret');
    expect(response.status).toBe(200);

    response = await client2.fetch(`${address}/api/userinfo`);
    expect(response.status).toBe(200);
    userInfo = (await response.json()) as UserInfo;
    expect(userInfo.sessions.length).toBe(2);
    expect(userInfo.sessions[1].active_ip_address).toBe(client2.ip);

    // Logout client2
    response = await client2.fetch(`${address}/api/logout`, {
      method: 'POST',
    });
    expect(response.status).toBe(200);

    // Expect userinfo to fail now
    response = await client2.fetch(`${address}/api/userinfo`);
    expect(response.status).toBe(401);

    // Ensure session was removed.
    response = await client.fetch(`${address}/api/userinfo`);
    expect(response.status).toBe(200);
    userInfo = (await response.json()) as UserInfo;
    expect(userInfo.sessions.length).toBe(1);

    await server.close();
  });

  test('Expires verification codes after configured verificationCodeMinutes', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server, transport } = createLobbyServer(world, {
      limits: {
        verificationCodeMinutes: 20,
      },
    });
    const address = await server.listen();

    const client = world.createClient();
    let response = await tryCreate(client, address, {
      username: 'expiry-test',
      email: 'expiry@test.com',
    });
    expect(response.status).toBe(200);
    const firstMail = transport.getLastMail();
    expect(firstMail).not.toBeNull();
    const expiredCode = extractVerificationCode(firstMail!.text);

    // Advance past the 20-minute window.
    await clock.advanceBy(20 * 60 * 1000 + 1000);

    let formData = new FormData();
    formData.set('email', 'expiry@test.com');
    formData.set('code', expiredCode);
    response = await client.fetch(`${address}/api/verify`, {
      method: 'POST',
      body: formData,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: 'failed' });

    // Resend a fresh code and verify within the window (at 19 minutes).
    response = await client.fetch(`${address}/api/verify/resend`, {
      method: 'POST',
    });
    expect(response.status).toBe(200);
    const secondMail = transport.getLastMail();
    expect(secondMail).not.toBeNull();
    const freshCode = extractVerificationCode(secondMail!.text);

    await clock.advanceBy(19 * 60 * 1000);
    formData = new FormData();
    formData.set('email', 'expiry@test.com');
    formData.set('code', ` ${freshCode.toUpperCase()} `);
    response = await client.fetch(`${address}/api/verify`, {
      method: 'POST',
      body: formData,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: 'ok' });

    // Once verified, resending returns 400 (no pending email verification).
    response = await client.fetch(`${address}/api/verify/resend`, {
      method: 'POST',
    });
    expect(response.status).toBe(400);

    await server.close();
  });

  test('Enforces verification email cooldown, per-IP, and global hourly limits', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server, transport } = createLobbyServer(world, {
      limits: {
        verificationEmailCooldownSeconds: 60,
        maxVerificationEmailsPerIPPerHour: 2,
        maxVerificationEmailsPerHour: 3,
        maxCreatedUsersPerIPPerHour: 20,
      },
    });
    const address = await server.listen();

    const client1 = world.createClient();
    const client2 = world.createClient();

    // 1st verification email from client1.
    let response = await tryCreate(client1, address, {
      username: 'email-limit-1',
      email: 'cooldown@test.com',
    });
    expect(response.status).toBe(200);
    expect(transport.getLastMail()).not.toBeNull();

    // Immediate resend to same email hits per-email cooldown.
    response = await client1.fetch(`${address}/api/verify/resend`, {
      method: 'POST',
    });
    expect(response.status).toBe(429);
    expect(transport.getLastMail()).toBeNull();

    // After cooldown elapses (61s), resend succeeds (2nd email from client1 / global #2).
    await clock.advanceBy(61 * 1000);
    response = await client1.fetch(`${address}/api/verify/resend`, {
      method: 'POST',
    });
    expect(response.status).toBe(200);
    expect(transport.getLastMail()).not.toBeNull();

    // 3rd email from client1 (even to a different address) hits per-IP limit (2/hr).
    response = await tryCreate(client1, address, {
      username: 'email-limit-2',
      email: 'other1@test.com',
    });
    expect(response.status).toBe(429);
    expect(transport.getLastMail()).toBeNull();

    // client2 (different IP) can still send 1 email (global #3).
    response = await tryCreate(client2, address, {
      username: 'email-limit-3',
      email: 'other2@test.com',
    });
    expect(response.status).toBe(200);
    expect(transport.getLastMail()).not.toBeNull();

    // Another client hits the global hourly limit (3/hr).
    const client3 = world.createClient();
    response = await tryCreate(client3, address, {
      username: 'email-limit-4',
      email: 'other3@test.com',
    });
    expect(response.status).toBe(429);
    expect(transport.getLastMail()).toBeNull();

    // After 1 hour, limits reset and client1 can send again.
    await clock.advanceBy(60 * 60 * 1000 + 1000);
    response = await tryCreate(client1, address, {
      username: 'email-limit-5',
      email: 'other4@test.com',
    });
    expect(response.status).toBe(200);
    expect(transport.getLastMail()).not.toBeNull();

    await server.close();
  });

  test('Rate limits failed login attempts per user and per IP', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      limits: {
        maxFailedLoginsPerUserPerHour: 2,
        maxFailedLoginsPerIPPerHour: 3,
      },
    });
    const address = await server.listen();

    const owner = world.createClient();
    expect(
      (
        await tryCreate(owner, address, {
          username: 'login-limit-user',
          password: 'correctpassword',
        })
      ).status
    ).toBe(200);

    const attackerA = world.createClient();
    const attackerB = world.createClient();

    // 2 failed attempts on login-limit-user hit the per-user limit (2/hr).
    expect(
      (await tryLogin(attackerA, address, 'login-limit-user', 'wrong1')).status
    ).toBe(401);
    expect(
      (await tryLogin(attackerA, address, 'login-limit-user', 'wrong2')).status
    ).toBe(401);
    // Even from a different IP, per-user limit blocks further attempts.
    expect(
      (
        await tryLogin(
          attackerB,
          address,
          'login-limit-user',
          'correctpassword'
        )
      ).status
    ).toBe(429);

    // attackerA still has 1 failed attempt left before hitting per-IP limit (3/hr).
    expect(
      (await tryLogin(attackerA, address, 'nonexistent-user', 'wrong')).status
    ).toBe(401);
    expect(
      (await tryLogin(attackerA, address, 'another-user', 'wrong')).status
    ).toBe(429);

    // After 1 hour, both per-user and per-IP login limits reset.
    await clock.advanceBy(60 * 60 * 1000 + 1000);
    expect(
      (
        await tryLogin(
          attackerA,
          address,
          'login-limit-user',
          'correctpassword'
        )
      ).status
    ).toBe(200);

    await server.close();
  });

  test('Enforces strict CORS origins and preflight headers', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      allowedOrigins: ['https://game.example.com'],
    });
    const address = await server.listen();

    const client = world.createClient();

    // Disallowed origin receives no Access-Control-Allow-Origin (no wildcard).
    let response = await client.fetch(`${address}/api/userinfo`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example.net' },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('access-control-allow-headers')).toContain(
      'Authorization'
    );

    // Allowed origin is reflected with credentials and Vary: Origin.
    response = await client.fetch(`${address}/api/userinfo`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://game.example.com' },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe(
      'https://game.example.com'
    );
    expect(response.headers.get('access-control-allow-credentials')).toBe(
      'true'
    );
    expect(response.headers.get('vary')).toBe('Origin');

    await server.close();
  });

  test('Registers a guest user (including default Guest alias with safeNames enabled)', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();

    const client1 = world.createClient();
    const result = await tryCreate(client1, address, {
      username: null,
      password: null,
      alias: 'Guest',
    });
    expect(result.status).toBe(200);
    await server.close();
  });

  test('Rejects unsafe aliases', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();

    const client = world.createClient();
    let result = await tryCreate(client, address, { alias: 'b4dn4m3' });
    expect(result.status).toBe(400);
    result = await tryCreate(client, address, { alias: 'alice' });
    expect(result.status).toBe(200);

    await server.close();
  });

  test('Registration of users is limited', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();

    const client1 = world.createClient();
    const client2 = world.createClient();
    let rejected = false;
    let created = 0;
    // Ensure that one ip is eventually rate limited.
    for (; created < 100; ++created) {
      const result = await tryCreate(client1, address, {
        username: `ratelimittest${created}`,
      });
      if (result.status == 429) {
        rejected = true;
        break;
      }
      expect(result.status).toBe(200);
      if (result.status != 200) {
        return;
      }
    }
    expect(rejected).toBe(true);
    // A different ip should still be allowed to create an account.
    expect(
      (
        await tryCreate(client2, address, {
          username: `ratelimittest${created++}`,
        })
      ).status
    ).toBe(200);

    // After enough time, client1 should be able to create again.
    await clock.advanceBy(1000 * 60 * 60 * 24 * 1);
    expect(
      (
        await tryCreate(client1, address, {
          username: `ratelimittest${created++}`,
        })
      ).status
    ).toBe(200);
    await server.close();
  });

  test('Registers client-generated per-session public keys without ever storing or returning private keys', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();

    const deviceA = world.createClient();
    const deviceB = world.createClient();
    const peerClient = world.createClient();

    // Registration no longer requires or returns cryptographic keys.
    let response = await tryCreate(deviceA, address, {
      username: 'crypto-user-1',
      password: 'supersecret',
      alias: 'Alice',
    });
    expect(response.status).toBe(200);
    const registerBody = (await response.json()) as Record<string, unknown>;
    expect(registerBody.key).toBeUndefined();

    // Fetch userId for crypto-user-1 (no key registered on this session yet).
    response = await deviceA.fetch(`${address}/api/userinfo`);
    expect(response.status).toBe(200);
    const userInfoA = (await response.json()) as UserInfo;
    expect(userInfoA.activeKey).toBeNull();
    const userIdA = userInfoA.user.id;

    // Device A generates a non-extractable keypair locally and registers ONLY its public JWK.
    const keyPairA = await generateSigningKeyPair();
    expect(keyPairA.privateKey.extractable).toBe(false);
    response = await deviceA.fetch(`${address}/api/keys/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        algorithm: keyPairA.algorithm,
        public_key_jwk: keyPairA.publicKeyJwk,
      }),
    });
    expect(response.status).toBe(200);
    const regKeyA = (await response.json()) as {
      key: UserKeyBundle & Record<string, unknown>;
    };
    expect(regKeyA.key.kid).toBeTruthy();
    expect(regKeyA.key.publicKeyJwk.x).toBe(keyPairA.publicKeyJwk.x);
    expect(regKeyA.key.privateKeyJwk).toBeUndefined();

    response = await deviceA.fetch(`${address}/api/userinfo`);
    const userInfoAAfterReg = (await response.json()) as UserInfo;
    expect(userInfoAAfterReg.activeKey).toEqual(regKeyA.key);

    // Device B logs into the same account -> receives NO private key and registers its own distinct key.
    response = await tryLogin(
      deviceB,
      address,
      'crypto-user-1',
      'supersecret'
    );
    expect(response.status).toBe(200);
    const loginBody = (await response.json()) as Record<string, unknown>;
    expect(loginBody.key).toBeUndefined();

    const keyPairB = await generateSigningKeyPair();
    response = await deviceB.fetch(`${address}/api/keys/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        algorithm: keyPairB.algorithm,
        public_key_jwk: keyPairB.publicKeyJwk,
      }),
    });
    expect(response.status).toBe(200);
    const regKeyB = (await response.json()) as { key: UserKeyBundle };
    expect(regKeyB.key.kid).not.toBe(regKeyA.key.kid);

    // Register a separate peer user who fetches user A's public keys.
    response = await tryCreate(peerClient, address, {
      username: 'crypto-peer-2',
      password: 'supersecret',
      alias: 'Bob',
    });
    expect(response.status).toBe(200);

    response = await peerClient.fetch(`${address}/api/users/${userIdA}/keys`);
    expect(response.status).toBe(200);
    const publicKeysBody = (await response.json()) as {
      userId: number;
      keys: (UserPublicKey & Record<string, unknown>)[];
    };
    expect(publicKeysBody.userId).toBe(userIdA);
    expect(publicKeysBody.keys.length).toBe(2);
    const fetchedPubKeyB = publicKeysBody.keys.find(
      (k) => k.kid === regKeyB.key.kid
    )!;
    expect(fetchedPubKeyB).toBeDefined();
    expect(fetchedPubKeyB.revoked_at).toBeNull();
    expect(fetchedPubKeyB.retired_at).toBeNull();
    // Private key material must NEVER exist in DB responses.
    expect(fetchedPubKeyB.encrypted_private_key).toBeUndefined();
    expect(fetchedPubKeyB.privateKeyJwk).toBeUndefined();
    expect(fetchedPubKeyB.public_key_jwk.d).toBeUndefined();

    // Device B signs an action using its non-extractable private key; peer verifies with public key.
    const pubFromServer = await importPublicKey(fetchedPubKeyB.public_key_jwk);
    const signed = await signEnvelope(
      userIdA,
      regKeyB.key.kid,
      { move: 'e2e4' },
      keyPairB.privateKey
    );
    expect(await verifyEnvelope(signed, pubFromServer, userIdA)).toBe(true);
    // Tampering fails verification.
    expect(
      await verifyEnvelope(
        { ...signed, payload: { move: 'e2e5' } },
        pubFromServer,
        userIdA
      )
    ).toBe(false);

    // Another user cannot revoke user A's key.
    const revokeForm = new FormData();
    revokeForm.set('kid', regKeyA.key.kid);
    response = await peerClient.fetch(`${address}/api/keys/revoke`, {
      method: 'POST',
      body: revokeForm,
    });
    expect(response.status).toBe(404);

    // User A revokes device A's key -> revoked_at is set and device A's activeKey becomes null,
    // while device B's key remains active.
    response = await deviceA.fetch(`${address}/api/keys/revoke`, {
      method: 'POST',
      body: revokeForm,
    });
    expect(response.status).toBe(200);

    response = await peerClient.fetch(`${address}/api/users/${userIdA}/keys`);
    const afterRevoke = (await response.json()) as {
      userId: number;
      keys: UserPublicKey[];
    };
    const keyARow = afterRevoke.keys.find((k) => k.kid === regKeyA.key.kid)!;
    const keyBRow = afterRevoke.keys.find((k) => k.kid === regKeyB.key.kid)!;
    expect(keyARow.revoked_at).not.toBeNull();
    expect(keyBRow.revoked_at).toBeNull();

    response = await deviceA.fetch(`${address}/api/userinfo`);
    const userInfoAfterRevoke = (await response.json()) as UserInfo;
    expect(userInfoAfterRevoke.activeKey).toBeNull();

    await server.close();
  });

  test('Rejects signing key registration with missing, malformed, or private-material JWKs', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();

    const client = world.createClient();
    expect(
      (
        await tryCreate(client, address, {
          username: 'bad-keys-user',
          password: 'supersecret',
          alias: 'Alice',
        })
      ).status
    ).toBe(200);

    const exportablePair = await generateUserKeyPair();

    // Missing public key.
    expect(
      (
        await client.fetch(`${address}/api/keys/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        })
      ).status
    ).toBe(400);

    // Unsupported algorithm.
    expect(
      (
        await client.fetch(`${address}/api/keys/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            algorithm: 'RS256',
            public_key_jwk: exportablePair.publicKeyJwk,
          }),
        })
      ).status
    ).toBe(400);

    // Private key passed as public key (`d` present in public_key_jwk) must be rejected.
    expect(
      (
        await client.fetch(`${address}/api/keys/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            algorithm: 'ECDSA-P256',
            public_key_jwk: exportablePair.privateKeyJwk,
          }),
        })
      ).status
    ).toBe(400);

    // Malformed JWK rejected.
    expect(
      (
        await client.fetch(`${address}/api/keys/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            algorithm: 'ECDSA-P256',
            public_key_jwk: { kty: 'EC', crv: 'P-256', x: 'not-valid', y: '' },
          }),
        })
      ).status
    ).toBe(400);

    await server.close();
  });

  test('Guest users can upgrade in place to a full account and sign in on another device', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server, transport } = createLobbyServer(world);
    const address = await server.listen();

    const guestDevice = world.createClient();
    const otherDevice = world.createClient();
    const existingUserClient = world.createClient();
    const anonClient = world.createClient();

    // Create another user so we can test duplicate-username rejection.
    expect(
      (
        await tryCreate(existingUserClient, address, {
          username: 'taken-upgrade-name',
          password: 'supersecret',
          alias: 'Bob',
        })
      ).status
    ).toBe(200);

    // 1. Register as a guest (no username, no password, no email).
    const guestReg = await tryCreate(guestDevice, address, {
      username: null,
      password: null,
      alias: 'Guest',
      email: null,
    });
    expect(guestReg.status).toBe(200);

    const beforeResp = await guestDevice.fetch(`${address}/api/userinfo`);
    expect(beforeResp.status).toBe(200);
    const beforeInfo = (await beforeResp.json()) as UserInfo;
    expect(beforeInfo.isGuest).toBe(true);
    expect(beforeInfo.user.username).toBe(`user-${beforeInfo.user.id}`);
    expect(beforeInfo.user.alias).toBe('Guest');

    // Also obtain a delegated OAuth token with a client-generated key for this guest.
    const guestGameKey = await generateSigningKeyPair();
    const authResp = await guestDevice.fetch(`${address}/api/auth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uri: 'https://game.example/cb',
        base_url: 'https://game.example',
        scope: 'profile rooms',
      }),
    });
    expect(authResp.status).toBe(200);
    const { code } = (await authResp.json()) as { code: string };
    const tokenResp = await anonClient.fetch(`${address}/api/auth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code,
        redirect_uri: 'https://game.example/cb',
        algorithm: guestGameKey.algorithm,
        public_key_jwk: guestGameKey.publicKeyJwk,
      }),
    });
    expect(tokenResp.status).toBe(200);
    const { token: delegatedToken, key: guestDelegatedKey } =
      (await tokenResp.json()) as {
        token: string;
        key: UserKeyBundle;
      };
    expect(guestDelegatedKey.kid).toBeTruthy();

    // 2. Auth & validation checks.
    expect(
      (
        await anonClient.fetch(`${address}/api/user/upgrade`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: 'upgraded-guest',
            password: 'newpassword123',
          }),
        })
      ).status
    ).toBe(401);

    expect(
      (
        await anonClient.fetch(`${address}/api/user/upgrade`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${delegatedToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            username: 'upgraded-guest',
            password: 'newpassword123',
          }),
        })
      ).status
    ).toBe(403);

    // Reserved user-* username rejected (400).
    expect(
      (
        await guestDevice.fetch(`${address}/api/user/upgrade`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: 'user-999',
            password: 'newpassword123',
          }),
        })
      ).status
    ).toBe(400);

    // Short password rejected (400).
    expect(
      (
        await guestDevice.fetch(`${address}/api/user/upgrade`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: 'upgraded-guest',
            password: '123',
          }),
        })
      ).status
    ).toBe(400);

    // Unsafe alias rejected (400).
    expect(
      (
        await guestDevice.fetch(`${address}/api/user/upgrade`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: 'upgraded-guest',
            password: 'newpassword123',
            alias: 'NotInSafeNames',
          }),
        })
      ).status
    ).toBe(400);

    // Taken username rejected (409).
    expect(
      (
        await guestDevice.fetch(`${address}/api/user/upgrade`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: 'taken-upgrade-name',
            password: 'newpassword123',
            alias: 'Alice',
          }),
        })
      ).status
    ).toBe(409);

    // 3. Successful upgrade preserving user ID, keys, and sessions + sending verification email.
    const upgradeForm = new FormData();
    upgradeForm.set('username', 'upgraded-guest');
    upgradeForm.set('password', 'newpassword123');
    upgradeForm.set('alias', 'Alice');
    upgradeForm.set('email', 'upgraded-guest@example.com');
    const upgradeResp = await guestDevice.fetch(`${address}/api/user/upgrade`, {
      method: 'POST',
      body: upgradeForm,
    });
    expect(upgradeResp.status).toBe(200);

    const afterResp = await guestDevice.fetch(`${address}/api/userinfo`);
    expect(afterResp.status).toBe(200);
    const afterInfo = (await afterResp.json()) as UserInfo;
    expect(afterInfo.isGuest).toBe(false);
    expect(afterInfo.user.id).toBe(beforeInfo.user.id);
    expect(afterInfo.user.username).toBe('upgraded-guest');
    expect(afterInfo.user.alias).toBe('Alice');
    expect(afterInfo.user.verification_email).toBe('upgraded-guest@example.com');
    expect(afterInfo.activeKey).toEqual(beforeInfo.activeKey);
    // Existing sessions (first-party + game session) and their registered signing keys remain intact.
    expect(afterInfo.sessions.length).toBeGreaterThanOrEqual(2);
    const gameInfoAfterUpgrade = (await (
      await anonClient.fetch(`${address}/api/userinfo`, {
        headers: { Authorization: `Bearer ${delegatedToken}` },
      })
    ).json()) as UserInfo;
    expect(gameInfoAfterUpgrade.activeKey?.kid).toBe(guestDelegatedKey.kid);

    // Verification email was sent and can be verified.
    const mail = transport.getLastMail();
    expect(mail).not.toBeNull();
    expect(mail!.to).toBe('upgraded-guest@example.com');

    // 4. Another device can now log into the exact same account!
    const loginResp = await tryLogin(
      otherDevice,
      address,
      'upgraded-guest',
      'newpassword123'
    );
    expect(loginResp.status).toBe(200);

    const otherInfoResp = await otherDevice.fetch(`${address}/api/userinfo`);
    const otherInfo = (await otherInfoResp.json()) as UserInfo;
    expect(otherInfo.user.id).toBe(beforeInfo.user.id);
    expect(otherInfo.isGuest).toBe(false);

    // 5. Already-upgraded account cannot be upgraded again (409).
    expect(
      (
        await guestDevice.fetch(`${address}/api/user/upgrade`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: 'another-name',
            password: 'newpassword123',
          }),
        })
      ).status
    ).toBe(409);

    await server.close();
  });
});
