import { beforeAll, describe, expect, test } from '@jest/globals';
import { MockClient, MockEnvironment } from '../mock/environment.ts';
import { clock, createLobbyServer, lobbyDb } from '../mock/lobby.ts';
import {
  createDefaultAvatar,
  type ParametricAvatarConfig,
} from '../../src/common/avatar.ts';
import type { UserInfo } from '../../src/common/types.ts';
import { LobbyClient } from '../../src/library/index.ts';

async function registerUser(
  client: MockClient,
  address: string,
  username: string,
  alias: string
): Promise<void> {
  const form = new FormData();
  form.set('username', username);
  form.set('password', 'supersecret123');
  form.set('alias', alias);
  const resp = await client.fetch(`${address}/api/register`, {
    method: 'POST',
    body: form,
  });
  expect(resp.status).toBe(200);
}

async function loginUser(
  client: MockClient,
  address: string,
  username: string
): Promise<void> {
  const form = new FormData();
  form.set('username', username);
  form.set('password', 'supersecret123');
  const resp = await client.fetch(`${address}/api/login`, {
    method: 'POST',
    body: form,
  });
  expect(resp.status).toBe(200);
}

async function authorizeGameClient(
  browserClient: MockClient,
  address: string,
  gameClient: LobbyClient,
  redirectUri: string
): Promise<void> {
  const { url, codeVerifier, state } = await gameClient.buildAuthorizeUrl({
    redirectUri,
    scopes: ['profile', 'rooms'],
  });
  const parsed = new URL(url);
  expect(parsed.pathname).toBe('/authorize');
  const params = parsed.searchParams;

  const authResp = await browserClient.fetch(`${address}/api/auth/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      redirect_uri: params.get('redirect_uri'),
      base_url: params.get('base_url'),
      scope: params.get('scope'),
      state: params.get('state'),
      code_challenge: params.get('code_challenge'),
      code_challenge_method: params.get('code_challenge_method'),
    }),
  });
  expect(authResp.status).toBe(200);
  const authBody = (await authResp.json()) as { code: string; state: string };
  expect(authBody.state).toBe(state);

  await gameClient.exchangeAuthCode({
    code: authBody.code,
    redirectUri,
    codeVerifier,
  });
}

describe('profile preferred colour, parametric avatar, and sessions management', () => {
  beforeAll(async () => {
    await lobbyDb.initialized;
  }, 15_000);

  test('updates preferredColor and avatar via PATCH /api/user/profile, validates input, and supports revoking other sessions', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();

    try {
      const clientA = world.createClient({ ip: '10.88.1.1' });
      const clientB = world.createClient({ ip: '10.88.1.2' });
      const clientC = world.createClient({ ip: '10.88.1.3' });

      await registerUser(clientA, address, 'avatar-alice', 'Alice');
      await loginUser(clientB, address, 'avatar-alice');
      await loginUser(clientC, address, 'avatar-alice');

      // Initial userinfo includes currentSessionId and 3 sessions
      let infoResp = await clientA.fetch(`${address}/api/userinfo`);
      expect(infoResp.status).toBe(200);
      let info = (await infoResp.json()) as UserInfo;
      expect(info.currentSessionId).toBeDefined();
      expect(info.sessions).toHaveLength(3);
      expect(info.user.preferred_color).toBeNull();
      expect(info.user.avatar).toBeNull();

      // Reject invalid preferredColor and invalid avatar
      const badColor = await clientA.fetch(`${address}/api/user/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferredColor: 'not-a-color' }),
      });
      expect(badColor.status).toBe(400);

      const badAvatar = await clientA.fetch(`${address}/api/user/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ avatar: { headShape: 'hexagon' } }),
      });
      expect(badAvatar.status).toBe(400);

      // Update preferredColor and customized parametric avatar
      const customAvatar: ParametricAvatarConfig = {
        ...createDefaultAvatar(),
        headShape: 'oval',
        mouth: 'smile',
        eyes: 'dots',
        hair: 'tuft',
        hairColor: '#4A3222',
        hat: 'cap',
        hatColor: '#EF4444',
        shoulders: 'simple',
      };
      const patchResp = await clientA.fetch(`${address}/api/user/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preferredColor: '#22C55E',
          avatar: customAvatar,
        }),
      });
      expect(patchResp.status).toBe(200);
      const patchBody = (await patchResp.json()) as {
        user: { preferred_color: string | null; avatar: ParametricAvatarConfig | null };
      };
      expect(patchBody.user.preferred_color).toBe('#22c55e');
      expect(patchBody.user.avatar?.hat).toBe('cap');
      expect(patchBody.user.avatar?.hairColor).toBe('#4a3222');

      // Persisted in /api/userinfo
      infoResp = await clientA.fetch(`${address}/api/userinfo`);
      info = (await infoResp.json()) as UserInfo;
      expect(info.user.preferred_color).toBe('#22c55e');
      expect(info.user.avatar?.eyes).toBe('dots');

      // Reset avatar to null while keeping preferredColor
      const resetResp = await clientA.fetch(`${address}/api/user/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ avatar: null }),
      });
      expect(resetResp.status).toBe(200);
      infoResp = await clientA.fetch(`${address}/api/userinfo`);
      info = (await infoResp.json()) as UserInfo;
      expect(info.user.preferred_color).toBe('#22c55e');
      expect(info.user.avatar).toBeNull();

      // Revoke all other sessions from clientA
      const revokeResp = await clientA.fetch(
        `${address}/api/sessions/revoke-others`,
        { method: 'POST' }
      );
      expect(revokeResp.status).toBe(200);
      const revokeBody = (await revokeResp.json()) as {
        result: string;
        revokedCount: number;
      };
      expect(revokeBody).toEqual({ result: 'ok', revokedCount: 2 });

      // clientA still works with 1 session; clientB and clientC are logged out
      infoResp = await clientA.fetch(`${address}/api/userinfo`);
      expect(infoResp.status).toBe(200);
      info = (await infoResp.json()) as UserInfo;
      expect(info.sessions).toHaveLength(1);
      expect(info.sessions[0].id).toBe(info.currentSessionId);

      expect((await clientB.fetch(`${address}/api/userinfo`)).status).toBe(401);
      expect((await clientC.fetch(`${address}/api/userinfo`)).status).toBe(401);
    } finally {
      await server.close();
    }
  });

  test('propagates preferredColor and avatar through OAuth token exchange, signaling peers, and room members', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();

    try {
      const gameUrl = 'https://puttputt.example.com';
      const redirectUri = `${gameUrl}/callback`;

      const aliceBrowser = world.createClient({ ip: '10.88.2.1' });
      const bobBrowser = world.createClient({ ip: '10.88.2.2' });
      await registerUser(aliceBrowser, address, 'putt-alice', 'Alice');
      await registerUser(bobBrowser, address, 'putt-bob', 'Bob');

      const aliceAvatar: ParametricAvatarConfig = {
        ...createDefaultAvatar(),
        headShape: 'capsule',
        eyes: 'happy',
        glasses: 'round',
        hat: 'beanie',
      };
      const updateAlice = await aliceBrowser.fetch(`${address}/api/user/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preferredColor: '#f97316',
          avatar: aliceAvatar,
        }),
      });
      expect(updateAlice.status).toBe(200);

      const updateBob = await bobBrowser.fetch(`${address}/api/user/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferredColor: '#8b5cf6' }),
      });
      expect(updateBob.status).toBe(200);

      const aliceGame = new LobbyClient({
        serverUrl: address,
        baseUrl: gameUrl,
        fetch: aliceBrowser.fetch.bind(aliceBrowser),
        WebSocket: aliceBrowser.WebSocket,
        RTCPeerConnection: aliceBrowser.RTCPeerConnection,
        clock: clock.api(),
      });
      const bobGame = new LobbyClient({
        serverUrl: address,
        baseUrl: gameUrl,
        fetch: bobBrowser.fetch.bind(bobBrowser),
        WebSocket: bobBrowser.WebSocket,
        RTCPeerConnection: bobBrowser.RTCPeerConnection,
        clock: clock.api(),
      });

      await authorizeGameClient(aliceBrowser, address, aliceGame, redirectUri);
      await authorizeGameClient(bobBrowser, address, bobGame, redirectUri);

      // OAuth token exchange includes preferred_color and avatar
      expect(aliceGame.session?.user.preferred_color).toBe('#f97316');
      expect(aliceGame.session?.user.avatar?.hat).toBe('beanie');
      expect(bobGame.session?.user.preferred_color).toBe('#8b5cf6');
      expect(bobGame.session?.user.avatar).toBeNull();

      // Delegated game tokens cannot mutate first-party profile or revoke other sessions
      const delegatedPatch = await aliceBrowser.fetch(
        `${address}/api/user/profile`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${aliceGame.session!.token}`,
          },
          body: JSON.stringify({ preferredColor: '#000000' }),
        }
      );
      expect(delegatedPatch.status).toBe(403);

      const delegatedRevoke = await aliceBrowser.fetch(
        `${address}/api/sessions/revoke-others`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${aliceGame.session!.token}`,
          },
        }
      );
      expect(delegatedRevoke.status).toBe(403);

      // Room join & peer directory propagate preferredColor and avatar to peers/members
      const created = await aliceGame.createRoom({
        name: 'Golf Match',
        visibility: 'public',
      });
      const aliceRoom = await aliceGame.joinRoom({ roomId: created.id });
      const bobRoom = await bobGame.joinRoom({ roomId: created.id });
      await clock.advanceUntilIdle();

      try {
        const aliceFromBob = bobRoom.getMember(aliceGame.session!.user.id);
        expect(aliceFromBob?.preferredColor).toBe('#f97316');
        expect(aliceFromBob?.avatar?.hat).toBe('beanie');
        expect(aliceFromBob?.avatar?.glasses).toBe('round');

        const bobFromAlice = aliceRoom.getMember(bobGame.session!.user.id);
        expect(bobFromAlice?.preferredColor).toBe('#8b5cf6');
        expect(bobFromAlice?.avatar).toBeNull();

        const peerAlice = bobRoom
          .getPeers()
          .find((p) => p.userId === aliceGame.session!.user.id);
        expect(peerAlice?.preferredColor).toBe('#f97316');
        expect(peerAlice?.avatar?.eyes).toBe('happy');
      } finally {
        await aliceRoom.leave();
        await bobRoom.leave();
      }
    } finally {
      await server.close();
    }
  });

  test('client.refreshProfile() broadcasts validated avatar and preferredColor changes over P2P to all room peers (including broadcasterOnlyWs)', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();

    try {
      const aliceBrowser = world.createClient({ ip: '10.88.3.1' });
      const bobBrowser = world.createClient({ ip: '10.88.3.2' });
      const cathyBrowser = world.createClient({ ip: '10.88.3.3' });

      await registerUser(aliceBrowser, address, 'live-av-alice', 'Alice');
      await registerUser(bobBrowser, address, 'live-av-bob', 'Bob');
      await registerUser(cathyBrowser, address, 'live-av-cathy', 'Cathy');

      const redirectUri = 'https://voice.example.test/callback';
      const makeGameClient = (browser: MockClient) =>
        new LobbyClient({
          serverUrl: address,
          baseUrl: 'https://voice.example.test',
          clock: clock.api(),
          fetch: browser.fetch.bind(browser),
          WebSocket: browser.WebSocket,
          RTCPeerConnection: browser.RTCPeerConnection,
          persistSession: false,
          broadcasterOnlyWs: true,
        });

      const aliceGame = makeGameClient(aliceBrowser);
      const bobGame = makeGameClient(bobBrowser);
      const cathyGame = makeGameClient(cathyBrowser);

      await authorizeGameClient(aliceBrowser, address, aliceGame, redirectUri);
      await authorizeGameClient(bobBrowser, address, bobGame, redirectUri);
      await authorizeGameClient(cathyBrowser, address, cathyGame, redirectUri);

      const created = await aliceGame.createRoom({
        name: 'Voice Hangout',
        visibility: 'public',
      });

      const aliceRoom = await aliceGame.joinRoom({ roomId: created.id });
      const bobRoom = await bobGame.joinRoom({ roomId: created.id });
      const cathyRoom = await cathyGame.joinRoom({ roomId: created.id });
      await Promise.all([
        aliceRoom.mesh.waitForPeers([bobRoom.clientId, cathyRoom.clientId]),
        bobRoom.mesh.waitForPeers([aliceRoom.clientId, cathyRoom.clientId]),
        cathyRoom.mesh.waitForPeers([aliceRoom.clientId, bobRoom.clientId]),
      ]);
      await clock.advanceUntilIdle();

      expect(aliceRoom.isBroadcaster).toBe(true);
      expect(bobRoom.isBroadcaster).toBe(false);
      expect(cathyRoom.isBroadcaster).toBe(false);

      let aliceMemberUpdates = 0;
      let bobMemberUpdates = 0;
      let cathyMemberUpdates = 0;
      aliceRoom.onMembersChange(() => aliceMemberUpdates++);
      bobRoom.onMembersChange(() => bobMemberUpdates++);
      cathyRoom.onMembersChange(() => cathyMemberUpdates++);

      const updatedBobAvatar: ParametricAvatarConfig = {
        ...createDefaultAvatar(),
        hair: 'curly',
        hairColor: '#1e293b',
        glasses: 'square',
        hat: 'crown',
      };

      // Bob edits his avatar on Lobby in another tab while in the room
      const patchResp = await bobBrowser.fetch(`${address}/api/user/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preferredColor: '#14b8a6',
          avatar: updatedBobAvatar,
        }),
      });
      expect(patchResp.status).toBe(200);

      // Returning to the Voice tab calls bobGame.refreshProfile(), which updates
      // Bob's local session/room and broadcasts his new appearance over P2P
      const refreshedBob = await bobGame.refreshProfile();
      expect(refreshedBob?.preferred_color).toBe('#14b8a6');
      expect(refreshedBob?.avatar?.hat).toBe('crown');
      await clock.advanceBy(200);
      await clock.advanceUntilIdle();

      const bobUserId = bobGame.session!.user.id;
      const aliceUserId = aliceGame.session!.user.id;

      // Bob's local room member & session reflect the update immediately
      expect(bobMemberUpdates).toBeGreaterThan(0);
      expect(bobRoom.getMember(bobUserId)?.preferredColor).toBe('#14b8a6');
      expect(bobRoom.getMember(bobUserId)?.avatar?.hat).toBe('crown');

      // Alice (broadcaster) and Cathy (detached broadcasterOnlyWs peer) both received it over P2P
      expect(aliceMemberUpdates).toBeGreaterThan(0);
      expect(aliceRoom.getMember(bobUserId)?.preferredColor).toBe('#14b8a6');
      expect(aliceRoom.getMember(bobUserId)?.avatar?.hat).toBe('crown');
      expect(
        aliceRoom.getPeers().find((p) => p.userId === bobUserId)?.avatar?.glasses
      ).toBe('square');

      expect(cathyMemberUpdates).toBeGreaterThan(0);
      expect(cathyRoom.getMember(bobUserId)?.preferredColor).toBe('#14b8a6');
      expect(cathyRoom.getMember(bobUserId)?.avatar?.hat).toBe('crown');
      expect(
        cathyRoom.getPeers().find((p) => p.userId === bobUserId)?.avatar?.hair
      ).toBe('curly');

      // A malicious peer cannot spoof another user's avatar or send invalid avatar data over P2P
      bobRoom.mesh.broadcast('eventual', {
        __lobbyPeerProfile: 'updated',
        userId: aliceUserId,
        preferredColor: 'not-a-hex-color',
        avatar: { headShape: 'triangle' },
      });
      await clock.advanceBy(100);
      await clock.advanceUntilIdle();
      expect(cathyRoom.getMember(aliceUserId)?.preferredColor).toBeNull();
      expect(cathyRoom.getMember(bobUserId)?.preferredColor).toBe('#14b8a6');
      expect(cathyRoom.getMember(bobUserId)?.avatar?.hat).toBe('crown');

      await aliceRoom.leave();
      await bobRoom.leave();
      await cathyRoom.leave();

      // Outside a room, refreshProfile() still refreshes local session cleanly
      const nextAliceAvatar: ParametricAvatarConfig = {
        ...createDefaultAvatar(),
        hat: 'halo',
      };
      const alicePatch = await aliceBrowser.fetch(
        `${address}/api/user/profile`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            preferredColor: '#eab308',
            avatar: nextAliceAvatar,
          }),
        }
      );
      expect(alicePatch.status).toBe(200);

      const refreshed = await aliceGame.refreshProfile();
      expect(refreshed?.preferred_color).toBe('#eab308');
      expect(refreshed?.avatar?.hat).toBe('halo');
      expect(aliceGame.session?.user.avatar?.hat).toBe('halo');
    } finally {
      await server.close();
    }
  });
});
