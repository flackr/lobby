import { beforeAll, describe, expect, test } from '@jest/globals';

import { MockEnvironment, MockClient } from '../mock/environment.ts';
import { clock, lobbyDb, createLobbyServer } from '../mock/lobby.ts';
import { generateUserKeyPair } from '../../src/common/crypto.ts';
import type {
  AuthTokenResponse,
  FriendEntry,
  RoomJoinResult,
  RoomSummary,
  UserInfo,
} from '../../src/common/types.ts';

async function registerAndGetUser(
  client: MockClient,
  address: string,
  username: string,
  alias: string
): Promise<UserInfo> {
  const keys = await generateUserKeyPair();
  const formData = new FormData();
  formData.set('username', username);
  formData.set('password', 'supersecret');
  formData.set('alias', alias);
  formData.set('algorithm', keys.algorithm);
  formData.set('publicKeyJwk', JSON.stringify(keys.publicKeyJwk));
  formData.set('privateKeyJwk', JSON.stringify(keys.privateKeyJwk));
  const regResp = await client.fetch(`${address}/api/register`, {
    method: 'POST',
    body: formData,
  });
  expect(regResp.status).toBe(200);
  const infoResp = await client.fetch(`${address}/api/userinfo`);
  expect(infoResp.status).toBe(200);
  return (await infoResp.json()) as UserInfo;
}

async function authorizeGame(
  uiClient: MockClient,
  gameClient: MockClient,
  address: string,
  baseUrl: string,
  scope = 'profile rooms'
): Promise<AuthTokenResponse> {
  const redirectUri = `${baseUrl}/callback`;
  const authResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      redirect_uri: redirectUri,
      base_url: baseUrl,
      scope,
    }),
  });
  expect(authResp.status).toBe(200);
  const { code } = (await authResp.json()) as { code: string };
  const tokenResp = await gameClient.fetch(`${address}/api/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, redirect_uri: redirectUri }),
  });
  expect(tokenResp.status).toBe(200);
  return (await tokenResp.json()) as AuthTokenResponse;
}

describe('friends, base_url approval policies & room management', () => {
  beforeAll(async () => {
    await lobbyDb.initialized;
  }, 15_000);

  test('Enforces defaultBaseUrlApproval and per-base_url approval policies', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'denied',
    });
    const address = await server.listen();

    const uiClient = world.createClient();
    const unlistedGame = world.createClient();
    const p2pGame = world.createClient();
    const persistedGame = world.createClient();

    await registerAndGetUser(uiClient, address, 'policy-alice', 'Alice');

    const unlistedBase = 'https://unlisted-policy.example';
    const p2pBase = 'https://p2p-policy.example';
    const persistedBase = 'https://persisted-policy.example';

    await server.rooms.setBaseUrlPolicy(p2pBase, 'p2p_only');
    await server.rooms.setBaseUrlPolicy(persistedBase, 'persisted');

    const unlistedToken = await authorizeGame(
      uiClient,
      unlistedGame,
      address,
      unlistedBase
    );
    const p2pToken = await authorizeGame(uiClient, p2pGame, address, p2pBase);
    const persistedToken = await authorizeGame(
      uiClient,
      persistedGame,
      address,
      persistedBase
    );

    // Unlisted base_url falls back to defaultBaseUrlApproval ('denied') -> 403.
    let resp = await unlistedGame.fetch(`${address}/api/rooms`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${unlistedToken.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Blocked Room' }),
    });
    expect(resp.status).toBe(403);

    // p2p_only base_url can create p2p_only rooms (default when omitted)...
    resp = await p2pGame.fetch(`${address}/api/rooms`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${p2pToken.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'P2P Match' }),
    });
    expect(resp.status).toBe(200);
    const p2pBody = (await resp.json()) as { room: RoomSummary };
    expect(p2pBody.room.persistence_mode).toBe('p2p_only');

    // ...but p2p_only base_url is rejected when requesting persisted mode.
    resp = await p2pGame.fetch(`${address}/api/rooms`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${p2pToken.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Forbidden Persisted Match',
        persistence_mode: 'persisted',
      }),
    });
    expect(resp.status).toBe(403);

    // persisted base_url can create both p2p_only and persisted rooms.
    resp = await persistedGame.fetch(`${address}/api/rooms`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${persistedToken.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Async Persisted Match',
        persistence_mode: 'persisted',
      }),
    });
    expect(resp.status).toBe(200);
    expect(((await resp.json()) as { room: RoomSummary }).room.persistence_mode).toBe(
      'persisted'
    );

    resp = await persistedGame.fetch(`${address}/api/rooms`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${persistedToken.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Ephemeral Match on Persisted App',
        persistence_mode: 'p2p_only',
      }),
    });
    expect(resp.status).toBe(200);
    expect(((await resp.json()) as { room: RoomSummary }).room.persistence_mode).toBe(
      'p2p_only'
    );

    // Explicitly setting a base_url policy to 'denied' blocks further creation.
    await server.rooms.setBaseUrlPolicy(persistedBase, 'denied');
    resp = await persistedGame.fetch(`${address}/api/rooms`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${persistedToken.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Now Denied' }),
    });
    expect(resp.status).toBe(403);

    await server.close();
  });

  test('Enforces unidirectional friends visibility, friends API scopes, and room codes', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
    });
    const address = await server.listen();

    const aliceUi = world.createClient();
    const bobUi = world.createClient();
    const cathyUi = world.createClient();

    const aliceInfo = await registerAndGetUser(
      aliceUi,
      address,
      'friends-alice',
      'Alice'
    );
    const bobInfo = await registerAndGetUser(
      bobUi,
      address,
      'friends-bob',
      'Bob'
    );
    await registerAndGetUser(cathyUi, address, 'friends-cathy', 'Cathy');

    const gameBase = 'https://friends-game.example';
    const aliceGame = world.createClient();
    const bobGame = world.createClient();
    const cathyGame = world.createClient();

    const aliceToken = await authorizeGame(
      aliceUi,
      aliceGame,
      address,
      gameBase,
      'profile rooms friends:read'
    );
    const bobToken = await authorizeGame(
      bobUi,
      bobGame,
      address,
      gameBase,
      'profile rooms'
    );
    const cathyToken = await authorizeGame(
      cathyUi,
      cathyGame,
      address,
      gameBase,
      'profile rooms'
    );

    // Alice adds Bob as a friend (unidirectional: Alice -> Bob).
    let resp = await aliceUi.fetch(`${address}/api/friends`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'friends-bob' }),
    });
    expect(resp.status).toBe(200);

    // Delegated token with friends:read can GET /api/friends, but cannot POST/DELETE.
    resp = await aliceGame.fetch(`${address}/api/friends`, {
      headers: { Authorization: `Bearer ${aliceToken.token}` },
    });
    expect(resp.status).toBe(200);
    const aliceFriends = ((await resp.json()) as { friends: FriendEntry[] })
      .friends;
    expect(aliceFriends.map((f) => f.user_id)).toEqual([bobInfo.user.id]);

    resp = await aliceGame.fetch(`${address}/api/friends`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${aliceToken.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ username: 'friends-cathy' }),
    });
    expect(resp.status).toBe(403);

    // Bob's token lacks friends:read -> 403 on GET /api/friends.
    resp = await bobGame.fetch(`${address}/api/friends`, {
      headers: { Authorization: `Bearer ${bobToken.token}` },
    });
    expect(resp.status).toBe(403);

    // Alice creates a friends-only room and a private room.
    resp = await aliceGame.fetch(`${address}/api/rooms`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${aliceToken.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Alice Friends Room',
        visibility: 'friends',
      }),
    });
    expect(resp.status).toBe(200);
    const aliceFriendsRoom = ((await resp.json()) as { room: RoomSummary }).room;
    expect(aliceFriendsRoom.code).toBeTruthy();

    resp = await aliceGame.fetch(`${address}/api/rooms`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${aliceToken.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Alice Private Room',
        visibility: 'private',
      }),
    });
    expect(resp.status).toBe(200);
    const alicePrivateRoom = ((await resp.json()) as { room: RoomSummary }).room;

    // Bob also creates a friends-only room (Bob has NOT added Alice!).
    resp = await bobGame.fetch(`${address}/api/rooms`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bobToken.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Bob Friends Room',
        visibility: 'friends',
      }),
    });
    expect(resp.status).toBe(200);
    const bobFriendsRoom = ((await resp.json()) as { room: RoomSummary }).room;

    // Bob sees Alice's friends-only room (and his own), NOT Alice's private room.
    resp = await bobGame.fetch(`${address}/api/rooms`, {
      headers: { Authorization: `Bearer ${bobToken.token}` },
    });
    const bobVisible = ((await resp.json()) as { rooms: RoomSummary[] }).rooms;
    expect(bobVisible.map((r) => r.name)).toContain('Alice Friends Room');
    expect(bobVisible.map((r) => r.name)).not.toContain('Alice Private Room');

    // Bob can join Alice's friends-only room by ID without code.
    resp = await bobGame.fetch(
      `${address}/api/rooms/${aliceFriendsRoom.id}/join`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${bobToken.token}` },
      }
    );
    expect(resp.status).toBe(200);

    // Unidirectional check: Alice does NOT see Bob's friends-only room and gets 403 joining by ID.
    resp = await aliceGame.fetch(`${address}/api/rooms`, {
      headers: { Authorization: `Bearer ${aliceToken.token}` },
    });
    const aliceVisible = ((await resp.json()) as { rooms: RoomSummary[] })
      .rooms;
    expect(aliceVisible.map((r) => r.name)).not.toContain('Bob Friends Room');

    resp = await aliceGame.fetch(
      `${address}/api/rooms/${bobFriendsRoom.id}/join`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${aliceToken.token}` },
      }
    );
    expect(resp.status).toBe(403);

    // Non-friend Cathy cannot see either friends/private room and gets 403 joining by ID...
    resp = await cathyGame.fetch(`${address}/api/rooms`, {
      headers: { Authorization: `Bearer ${cathyToken.token}` },
    });
    expect(((await resp.json()) as { rooms: RoomSummary[] }).rooms).toEqual([]);

    resp = await cathyGame.fetch(
      `${address}/api/rooms/${aliceFriendsRoom.id}/join`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${cathyToken.token}` },
      }
    );
    expect(resp.status).toBe(403);

    // ...but Cathy CAN join both Alice's friends-only and private rooms using their generated codes!
    resp = await cathyGame.fetch(`${address}/api/rooms/join-by-code`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cathyToken.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ code: aliceFriendsRoom.code }),
    });
    expect(resp.status).toBe(200);
    const cathyJoinFriends = (await resp.json()) as RoomJoinResult;
    expect(cathyJoinFriends.room.id).toBe(aliceFriendsRoom.id);
    expect(cathyJoinFriends.members.map((m) => m.alias).sort()).toEqual([
      'Alice',
      'Bob',
      'Cathy',
    ]);

    resp = await cathyGame.fetch(`${address}/api/rooms/join-by-code`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cathyToken.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ code: alicePrivateRoom.code }),
    });
    expect(resp.status).toBe(200);

    // Bob leaves Alice's friends room -> it remains visible in listRooms and rejoinable
    // (in case Bob left accidentally), even if Alice later unfriends Bob.
    resp = await bobGame.fetch(
      `${address}/api/rooms/${aliceFriendsRoom.id}/leave`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${bobToken.token}` },
      }
    );
    expect(resp.status).toBe(200);

    resp = await aliceUi.fetch(`${address}/api/friends/${bobInfo.user.id}`, {
      method: 'DELETE',
    });
    expect(resp.status).toBe(200);

    // Bob can still see and rejoin the room he previously joined.
    resp = await bobGame.fetch(`${address}/api/rooms`, {
      headers: { Authorization: `Bearer ${bobToken.token}` },
    });
    expect(
      ((await resp.json()) as { rooms: RoomSummary[] }).rooms.some(
        (r) => r.id === aliceFriendsRoom.id
      )
    ).toBe(true);

    resp = await bobGame.fetch(
      `${address}/api/rooms/${aliceFriendsRoom.id}/join`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${bobToken.token}` },
      }
    );
    expect(resp.status).toBe(200);

    // However, a brand-new friends-only room Alice creates after unfriending Bob is NOT accessible to Bob.
    const aliceNewFriendsResp = await aliceGame.fetch(`${address}/api/rooms`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${aliceToken.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Alice New Friends Room',
        visibility: 'friends',
        persistence_mode: 'p2p_only',
      }),
    });
    expect(aliceNewFriendsResp.status).toBe(200);
    const aliceNewFriendsRoom = (
      (await aliceNewFriendsResp.json()) as { room: RoomSummary }
    ).room;
    resp = await bobGame.fetch(
      `${address}/api/rooms/${aliceNewFriendsRoom.id}/join`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${bobToken.token}` },
      }
    );
    expect(resp.status).toBe(403);

    // Bob adds Alice -> now Alice CAN join Bob's friends-only room!
    resp = await bobUi.fetch(`${address}/api/friends`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: String(aliceInfo.user.id) }),
    });
    expect(resp.status).toBe(200);

    resp = await aliceGame.fetch(
      `${address}/api/rooms/${bobFriendsRoom.id}/join`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${aliceToken.token}` },
      }
    );
    expect(resp.status).toBe(200);

    // Delegated token with `friends` scope CAN list, add, and remove friends.
    const aliceFriendsWriteToken = await authorizeGame(
      aliceUi,
      aliceGame,
      address,
      gameBase,
      'profile rooms friends'
    );
    resp = await aliceGame.fetch(`${address}/api/friends`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${aliceFriendsWriteToken.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ username: 'friends-cathy' }),
    });
    expect(resp.status).toBe(200);
    const addedFriend = ((await resp.json()) as { friend: FriendEntry }).friend;
    expect(addedFriend.username).toBe('friends-cathy');

    resp = await aliceGame.fetch(`${address}/api/friends`, {
      headers: { Authorization: `Bearer ${aliceFriendsWriteToken.token}` },
    });
    expect(resp.status).toBe(200);
    const listed = ((await resp.json()) as { friends: FriendEntry[] }).friends;
    expect(listed.some((f) => f.username === 'friends-cathy')).toBe(true);

    resp = await aliceGame.fetch(
      `${address}/api/friends/${addedFriend.user_id}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${aliceFriendsWriteToken.token}` },
      }
    );
    expect(resp.status).toBe(200);

    await server.close();
  });

  test('Isolates rooms across base_urls, hydrates persisted snapshots + delta events, and enforces update/close permissions', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
    });
    const address = await server.listen();

    const creatorUi = world.createClient();
    const joinerUi = world.createClient();
    const creatorInfo = await registerAndGetUser(
      creatorUi,
      address,
      'lifecycle-alice',
      'Alice'
    );
    await registerAndGetUser(joinerUi, address, 'lifecycle-bob', 'Bob');

    const gameABase = 'https://lifecycle-game-a.example';
    const gameBBase = 'https://lifecycle-game-b.example';

    const creatorGameA = world.createClient();
    const joinerGameA = world.createClient();
    const joinerGameB = world.createClient();

    const creatorTokenA = await authorizeGame(
      creatorUi,
      creatorGameA,
      address,
      gameABase
    );
    const joinerTokenA = await authorizeGame(
      joinerUi,
      joinerGameA,
      address,
      gameABase
    );
    const joinerTokenB = await authorizeGame(
      joinerUi,
      joinerGameB,
      address,
      gameBBase
    );

    // Create a persisted room on Game A.
    let resp = await creatorGameA.fetch(`${address}/api/rooms`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creatorTokenA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Async Chess',
        visibility: 'public',
        persistence_mode: 'persisted',
      }),
    });
    expect(resp.status).toBe(200);
    const room = ((await resp.json()) as { room: RoomSummary }).room;

    // Seed pre-snapshot action, snapshot, and post-snapshot delta actions.
    await lobbyDb.query(
      `INSERT INTO room_events (room_id, user_id, event_type, event_data)
       VALUES ($1, $2, 'action', '{"seq": 1, "move": "e2e4"}'::jsonb);`,
      [room.id, creatorInfo.user.id]
    );
    await lobbyDb.query(
      `INSERT INTO room_events (room_id, user_id, event_type, event_data)
       VALUES ($1, $2, 'snapshot', '{"lastSeq": 1, "board": "state-1"}'::jsonb);`,
      [room.id, creatorInfo.user.id]
    );
    await lobbyDb.query(
      `INSERT INTO room_events (room_id, user_id, event_type, event_data)
       VALUES ($1, $2, 'action', '{"seq": 2, "move": "e7e5"}'::jsonb),
              ($1, $2, 'action', '{"seq": 3, "move": "g1f3"}'::jsonb);`,
      [room.id, creatorInfo.user.id]
    );

    // Game B token cannot see or join Game A's room (by ID or by code).
    resp = await joinerGameB.fetch(`${address}/api/rooms/${room.id}/join`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${joinerTokenB.token}` },
    });
    expect(resp.status).toBe(404);

    resp = await joinerGameB.fetch(`${address}/api/rooms/join-by-code`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${joinerTokenB.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ code: room.code }),
    });
    expect(resp.status).toBe(404);

    // Joiner on Game A receives latest snapshot + only delta events (seq 2 & 3).
    resp = await joinerGameA.fetch(`${address}/api/rooms/${room.id}/join`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${joinerTokenA.token}` },
    });
    expect(resp.status).toBe(200);
    const joinData = (await resp.json()) as RoomJoinResult;
    expect(joinData.snapshot).not.toBeNull();
    expect(joinData.snapshot!.event_data).toEqual({
      lastSeq: 1,
      board: 'state-1',
    });
    expect(joinData.events.map((e) => e.event_data)).toEqual([
      { seq: 2, move: 'e7e5' },
      { seq: 3, move: 'g1f3' },
    ]);

    // Non-creator cannot update or close the room.
    resp = await joinerGameA.fetch(`${address}/api/rooms/${room.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${joinerTokenA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Hijacked' }),
    });
    expect(resp.status).toBe(403);

    resp = await joinerGameA.fetch(`${address}/api/rooms/${room.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${joinerTokenA.token}` },
    });
    expect(resp.status).toBe(403);

    // Creator updates room metadata and closes the room.
    resp = await creatorGameA.fetch(`${address}/api/rooms/${room.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${creatorTokenA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Async Chess (Final)',
        visibility: 'private',
      }),
    });
    expect(resp.status).toBe(200);
    const updatedRoom = ((await resp.json()) as { room: RoomSummary }).room;
    expect(updatedRoom.name).toBe('Async Chess (Final)');
    expect(updatedRoom.visibility).toBe('private');

    resp = await creatorGameA.fetch(`${address}/api/rooms/${room.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${creatorTokenA.token}` },
    });
    expect(resp.status).toBe(200);

    // Closed room rejects joins with 410 and disappears from room listings.
    resp = await joinerGameA.fetch(`${address}/api/rooms/${room.id}/join`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${joinerTokenA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ code: room.code }),
    });
    expect(resp.status).toBe(410);

    resp = await creatorGameA.fetch(`${address}/api/rooms`, {
      headers: { Authorization: `Bearer ${creatorTokenA.token}` },
    });
    const remaining = ((await resp.json()) as { rooms: RoomSummary[] }).rooms;
    expect(remaining.find((r) => r.id === room.id)).toBeUndefined();

    await server.close();
  });

  test('Inherits origin base_url policies for subpaths while honoring more-specific path overrides', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'denied',
    });
    const address = await server.listen();

    // Origin is approved for persisted, but /blocked is explicitly denied.
    await server.rooms.setBaseUrlPolicy('https://pages.example', 'persisted');
    await server.rooms.setBaseUrlPolicy(
      'https://pages.example/blocked',
      'denied'
    );

    const uiClient = world.createClient();
    await registerAndGetUser(uiClient, address, 'prefix-alice', 'Alice');

    const wormyClient = world.createClient();
    const blockedClient = world.createClient();

    const wormyToken = await authorizeGame(
      uiClient,
      wormyClient,
      address,
      'https://pages.example/wormy'
    );
    const blockedToken = await authorizeGame(
      uiClient,
      blockedClient,
      address,
      'https://pages.example/blocked'
    );

    // Subpath /wormy inherits persisted policy from https://pages.example.
    let resp = await wormyClient.fetch(`${address}/api/rooms`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${wormyToken.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Wormy Room',
        visibility: 'public',
        persistence_mode: 'persisted',
      }),
    });
    expect(resp.status).toBe(200);

    // Subpath /blocked uses its more specific 'denied' override.
    resp = await blockedClient.fetch(`${address}/api/rooms`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${blockedToken.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Blocked Room',
        visibility: 'public',
        persistence_mode: 'p2p_only',
      }),
    });
    expect(resp.status).toBe(403);

    await server.close();
  });

  test('Normalizes trailing /index.html so website and installed PWA share the same base_url and rooms', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();

    const uiClient = world.createClient();
    await registerAndGetUser(uiClient, address, 'pwa-user', 'Alice');

    const webClient = world.createClient();
    const pwaClient = world.createClient();

    // Website authenticates at https://pwa-voice.example/ (no explicit base_url)
    const webAuthResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uri: 'https://pwa-voice.example/',
        scope: 'profile rooms',
      }),
    });
    expect(webAuthResp.status).toBe(200);
    const webCode = ((await webAuthResp.json()) as { code: string }).code;
    const webToken = (await (
      await webClient.fetch(`${address}/api/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: webCode,
          redirect_uri: 'https://pwa-voice.example/',
        }),
      })
    ).json()) as AuthTokenResponse;

    // Installed PWA authenticates at https://pwa-voice.example/index.html
    const pwaAuthResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uri: 'https://pwa-voice.example/index.html',
        scope: 'profile rooms',
      }),
    });
    expect(pwaAuthResp.status).toBe(200);
    const pwaCode = ((await pwaAuthResp.json()) as { code: string }).code;
    const pwaToken = (await (
      await pwaClient.fetch(`${address}/api/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: pwaCode,
          redirect_uri: 'https://pwa-voice.example/index.html',
        }),
      })
    ).json()) as AuthTokenResponse;

    expect(webToken.baseUrl).toBe('https://pwa-voice.example');
    expect(pwaToken.baseUrl).toBe('https://pwa-voice.example');

    // Room created on the website is visible and joinable from the installed PWA!
    const createResp = await webClient.fetch(`${address}/api/rooms`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${webToken.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Website Voice Room',
        visibility: 'public',
        persistence_mode: 'p2p_only',
      }),
    });
    expect(createResp.status).toBe(200);
    const createdRoom = ((await createResp.json()) as { room: RoomSummary })
      .room;

    const listResp = await pwaClient.fetch(`${address}/api/rooms`, {
      headers: { Authorization: `Bearer ${pwaToken.token}` },
    });
    expect(listResp.status).toBe(200);
    const pwaRooms = ((await listResp.json()) as { rooms: RoomSummary[] })
      .rooms;
    expect(pwaRooms.some((r) => r.id === createdRoom.id)).toBe(true);

    const joinResp = await pwaClient.fetch(
      `${address}/api/rooms/${createdRoom.id}/join`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${pwaToken.token}` },
      }
    );
    expect(joinResp.status).toBe(200);

    await server.close();
  });

  test('Retries auto-generated room codes on unique collision while rejecting explicit duplicates', async () => {
    await lobbyDb.initialized;
    const { RoomsHandler } = await import('../../src/server/rooms.ts');
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();

    try {
      const uiClient = world.createClient();
      await registerAndGetUser(uiClient, address, 'retry-code-user', 'Alice');
      const userRow = await lobbyDb.query<{ id: number }>(
        `SELECT id FROM users WHERE username = $1;`,
        ['retry-code-user']
      );
      const userId = userRow.rows[0].id;

      const generated = ['DUP111', 'DUP111', 'DUP111', 'UNIQ22'];
      let idx = 0;
      const roomsHandler = new RoomsHandler({
        db: lobbyDb,
        defaultBaseUrlApproval: 'p2p_only',
        generateRoomCode: () => generated[Math.min(idx++, generated.length - 1)],
      });

      const session = {
        id: 999,
        user_id: userId,
        url: 'https://retry-code.example',
        scopes: ['rooms'] as const,
        created_at: new Date(),
        updated_at: new Date(),
        active_ip_address: '10.0.0.1',
      };

      const first = await roomsHandler.createRoom(
        session as unknown as Parameters<typeof roomsHandler.createRoom>[0],
        { name: 'Room 1', persistenceMode: 'p2p_only' }
      );
      expect(first.resultCode).toBe(200);
      expect(first.data?.code).toBe('DUP111');

      // Next auto-generated creation collides twice on DUP111, retries, and succeeds with UNIQ22!
      const second = await roomsHandler.createRoom(
        session as unknown as Parameters<typeof roomsHandler.createRoom>[0],
        { name: 'Room 2', persistenceMode: 'p2p_only' }
      );
      expect(second.resultCode).toBe(200);
      expect(second.data?.code).toBe('UNIQ22');
      expect(idx).toBe(4);

      // Explicit duplicate code still fails immediately with 409.
      const dupExplicit = await roomsHandler.createRoom(
        session as unknown as Parameters<typeof roomsHandler.createRoom>[0],
        { name: 'Room 3', code: 'DUP111', persistenceMode: 'p2p_only' }
      );
      expect(dupExplicit.resultCode).toBe(409);
    } finally {
      await server.close();
    }
  });
});
