import { describe, expect, test } from '@jest/globals';

import { MockEnvironment, MockClient } from '../mock/environment.ts';
import { clock, lobbyDb, createLobbyServer } from '../mock/lobby.ts';
import type { RegistrationData } from '../../src/server/user.ts';
import type { UserInfo } from '../../src/common/types.ts';

describe('user management', () => {
  const tryCreate = async (
    client: MockClient,
    address: string,
    fields: Partial<RegistrationData>
  ) => {
    const data: RegistrationData = {
      username: 'user',
      password: 'supersecret',
      alias: 'Bob',
      email: null,
      ...fields,
    };
    const formData = new FormData();
    for (const entry of Object.entries(data)) {
      if (entry[1] !== null) {
        formData.set(entry[0], entry[1] as string);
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
    formData.set('code', freshCode);
    response = await client.fetch(`${address}/api/verify`, {
      method: 'POST',
      body: formData,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: 'ok' });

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

  test('Registers a guest user', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();

    const client1 = world.createClient();
    const result = await tryCreate(client1, address, {
      username: null,
      password: null,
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
});
