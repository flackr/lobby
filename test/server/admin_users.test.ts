import { beforeAll, describe, expect, test } from '@jest/globals';

import { generateUserKeyPair } from '../../src/common/crypto.ts';
import type {
  AdminUserDetailResponse,
  AdminUsersListResponse,
  UserInfo,
} from '../../src/common/types.ts';
import { LobbyClient } from '../../src/library/index.ts';
import { MockEnvironment, type MockClient } from '../mock/environment.ts';
import { clock, createLobbyServer, lobbyDb } from '../mock/lobby.ts';

async function registerUser(
  client: MockClient,
  address: string,
  options: {
    username: string | null;
    password: string | null;
    alias: string;
    email?: string | null;
  }
) {
  const keys = await generateUserKeyPair();
  const form = new FormData();
  if (options.username !== null) form.set('username', options.username);
  if (options.password !== null) form.set('password', options.password);
  if (options.email) form.set('email', options.email);
  form.set('alias', options.alias);
  form.set('algorithm', keys.algorithm);
  form.set('publicKeyJwk', JSON.stringify(keys.publicKeyJwk));
  form.set('privateKeyJwk', JSON.stringify(keys.privateKeyJwk));
  const res = await client.fetch(`${address}/api/register`, {
    method: 'POST',
    body: form,
  });
  expect(res.status).toBe(200);
  const infoRes = await client.fetch(`${address}/api/userinfo`);
  expect(infoRes.status).toBe(200);
  return (await infoRes.json()) as UserInfo;
}

async function createAuthedSdk(
  world: MockEnvironment,
  uiClient: MockClient,
  address: string,
  baseUrl: string
) {
  const netClient = world.createClient({ latency: 10 });
  const sdk = new LobbyClient({
    serverUrl: address,
    fetch: netClient.fetch.bind(netClient),
    WebSocket: netClient.WebSocket,
    RTCPeerConnection: netClient.RTCPeerConnection,
    clock: world.clock.api(),
    autoStatsReporting: false,
  });

  const redirectUri = `${baseUrl}/cb`;
  const authResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      redirect_uri: redirectUri,
      base_url: baseUrl,
      scope: 'profile rooms',
    }),
  });
  expect(authResp.status).toBe(200);
  const { code } = (await authResp.json()) as { code: string };
  await sdk.exchangeAuthCode({ code, redirectUri });
  return { netClient, sdk };
}

describe('Admin user management (/admin/users)', () => {
  beforeAll(async () => {
    await lobbyDb.initialized;
  });

  test('enforces first-party admin auth and serves shared admin navigation', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();

    const adminUi = world.createClient();
    const regularUi = world.createClient();
    const anon = world.createClient();

    await registerUser(adminUi, address, {
      username: 'uadmin-alice',
      password: 'supersecret',
      alias: 'Alice',
    });
    const regularInfo = await registerUser(regularUi, address, {
      username: 'uadmin-bob',
      password: 'supersecret',
      alias: 'Bob',
    });

    await lobbyDb.query(
      `UPDATE users SET access_level = 'admin' WHERE username = $1;`,
      ['uadmin-alice']
    );

    const { netClient: adminNet, sdk: adminSdk } = await createAuthedSdk(
      world,
      adminUi,
      address,
      'https://uadmin-game.example'
    );

    // Anon -> 401, regular user -> 403, delegated admin Bearer token -> 403.
    for (const [method, path, body] of [
      ['GET', '/admin/users', undefined],
      ['GET', '/api/admin/users', undefined],
      ['GET', `/api/admin/users/${regularInfo.user.id}`, undefined],
      [
        'POST',
        `/api/admin/users/${regularInfo.user.id}/password`,
        { password: 'newpassword' },
      ],
      [
        'POST',
        `/api/admin/users/${regularInfo.user.id}/ban`,
        { banned: true },
      ],
      [
        'POST',
        `/api/admin/users/${regularInfo.user.id}/access-level`,
        { accessLevel: 'admin' },
      ],
      [
        'POST',
        `/api/admin/users/${regularInfo.user.id}/profile`,
        { alias: 'Cathy' },
      ],
      ['POST', `/api/admin/users/${regularInfo.user.id}/revoke-sessions`, {}],
      ['DELETE', `/api/admin/users/${regularInfo.user.id}`, undefined],
    ] as const) {
      const initBase = body
        ? {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : { method };
      expect((await anon.fetch(`${address}${path}`, initBase)).status).toBe(401);
      expect((await regularUi.fetch(`${address}${path}`, initBase)).status).toBe(
        403
      );
      expect(
        (
          await adminNet.fetch(`${address}${path}`, {
            ...initBase,
            headers: {
              ...(initBase.headers || {}),
              Authorization: `Bearer ${adminSdk.session!.token}`,
            },
          })
        ).status
      ).toBe(403);
    }

    // First-party admin gets /admin/users HTML and /admin/stats HTML with shared nav links.
    const usersPage = await adminUi.fetch(`${address}/admin/users`);
    expect(usersPage.status).toBe(200);
    const usersHtml = await usersPage.text();
    expect(usersHtml).toContain('Lobby Admin Users');
    expect(usersHtml).toContain('href="/admin/stats"');
    expect(usersHtml).toContain('href="/admin/users"');
    expect(usersHtml).toContain('/api/admin/users');

    const statsPage = await adminUi.fetch(`${address}/admin/stats`);
    expect(statsPage.status).toBe(200);
    expect(await statsPage.text()).toContain('href="/admin/users"');

    // /admin redirects to /admin/stats for authenticated admins.
    const adminRoot = await adminUi.fetch(`${address}/admin`);
    expect(adminRoot.status).toBe(302);
    expect(adminRoot.headers.get('location')).toBe('/admin/stats');

    await server.close();
  });

  test('lists, searches, filters, inspects live presence, sets recovery password, bans/unbans, and deletes users', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();

    const adminUi = world.createClient({ ip: '10.99.0.1' });
    const bobUi = world.createClient({ ip: '10.99.0.22' });
    const guestUi = world.createClient({ ip: '10.99.0.33' });
    const bobRecoveryDevice = world.createClient({ ip: '10.99.0.44' });

    const adminInfo = await registerUser(adminUi, address, {
      username: 'mgmt-admin',
      password: 'adminpassword',
      alias: 'Alice',
    });
    const bobInfo = await registerUser(bobUi, address, {
      username: 'mgmt-bob',
      password: 'oldpassword',
      alias: 'Bob',
      email: 'mgmt-bob@example.com',
    });
    const guestInfo = await registerUser(guestUi, address, {
      username: null,
      password: null,
      alias: 'Guest',
    });

    await lobbyDb.query(
      `UPDATE users SET access_level = 'admin' WHERE id = $1;`,
      [adminInfo.user.id]
    );

    // Connect Bob to a live room so we can verify online presence & WS disconnect on ban/revoke.
    const gameUrl = 'https://mgmt-game.example';
    const { sdk: bobSdk } = await createAuthedSdk(
      world,
      bobUi,
      address,
      gameUrl
    );
    const bobRoomInfo = await bobSdk.createRoom({
      name: 'Bob Live Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const bobJoinedRoom = await bobSdk.joinRoom({ roomId: bobRoomInfo.id });
    await clock.advanceBy(100);

    // 1. List + filter online + search by IP / username.
    const onlineRes = await adminUi.fetch(
      `${address}/api/admin/users?filter=online`
    );
    expect(onlineRes.status).toBe(200);
    const onlineData = (await onlineRes.json()) as AdminUsersListResponse;
    expect(onlineData.summary.onlineUsers).toBe(1);
    expect(onlineData.users.map((u) => u.id)).toEqual([bobInfo.user.id]);
    expect(onlineData.users[0].onlineConnections).toBe(1);
    expect(onlineData.users[0].onlineRooms[0].roomId).toBe(bobRoomInfo.id);

    const ipSearchRes = await adminUi.fetch(
      `${address}/api/admin/users?search=${encodeURIComponent('10.99.0.33')}`
    );
    const ipSearchData = (await ipSearchRes.json()) as AdminUsersListResponse;
    expect(ipSearchData.users.map((u) => u.id)).toEqual([guestInfo.user.id]);
    expect(ipSearchData.users[0].isGuest).toBe(true);

    // 2. Detail view returns sessions, keys, rooms, and live presence (never hashed_password).
    const detailRes = await adminUi.fetch(
      `${address}/api/admin/users/${bobInfo.user.id}`
    );
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as AdminUserDetailResponse;
    expect(detail.user.id).toBe(bobInfo.user.id);
    expect(detail.sessions.length).toBeGreaterThanOrEqual(2);
    expect(detail.activeKeyCount).toBe(1);
    expect(detail.recentRooms.map((r) => r.id)).toContain(bobRoomInfo.id);
    expect(
      (detail.user as unknown as Record<string, unknown>).hashed_password
    ).toBeUndefined();

    // 3. Admin sets a recovery password for Bob (and revokes existing sessions).
    const pwRes = await adminUi.fetch(
      `${address}/api/admin/users/${bobInfo.user.id}/password`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: 'recovered-temp-password',
          revokeSessions: true,
        }),
      }
    );
    expect(pwRes.status).toBe(200);
    await clock.advanceBy(100);

    // Bob's old session is now invalid (401), old password fails (401), new recovery password succeeds (200)!
    expect((await bobUi.fetch(`${address}/api/userinfo`)).status).toBe(401);

    const badLoginForm = new FormData();
    badLoginForm.set('username', 'mgmt-bob');
    badLoginForm.set('password', 'oldpassword');
    expect(
      (
        await bobRecoveryDevice.fetch(`${address}/api/login`, {
          method: 'POST',
          body: badLoginForm,
        })
      ).status
    ).toBe(401);

    const goodLoginForm = new FormData();
    goodLoginForm.set('username', 'mgmt-bob');
    goodLoginForm.set('password', 'recovered-temp-password');
    expect(
      (
        await bobRecoveryDevice.fetch(`${address}/api/login`, {
          method: 'POST',
          body: goodLoginForm,
        })
      ).status
    ).toBe(200);

    // 4. Admin updates Bob's profile (alias + mark pending email verified).
    const profRes = await adminUi.fetch(
      `${address}/api/admin/users/${bobInfo.user.id}/profile`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias: 'Donald', verifyEmail: true }),
      }
    );
    expect(profRes.status).toBe(200);
    const bobAfterProfile = (await (
      await bobRecoveryDevice.fetch(`${address}/api/userinfo`)
    ).json()) as UserInfo;
    expect(bobAfterProfile.user.alias).toBe('Donald');
    expect(bobAfterProfile.user.email).toBe('mgmt-bob@example.com');
    expect(bobAfterProfile.user.verification_email).toBeNull();

    // 5. Self-protection: admin cannot ban, demote, or delete themselves.
    expect(
      (
        await adminUi.fetch(
          `${address}/api/admin/users/${adminInfo.user.id}/ban`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ banned: true, reason: 'oops' }),
          }
        )
      ).status
    ).toBe(400);
    expect(
      (
        await adminUi.fetch(
          `${address}/api/admin/users/${adminInfo.user.id}/access-level`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accessLevel: 'user' }),
          }
        )
      ).status
    ).toBe(400);
    expect(
      (
        await adminUi.fetch(`${address}/api/admin/users/${adminInfo.user.id}`, {
          method: 'DELETE',
        })
      ).status
    ).toBe(400);

    // 6. Admin bans Bob -> revokes sessions, blocks login (403), appears in filter=banned.
    const banRes = await adminUi.fetch(
      `${address}/api/admin/users/${bobInfo.user.id}/ban`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ banned: true, reason: 'Spamming rooms' }),
      }
    );
    expect(banRes.status).toBe(200);

    // Existing session is immediately rejected.
    expect((await bobRecoveryDevice.fetch(`${address}/api/userinfo`)).status).toBe(
      401
    );
    // Logging in while banned returns 403 with reason.
    const bannedLogin = await bobRecoveryDevice.fetch(`${address}/api/login`, {
      method: 'POST',
      body: goodLoginForm,
    });
    expect(bannedLogin.status).toBe(403);
    const bannedBody = (await bannedLogin.json()) as { message: string };
    expect(bannedBody.message).toContain('Spamming rooms');

    const bannedList = (await (
      await adminUi.fetch(`${address}/api/admin/users?filter=banned`)
    ).json()) as AdminUsersListResponse;
    expect(bannedList.users.map((u) => u.id)).toContain(bobInfo.user.id);

    // Unbanning restores login access.
    expect(
      (
        await adminUi.fetch(
          `${address}/api/admin/users/${bobInfo.user.id}/ban`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ banned: false }),
          }
        )
      ).status
    ).toBe(200);
    expect(
      (
        await bobRecoveryDevice.fetch(`${address}/api/login`, {
          method: 'POST',
          body: goodLoginForm,
        })
      ).status
    ).toBe(200);

    // 7. Promote & demote another user cleanly.
    expect(
      (
        await adminUi.fetch(
          `${address}/api/admin/users/${bobInfo.user.id}/access-level`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accessLevel: 'admin' }),
          }
        )
      ).status
    ).toBe(200);
    expect(
      (
        await adminUi.fetch(
          `${address}/api/admin/users/${bobInfo.user.id}/access-level`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accessLevel: 'user' }),
          }
        )
      ).status
    ).toBe(200);

    // 8. Delete clean guest succeeds (200); delete user with rooms returns 409 unless force=true.
    expect(
      (
        await adminUi.fetch(`${address}/api/admin/users/${guestInfo.user.id}`, {
          method: 'DELETE',
        })
      ).status
    ).toBe(200);

    expect(
      (
        await adminUi.fetch(`${address}/api/admin/users/${bobInfo.user.id}`, {
          method: 'DELETE',
        })
      ).status
    ).toBe(409);

    expect(
      (
        await adminUi.fetch(
          `${address}/api/admin/users/${bobInfo.user.id}?force=true`,
          { method: 'DELETE' }
        )
      ).status
    ).toBe(200);
    expect(
      (
        await adminUi.fetch(`${address}/api/admin/users/${bobInfo.user.id}`)
      ).status
    ).toBe(404);

    await bobJoinedRoom.leave();
    await server.close();
  });
});
