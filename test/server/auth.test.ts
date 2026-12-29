import { beforeAll, describe, expect, test } from '@jest/globals';

import { MockEnvironment, MockClient } from '../mock/environment.ts';
import { MockTransport } from '../mock/transport.ts';
import { clock, lobbyDb, createLobbyServer } from '../mock/lobby.ts';
import {
  bytesToBase64Url,
  generateSigningKeyPair,
} from '../../src/common/crypto.ts';
import { Server } from '../../src/server/server.ts';
import type { PGInterface } from '../../src/server/types.ts';
import type {
  AuthTokenResponse,
  RoomSummary,
  UserInfo,
} from '../../src/common/types.ts';

async function computePkceChallenge(verifier: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(verifier)
  );
  return bytesToBase64Url(new Uint8Array(digest));
}

async function registerUser(
  client: MockClient,
  address: string,
  options: {
    username?: string | null;
    password?: string | null;
    alias?: string;
  } = {}
) {
  const formData = new FormData();
  if (options.username !== null) {
    formData.set('username', options.username ?? 'authuser');
  }
  if (options.password !== null) {
    formData.set('password', options.password ?? 'supersecret');
  }
  formData.set('alias', options.alias ?? 'Alice');
  const response = await client.fetch(`${address}/api/register`, {
    method: 'POST',
    body: formData,
  });
  expect(response.status).toBe(200);
  return { response };
}

describe('delegated authorization (auth codes & scoped sessions)', () => {
  beforeAll(async () => {
    await lobbyDb.initialized;
  }, 15_000);

  test('Issues and exchanges auth codes with PKCE S256 and prevents replay or mismatch', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();

    const lobbyUiClient = world.createClient();
    const gameClient = world.createClient();
    await registerUser(lobbyUiClient, address, {
      username: 'oauth-pkce-user',
    });

    const verifier = 'a-very-long-deterministic-pkce-code-verifier-1234567890';
    const challenge = await computePkceChallenge(verifier);
    const redirectUri = 'https://game-a.example/wormy/?room=XYZ';

    // User approves authorization in Lobby UI (first-party cookie session).
    let response = await lobbyUiClient.fetch(`${address}/api/auth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uri: redirectUri,
        scope: 'profile rooms',
        state: 'xyz-state',
        code_challenge: challenge,
        code_challenge_method: 'S256',
      }),
    });
    expect(response.status).toBe(200);
    const authData = (await response.json()) as {
      code: string;
      redirectUri: string;
      baseUrl: string;
      scopes: string[];
      state: string;
    };
    expect(authData.code).toBeTruthy();
    expect(authData.baseUrl).toBe('https://game-a.example/wormy');
    expect(authData.scopes).toEqual(['profile', 'rooms']);
    expect(authData.state).toBe('xyz-state');

    // Mismatched redirect_uri is rejected.
    response = await gameClient.fetch(`${address}/api/auth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: authData.code,
        redirect_uri: 'https://evil.example/callback',
        code_verifier: verifier,
      }),
    });
    expect(response.status).toBe(400);

    // Wrong PKCE verifier is rejected.
    response = await gameClient.fetch(`${address}/api/auth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: authData.code,
        redirect_uri: redirectUri,
        code_verifier: 'wrong-verifier',
      }),
    });
    expect(response.status).toBe(400);

    // Valid exchange registers the client-generated public key and returns a scoped Bearer token (never a private key).
    const clientKey = await generateSigningKeyPair();
    response = await gameClient.fetch(`${address}/api/auth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: authData.code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        algorithm: clientKey.algorithm,
        public_key_jwk: clientKey.publicKeyJwk,
      }),
    });
    expect(response.status).toBe(200);
    const tokenData = (await response.json()) as AuthTokenResponse;
    expect(tokenData.token).toBeTruthy();
    expect(tokenData.tokenType).toBe('Bearer');
    expect(tokenData.baseUrl).toBe('https://game-a.example/wormy');
    expect(tokenData.scopes).toEqual(['profile', 'rooms']);
    expect(tokenData.user.username).toBe('oauth-pkce-user');
    expect(tokenData.key?.kid).toBeTruthy();
    expect(tokenData.key?.publicKeyJwk).toEqual(clientKey.publicKeyJwk);
    expect(tokenData.key?.baseUrl).toBe('https://game-a.example/wormy');
    expect(
      (tokenData.key as unknown as Record<string, unknown>)?.privateKeyJwk
    ).toBeUndefined();
    expect(typeof tokenData.serverTime).toBe('number');
    expect(tokenData.serverTime).toBeGreaterThan(0);

    // Replaying the already-used auth code is rejected.
    response = await gameClient.fetch(`${address}/api/auth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: authData.code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
    });
    expect(response.status).toBe(400);

    await server.close();
  });

  test('Expires authorization codes after configured authCodeMinutes', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      limits: { authCodeMinutes: 3 },
    });
    const address = await server.listen();

    const lobbyUiClient = world.createClient();
    const gameClient = world.createClient();
    await registerUser(lobbyUiClient, address, {
      username: 'oauth-expiry-user',
    });

    const redirectUri = 'https://game-exp.example/cb';
    let response = await lobbyUiClient.fetch(`${address}/api/auth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uri: redirectUri,
        scope: 'profile',
      }),
    });
    expect(response.status).toBe(200);
    const { code } = (await response.json()) as { code: string };

    // Advance virtual clock past 3 minutes.
    await clock.advanceBy(3 * 60 * 1000 + 1000);

    response = await gameClient.fetch(`${address}/api/auth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code,
        redirect_uri: redirectUri,
      }),
    });
    expect(response.status).toBe(400);

    await server.close();
  });

  test('Enforces scope and base_url room isolation across games and blocks first-party routes', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();

    const lobbyUiClient = world.createClient();
    const gameAClient = world.createClient();
    const gameBClient = world.createClient();
    const profileOnlyClient = world.createClient();

    await registerUser(lobbyUiClient, address, {
      username: 'oauth-scope-user',
    });
    const userInfoResp = await lobbyUiClient.fetch(`${address}/api/userinfo`);
    const userInfo = (await userInfoResp.json()) as UserInfo;
    const userId = userInfo.user.id;

    // Seed public rooms belonging to two different paths on the same domain.
    await lobbyDb.query(
      `INSERT INTO rooms (creator_user_id, url, base_url, name, visibility)
       VALUES ($1, 'https://games.example/wormy', 'https://games.example/wormy', 'Wormy Match', 'public'),
              ($1, 'https://games.example/foo', 'https://games.example/foo', 'Foo Match', 'public');`,
      [userId]
    );

    const issueBearerToken = async (
      gameClient: MockClient,
      redirectUri: string,
      scope: string
    ) => {
      const authResp = await lobbyUiClient.fetch(
        `${address}/api/auth/authorize`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ redirect_uri: redirectUri, scope }),
        }
      );
      expect(authResp.status).toBe(200);
      const { code } = (await authResp.json()) as { code: string };
      const clientKey = await generateSigningKeyPair();
      const tokenResp = await gameClient.fetch(`${address}/api/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          redirect_uri: redirectUri,
          algorithm: clientKey.algorithm,
          public_key_jwk: clientKey.publicKeyJwk,
        }),
      });
      expect(tokenResp.status).toBe(200);
      return (await tokenResp.json()) as AuthTokenResponse;
    };

    const tokenA = await issueBearerToken(
      gameAClient,
      'https://games.example/wormy/?room=ABC',
      'profile rooms'
    );
    const tokenB = await issueBearerToken(
      gameBClient,
      'https://games.example/foo/',
      'rooms:read'
    );
    const tokenProfileOnly = await issueBearerToken(
      profileOnlyClient,
      'https://games.example/profile-only',
      'profile'
    );

    // Wormy token sees ONLY /wormy rooms (not /foo on the same host).
    let resp = await gameAClient.fetch(`${address}/api/rooms`, {
      headers: { Authorization: `Bearer ${tokenA.token}` },
    });
    expect(resp.status).toBe(200);
    const roomsA = ((await resp.json()) as { rooms: RoomSummary[] }).rooms;
    expect(roomsA.map((r) => r.name)).toEqual(['Wormy Match']);

    // Foo token sees ONLY /foo rooms (and lacks `profile` scope).
    resp = await gameBClient.fetch(`${address}/api/rooms`, {
      headers: { Authorization: `Bearer ${tokenB.token}` },
    });
    expect(resp.status).toBe(200);
    const roomsB = ((await resp.json()) as { rooms: RoomSummary[] }).rooms;
    expect(roomsB.map((r) => r.name)).toEqual(['Foo Match']);

    resp = await gameBClient.fetch(`${address}/api/userinfo`, {
      headers: { Authorization: `Bearer ${tokenB.token}` },
    });
    expect(resp.status).toBe(403);

    // Profile-only token can read userinfo (with empty sessions array) but cannot list rooms.
    resp = await profileOnlyClient.fetch(`${address}/api/userinfo`, {
      headers: { Authorization: `Bearer ${tokenProfileOnly.token}` },
    });
    expect(resp.status).toBe(200);
    const scopedUserInfo = (await resp.json()) as UserInfo;
    expect(scopedUserInfo.user.username).toBe('oauth-scope-user');
    expect(scopedUserInfo.sessions).toEqual([]);
    expect(scopedUserInfo.baseUrl).toBe('https://games.example/profile-only');
    expect(scopedUserInfo.scopes).toEqual(['profile']);

    resp = await profileOnlyClient.fetch(`${address}/api/rooms`, {
      headers: { Authorization: `Bearer ${tokenProfileOnly.token}` },
    });
    expect(resp.status).toBe(403);

    // Wormy token's /api/users/:id/keys ONLY sees keys scoped to /wormy (never /foo).
    resp = await gameAClient.fetch(`${address}/api/users/${userId}/keys`, {
      headers: { Authorization: `Bearer ${tokenA.token}` },
    });
    expect(resp.status).toBe(200);
    const keysSeenByA = (
      (await resp.json()) as { keys: { kid: string; base_url: string }[] }
    ).keys;
    expect(keysSeenByA.map((k) => k.kid)).toEqual([tokenA.key!.kid]);
    expect(keysSeenByA[0].base_url).toBe('https://games.example/wormy');

    // Foo token's /api/users/:id/keys ONLY sees keys scoped to /foo.
    resp = await gameBClient.fetch(`${address}/api/users/${userId}/keys`, {
      headers: { Authorization: `Bearer ${tokenB.token}` },
    });
    expect(resp.status).toBe(200);
    const keysSeenByB = (
      (await resp.json()) as { keys: { kid: string; base_url: string }[] }
    ).keys;
    expect(keysSeenByB.map((k) => k.kid)).toEqual([tokenB.key!.kid]);
    expect(keysSeenByB[0].base_url).toBe('https://games.example/foo');

    // Delegated Bearer tokens are forbidden from first-party account endpoints.
    resp = await gameAClient.fetch(`${address}/api/auth/authorize`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        redirect_uri: 'https://game-a.example/cb',
        scope: 'profile',
      }),
    });
    expect(resp.status).toBe(403);

    resp = await gameAClient.fetch(`${address}/api/keys/revoke`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA.token}` },
    });
    expect(resp.status).toBe(403);

    await server.close();
  });

  test('Revoking a delegated session from Lobby UI immediately invalidates the game Bearer token', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();

    const lobbyUiClient = world.createClient();
    const gameClient = world.createClient();
    await registerUser(lobbyUiClient, address, {
      username: 'oauth-revoke-user',
    });

    const redirectUri = 'https://game-revoke.example/cb';
    const authResp = await lobbyUiClient.fetch(
      `${address}/api/auth/authorize`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          redirect_uri: redirectUri,
          scope: 'profile rooms',
        }),
      }
    );
    const { code } = (await authResp.json()) as { code: string };
    const tokenResp = await gameClient.fetch(`${address}/api/auth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, redirect_uri: redirectUri }),
    });
    const { token } = (await tokenResp.json()) as AuthTokenResponse;

    // Game token works before revocation.
    let resp = await gameClient.fetch(`${address}/api/auth/session`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(resp.status).toBe(200);
    const gameSessionMeta = (await resp.json()) as {
      sessionId: number;
      firstParty: boolean;
      baseUrl: string;
    };
    expect(gameSessionMeta.firstParty).toBe(false);
    expect(gameSessionMeta.baseUrl).toBe('https://game-revoke.example/cb');

    // Lobby UI lists both first-party and delegated sessions.
    resp = await lobbyUiClient.fetch(`${address}/api/userinfo`);
    const uiInfo = (await resp.json()) as UserInfo;
    const lobbySession = uiInfo.sessions.find((s) => !s.url);
    const delegatedSession = uiInfo.sessions.find(
      (s) => s.url === 'https://game-revoke.example/cb'
    );
    expect(lobbySession).toBeDefined();
    expect(delegatedSession).toBeDefined();
    expect(delegatedSession!.id).toBe(gameSessionMeta.sessionId);

    // Delegated token cannot revoke the Lobby UI's first-party session.
    resp = await gameClient.fetch(`${address}/api/logout`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ sessionid: String(lobbySession!.id) }),
    });
    expect(resp.status).toBe(403);

    // Lobby UI revokes the delegated game session.
    const revokeForm = new FormData();
    revokeForm.set('sessionid', String(delegatedSession!.id));
    resp = await lobbyUiClient.fetch(`${address}/api/logout`, {
      method: 'POST',
      body: revokeForm,
    });
    expect(resp.status).toBe(200);

    // Game Bearer token is immediately rejected with 401.
    resp = await gameClient.fetch(`${address}/api/userinfo`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(resp.status).toBe(401);

    // Lobby UI session remains valid.
    resp = await lobbyUiClient.fetch(`${address}/api/userinfo`);
    expect(resp.status).toBe(200);

    await server.close();
  });

  test('Supports guest registration and authorization flow', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();

    const guestUiClient = world.createClient();
    const gameClient = world.createClient();
    await registerUser(guestUiClient, address, {
      username: null,
      password: null,
      alias: 'Cathy',
    });

    const redirectUri = 'https://guest-game.example/play/callback';
    const authResp = await guestUiClient.fetch(
      `${address}/api/auth/authorize`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          redirect_uri: redirectUri,
          base_url: 'https://guest-game.example/play',
          scope: 'profile rooms',
        }),
      }
    );
    expect(authResp.status).toBe(200);
    const { code } = (await authResp.json()) as { code: string };

    const guestKey = await generateSigningKeyPair();
    const tokenResp = await gameClient.fetch(`${address}/api/auth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code,
        redirect_uri: redirectUri,
        algorithm: guestKey.algorithm,
        public_key_jwk: guestKey.publicKeyJwk,
      }),
    });
    expect(tokenResp.status).toBe(200);
    const tokenData = (await tokenResp.json()) as AuthTokenResponse;
    expect(tokenData.baseUrl).toBe('https://guest-game.example/play');
    expect(tokenData.user.alias).toBe('Cathy');
    expect(tokenData.user.username).toMatch(/^user-\d+$/);
    expect(tokenData.key?.publicKeyJwk).toEqual(guestKey.publicKeyJwk);
    expect(
      (tokenData.key as unknown as Record<string, unknown>)?.privateKeyJwk
    ).toBeUndefined();

    await server.close();
  });

  test('Preserves defaultConfig when env overrides are undefined and works with node-postgres rowCount results', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);

    // Wrap lobbyDb to mimic real node-postgres (`pg`): returns `rowCount` and omits `affectedRows`.
    const pgShapedDb: PGInterface = {
      async query<T = Record<string, unknown>>(
        sql: string,
        params?: unknown[]
      ) {
        const res = await lobbyDb.query<T>(sql, params);
        return {
          rows: res.rows,
          rowCount: res.affectedRows ?? res.rows.length,
        };
      },
    };

    const serverHost = world.createClient({ address: 'pg-compat.example.com' });
    const server = new Server({
      hostname: 'pg-compat.example.com',
      port: 8000,
      emailFrom: 'no-reply@pg-compat.example.com',
      db: pgShapedDb,
      clock: world.clock.api(),
      transport: new MockTransport(),
      createServer: serverHost.createServer,
      WebSocketServer: serverHost.WebSocketServer,
      bcryptSaltRounds: 4,
      // Explicitly pass `undefined` values just like src/server/index.ts does when .env vars are unset.
      defaultBaseUrlApproval: undefined,
      limits: {
        authCodeMinutes: undefined,
        verificationCodeMinutes: undefined,
        maxCreatedUsersPerIPPerHour: undefined,
      },
      cleanupDelays: {
        inactiveRoomDays: undefined,
      },
    });
    const address = await server.listen();

    const uiClient = world.createClient();
    const gameClient = world.createClient();

    // Unauthenticated / invalid cookie returns 401 cleanly (must NOT crash on missing affectedRows).
    const unauthResp = await uiClient.fetch(`${address}/api/userinfo`, {
      headers: { Cookie: 'sessionid=does-not-exist' },
    });
    expect(unauthResp.status).toBe(401);

    // Register, authorize, and exchange token with node-postgres rowCount & merged default limits.
    await registerUser(uiClient, address, {
      username: 'pg-compat-alice',
      alias: 'Alice',
    });

    const redirectUri = 'https://external-chat.example/index.html';
    const authResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uri: redirectUri,
        scope: 'profile rooms',
      }),
    });
    expect(authResp.status).toBe(200);
    const { code } = (await authResp.json()) as { code: string };

    // Cross-origin non-credentialed token exchange & Bearer API calls work with CORS when allowedOrigins is unset.
    const tokenResp = await gameClient.fetch(`${address}/api/auth/token`, {
      method: 'POST',
      headers: {
        Origin: 'https://external-chat.example',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ code, redirect_uri: redirectUri }),
    });
    expect(tokenResp.status).toBe(200);
    expect(tokenResp.headers.get('access-control-allow-origin')).toBe('*');
    expect(
      tokenResp.headers.get('access-control-allow-credentials')
    ).toBeNull();
    const tokenData = (await tokenResp.json()) as AuthTokenResponse;

    const roomsResp = await gameClient.fetch(`${address}/api/rooms`, {
      headers: {
        Origin: 'https://external-chat.example',
        Authorization: `Bearer ${tokenData.token}`,
      },
    });
    expect(roomsResp.status).toBe(200);
    expect(roomsResp.headers.get('access-control-allow-origin')).toBe('*');

    await server.close();
  });
});
