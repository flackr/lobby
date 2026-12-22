import { createHmac } from 'node:crypto';
import { describe, expect, test } from '@jest/globals';

import { generateUserKeyPair } from '../../src/common/crypto.ts';
import type {
  MediaStreamLike,
  MediaStreamTrackLike,
} from '../../src/common/interfaces.ts';
import type { ServerStatsSnapshot } from '../../src/common/protocol.ts';
import { LobbyClient } from '../../src/library/index.ts';
import { initializeDatabase } from '../../src/server/db.ts';
import { runPolicyCommand } from '../../src/server/policy.ts';
import { Server } from '../../src/server/server.ts';
import {
  generateTurnCredentials,
  parseTurnConfigFromEnv,
  parseTurnPolicyString,
} from '../../src/server/turn.ts';
import { MockClock } from '../mock/clock.ts';
import { MockDB } from '../mock/db.ts';
import { MockEnvironment } from '../mock/environment.ts';
import { MockTransport } from '../mock/transport.ts';

function createFakeTrack(
  kind: 'audio' | 'video',
  id: string
): MediaStreamTrackLike {
  return {
    id,
    kind,
    enabled: true,
    readyState: 'live',
    stop() {
      this.readyState = 'ended';
    },
  };
}

function createFakeStream(
  id: string,
  tracks: MediaStreamTrackLike[]
): MediaStreamLike {
  return {
    id,
    getTracks: () => [...tracks],
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
  };
}

async function createAuthedSdk(
  world: MockEnvironment,
  address: string,
  baseUrl: string,
  username: string,
  alias: string,
  options: {
    clock: MockClock;
    latency?: number;
    autoTurnRefresh?: boolean;
    autoBroadcasterElection?: boolean;
    broadcasterSwitchCooldownMs?: number;
    broadcasterSwitchConfirmations?: number;
    turnServers?:
      | RTCIceServer[]
      | (() => RTCIceServer[] | Promise<RTCIceServer[]>);
    turnScope?: { data?: boolean; audio?: boolean; video?: boolean };
  }
) {
  const uiClient = world.createClient({ latency: options.latency ?? 10 });
  const netClient = world.createClient({ latency: options.latency ?? 10 });
  const keys = await generateUserKeyPair();
  const form = new FormData();
  form.set('username', username);
  form.set('password', 'turnsecret123');
  form.set('alias', alias);
  form.set('algorithm', keys.algorithm);
  form.set('publicKeyJwk', JSON.stringify(keys.publicKeyJwk));
  form.set('privateKeyJwk', JSON.stringify(keys.privateKeyJwk));
  const regResp = await uiClient.fetch(`${address}/api/register`, {
    method: 'POST',
    body: form,
  });
  expect(regResp.status).toBe(200);

  const redirectUri = `${baseUrl}/`;
  const authResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redirect_uri: redirectUri, scope: 'profile rooms' }),
  });
  expect(authResp.status).toBe(200);
  const { code } = (await authResp.json()) as { code: string };

  const sdk = new LobbyClient({
    serverUrl: address,
    baseUrl,
    fetch: netClient.fetch.bind(netClient),
    WebSocket: netClient.WebSocket,
    RTCPeerConnection: netClient.RTCPeerConnection,
    clock: options.clock.api(),
    autoStatsReporting: false,
    logLevel: 'silent',
    ...(options.autoTurnRefresh !== undefined
      ? { autoTurnRefresh: options.autoTurnRefresh }
      : {}),
    ...(options.autoBroadcasterElection !== undefined
      ? { autoBroadcasterElection: options.autoBroadcasterElection }
      : {}),
    ...(options.broadcasterSwitchCooldownMs !== undefined
      ? { broadcasterSwitchCooldownMs: options.broadcasterSwitchCooldownMs }
      : {}),
    ...(options.broadcasterSwitchConfirmations !== undefined
      ? {
          broadcasterSwitchConfirmations:
            options.broadcasterSwitchConfirmations,
        }
      : {}),
    ...(options.turnServers ? { turnServers: options.turnServers } : {}),
    ...(options.turnScope ? { turnScope: options.turnScope } : {}),
  });
  await sdk.exchangeAuthCode({ code, redirectUri });

  return { uiClient, netClient, sdk };
}

async function shutdownTestServer(
  server: Server,
  db: MockDB,
  testClock: MockClock
): Promise<void> {
  for (
    let i = 0;
    i < 20 && server.signaling.getLiveStats().activeGames > 0;
    i++
  ) {
    await testClock.advanceBy(20);
    await new Promise<void>((r) => setImmediate(r));
  }
  await server.close();
  await testClock.advanceBy(20);
  await new Promise<void>((r) => setImmediate(r));
  await db.query(`SELECT 1;`);
  await db.close();
}

describe('TURN server credentials, per-origin policies, JS API override, and relay stats', () => {
  test('generates deterministic coturn HMAC-SHA1 credentials and parses env/policy strings', () => {
    const nowMs = Date.UTC(2026, 11, 22, 12, 0, 0);
    const creds = generateTurnCredentials(
      {
        urls: [
          'turn:turn.example.com:3478?transport=udp',
          'turns:turn.example.com:5349?transport=tcp',
        ],
        secret: 'super-shared-secret',
        ttlSeconds: 1800,
      },
      { data: true, audio: true, video: false },
      'u42',
      nowMs
    );

    expect(creds).not.toBeNull();
    const expectedExpirySec = Math.floor(nowMs / 1000) + 1800;
    expect(creds!.expiresAt).toBe(expectedExpirySec * 1000);
    expect(creds!.scope).toEqual({ data: true, audio: true, video: false });
    expect(creds!.iceServers).toHaveLength(1);
    const srv = creds!.iceServers[0];
    expect(srv.urls).toEqual([
      'turn:turn.example.com:3478?transport=udp',
      'turns:turn.example.com:5349?transport=tcp',
    ]);
    expect(srv.username).toBe(`${expectedExpirySec}:u42`);
    const expectedHmac = createHmac('sha1', 'super-shared-secret')
      .update(`${expectedExpirySec}:u42`)
      .digest('base64');
    expect(srv.credential).toBe(expectedHmac);

    // Denied scope returns null (never leaks credentials).
    expect(
      generateTurnCredentials(
        { urls: ['turn:turn.example.com:3478'], secret: 's' },
        { data: false, audio: false, video: false },
        'u42',
        nowMs
      )
    ).toBeNull();

    // Policy & env parsers
    expect(parseTurnPolicyString('data,audio')).toEqual({
      data: true,
      audio: true,
      video: false,
    });
    expect(parseTurnPolicyString('all')).toEqual({
      data: true,
      audio: true,
      video: true,
    });
    expect(parseTurnPolicyString('none')).toEqual({
      data: false,
      audio: false,
      video: false,
    });
    expect(
      parseTurnConfigFromEnv({
        TURN_URLS: 'turn:a.example:3478, turns:a.example:5349',
        TURN_SECRET: 'sec',
        TURN_TTL_SECONDS: '900',
        TURN_VIDEO_URLS: 'turn:video.example:3479',
        TURN_VIDEO_SECRET: 'video-sec',
      })
    ).toEqual({
      urls: ['turn:a.example:3478', 'turns:a.example:5349'],
      secret: 'sec',
      ttlSeconds: 900,
      videoUrls: ['turn:video.example:3479'],
      videoSecret: 'video-sec',
    });
    expect(parseTurnConfigFromEnv({})).toBeUndefined();
  });

  test('supports separate low-bandwidth (data/audio) and high-bandwidth (video) TURN instances with distinct secrets', async () => {
    const testClock = new MockClock({ autoAdvance: true });
    const db = new MockDB({
      clock: testClock,
      baseDate: new Date('2026-12-22T12:00:00.000Z'),
      setup: async (pg) => {
        await initializeDatabase(pg);
      },
    });
    await db.initialized;

    const world = new MockEnvironment(testClock);
    const serverHost = world.createClient({ address: 'split-turn.lobby.test' });
    const server = new Server({
      hostname: 'split-turn.lobby.test',
      port: 8000,
      emailFrom: 'no-reply@split-turn.lobby.test',
      keyEncryptionSecret: 'split-turn-key',
      bcryptSaltRounds: 4,
      db,
      clock: testClock.api(),
      transport: new MockTransport(),
      createServer: serverHost.createServer,
      WebSocketServer: serverHost.WebSocketServer,
      statsStreamIntervalMs: 0,
      turnConfig: {
        urls: ['turn:lowbw.lobby.test:3478?transport=udp'],
        secret: 'low-bw-secret',
        videoUrls: ['turn:highbw-video.lobby.test:3479?transport=udp'],
        videoSecret: 'high-bw-video-secret',
        ttlSeconds: 3600,
      },
    });
    const address = await server.listen();
    const baseUrl = 'https://split-turn-game.example';

    const alice = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'split-alice',
      'Alice',
      { clock: testClock }
    );
    const bob = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'split-bob',
      'Bob',
      { clock: testClock }
    );

    world.blockWebRTC(alice.netClient, bob.netClient, true, 'all');

    const created = await alice.sdk.createRoom({
      name: 'Split TURN Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });

    // 1. Default policy (data + audio, video=false): clients ONLY receive low-bw TURN,
    //    never high-bw video TURN credentials!
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);
    await testClock.advanceUntilIdle();

    const dataTurn = aliceRoom
      .getRtcConfiguration('data')
      .iceServers?.find((s) => String(s.urls).startsWith('turn:'));
    const audioTurn = aliceRoom
      .getRtcConfiguration('audio')
      .iceServers?.find((s) => String(s.urls).startsWith('turn:'));
    const videoTurnBefore = aliceRoom
      .getRtcConfiguration('video')
      .iceServers?.find((s) => String(s.urls).startsWith('turn:'));
    expect(dataTurn?.urls).toBe('turn:lowbw.lobby.test:3478?transport=udp');
    expect(audioTurn?.urls).toBe('turn:lowbw.lobby.test:3478?transport=udp');
    expect(videoTurnBefore).toBeUndefined();

    // 2. Enable turn_video for this origin -> VideoChat receives high-bw video TURN with
    //    its distinct secret, while data + audio stay on low-bw TURN!
    await server.rooms.setBaseUrlTurnPolicy(baseUrl, {
      data: true,
      audio: true,
      video: true,
    });
    await server.signaling.refreshRoomPolicies();
    await testClock.advanceUntilIdle();

    const dataTurnAfter = aliceRoom
      .getRtcConfiguration('data')
      .iceServers?.find((s) => String(s.urls).startsWith('turn:'));
    const audioTurnAfter = aliceRoom
      .getRtcConfiguration('audio')
      .iceServers?.find((s) => String(s.urls).startsWith('turn:'));
    const videoTurnAfter = aliceRoom
      .getRtcConfiguration('video')
      .iceServers?.find((s) => String(s.urls).startsWith('turn:'));
    expect(dataTurnAfter?.urls).toBe('turn:lowbw.lobby.test:3478?transport=udp');
    expect(audioTurnAfter?.urls).toBe('turn:lowbw.lobby.test:3478?transport=udp');
    expect(videoTurnAfter?.urls).toBe(
      'turn:highbw-video.lobby.test:3479?transport=udp'
    );
    // Distinct HMAC credentials generated from videoSecret vs secret!
    expect(videoTurnAfter?.credential).not.toBe(dataTurnAfter?.credential);

    // 3. Video share connects over high-bw video TURN and its bytes count as server relay!
    const camStream = createFakeStream('split-cam', [
      createFakeTrack('video', 'split-vid-1'),
    ]);
    await aliceRoom.video.startCamera({ stream: camStream });
    await testClock.advanceUntilIdle();
    expect(
      bobRoom.video
        .getStreams()
        .some((s) => s.ownerClientId === aliceRoom.clientId && s.kind === 'camera')
    ).toBe(true);

    expect(alice.netClient.addMockMediaBytesSent(50_000, bob.netClient)).toBe(1);
    await aliceRoom.reportStatsNow();
    await testClock.advanceUntilIdle();

    const stats = await server.signaling.getServerStats();
    expect(stats.relayMediaBytesTotal).toBeGreaterThanOrEqual(50_000);
    expect(stats.mediaBytesTotal).toBe(0);

    await aliceRoom.leave();
    await bobRoom.leave();
    await shutdownTestServer(server, db, testClock);
  }, 15_000);

  test('defaults to turn_data + turn_audio (not video), connects via Standard ICE over TURN, and reports TURN traffic as relayed in admin stats', async () => {
    const testClock = new MockClock({ autoAdvance: true });
    const db = new MockDB({
      clock: testClock,
      baseDate: new Date('2026-12-22T12:00:00.000Z'),
      setup: async (pg) => {
        await initializeDatabase(pg);
      },
    });
    await db.initialized;

    const world = new MockEnvironment(testClock);
    const serverHost = world.createClient({ address: 'turn.lobby.test' });
    const server = new Server({
      hostname: 'turn.lobby.test',
      port: 8000,
      emailFrom: 'no-reply@turn.lobby.test',
      keyEncryptionSecret: 'turn-test-key-secret',
      bcryptSaltRounds: 4,
      db,
      clock: testClock.api(),
      transport: new MockTransport(),
      createServer: serverHost.createServer,
      WebSocketServer: serverHost.WebSocketServer,
      statsStreamIntervalMs: 0,
      statsRateWindowMs: 5_000,
      turnConfig: {
        urls: ['turn:relay.lobby.test:3478?transport=udp'],
        secret: 'coturn-hmac-secret',
        ttlSeconds: 3600,
      },
    });
    const address = await server.listen();
    const gameBaseUrl = 'https://turn-default-game.example';

    const alice = await createAuthedSdk(
      world,
      address,
      gameBaseUrl,
      'turn-alice',
      'Alice',
      { clock: testClock }
    );
    const bob = await createAuthedSdk(
      world,
      address,
      gameBaseUrl,
      'turn-bob',
      'Bob',
      { clock: testClock }
    );

    // Block all direct WebRTC between Alice and Bob so ONLY TURN (or WS relay) can connect.
    world.blockWebRTC(alice.netClient, bob.netClient, true, 'all');

    const created = await alice.sdk.createRoom({
      name: 'TURN Default Policy Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });

    // Default TURN policy: data=true, audio=true, video=false.
    expect(aliceRoom.turnPolicy).toEqual({
      data: true,
      audio: true,
      video: false,
    });
    expect(
      aliceRoom
        .getRtcConfiguration('data')
        .iceServers?.some((s) => String(s.urls).startsWith('turn:'))
    ).toBe(true);
    expect(
      aliceRoom
        .getRtcConfiguration('audio')
        .iceServers?.some((s) => String(s.urls).startsWith('turn:'))
    ).toBe(true);
    expect(
      aliceRoom
        .getRtcConfiguration('video')
        .iceServers?.some((s) => String(s.urls).startsWith('turn:'))
    ).toBe(false);

    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);
    await testClock.advanceUntilIdle();

    // Mesh connected directly through WebRTC TURN (not WS signal.relay!).
    expect(aliceRoom.mesh.isPeerRelayed(bobRoom.clientId)).toBe(false);
    expect(bobRoom.mesh.isPeerRelayed(aliceRoom.clientId)).toBe(false);
    expect(aliceRoom.mesh.isPeerUsingServerTurn(bobRoom.clientId)).toBe(true);
    expect(bobRoom.mesh.isPeerUsingServerTurn(aliceRoom.clientId)).toBe(true);

    // Exchange raw mesh messages over TURN.
    const receivedByBob: unknown[] = [];
    bobRoom.mesh.onMessage((_from, channel, data) => {
      if (channel === 'ordered') receivedByBob.push(data);
    });
    aliceRoom.mesh.sendTo(bobRoom.clientId, 'ordered', {
      hello: 'over-turn-data',
    });
    await testClock.advanceUntilIdle();
    expect(receivedByBob).toContainEqual({ hello: 'over-turn-data' });

    // VoiceChat (audio=true) connects via TURN even though direct media is blocked!
    const aliceMic = createFakeStream('alice-mic', [
      createFakeTrack('audio', 'a-aud-1'),
    ]);
    const bobMic = createFakeStream('bob-mic', [
      createFakeTrack('audio', 'b-aud-1'),
    ]);
    await aliceRoom.voice.connect({ stream: aliceMic, vadAutoPoll: false });
    await bobRoom.voice.connect({ stream: bobMic, vadAutoPoll: false });
    await Promise.all([
      aliceRoom.voice.waitForVoicePeers([bobRoom.clientId]),
      bobRoom.voice.waitForVoicePeers([aliceRoom.clientId]),
    ]);
    await testClock.advanceUntilIdle();
    expect(aliceRoom.voice.getPeerAudioState(bobRoom.clientId).connected).toBe(
      true
    );

    // Simulate 25,000 bytes of outbound voice media over the TURN-relayed PC.
    expect(alice.netClient.addMockMediaBytesSent(25_000, bob.netClient)).toBe(1);
    await bobRoom.reportStatsNow();
    await testClock.advanceUntilIdle();
    await aliceRoom.reportStatsNow();
    await testClock.advanceUntilIdle();

    // Promote Alice to admin to inspect /api/admin/stats.
    await db.query(
      `UPDATE users SET access_level = 'admin' WHERE username = 'turn-alice';`
    );
    const statsResp = await alice.uiClient.fetch(`${address}/api/admin/stats`);
    expect(statsResp.status).toBe(200);
    const stats = (await statsResp.json()) as ServerStatsSnapshot;

    expect(stats.turnConfigured).toBe(true);
    expect(stats.defaultTurnPolicy).toEqual({
      data: true,
      audio: true,
      video: false,
    });
    // TURN data counts as relayed data, and TURN voice media counts as relayed media!
    expect(stats.relayBytesTotal).toBeGreaterThan(0);
    expect(stats.relayMessagesTotal).toBeGreaterThanOrEqual(1);
    expect(stats.relayMediaBytesTotal).toBeGreaterThanOrEqual(25_000);
    expect(stats.mediaBytesTotal).toBe(0);
    const originRow = stats.byBaseUrl.find((r) => r.baseUrl === gameBaseUrl);
    expect(originRow).toBeDefined();
    expect(originRow!.turnPolicy).toEqual({
      data: true,
      audio: true,
      video: false,
    });
    expect(originRow!.isDefaultTurnPolicy).toBe(true);
    expect(originRow!.relayBytesTotal).toBeGreaterThan(0);
    expect(originRow!.relayMediaBytesTotal).toBeGreaterThanOrEqual(25_000);

    // Admin enables turn_video for this origin via /api/admin/policy -> pushes updated
    // TURN credentials live to active peers!
    const enableVideoResp = await alice.uiClient.fetch(
      `${address}/api/admin/policy`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: gameBaseUrl,
          turnPolicy: { data: true, audio: true, video: true },
        }),
      }
    );
    expect(enableVideoResp.status).toBe(200);
    await testClock.advanceUntilIdle();

    expect(aliceRoom.turnPolicy).toEqual({
      data: true,
      audio: true,
      video: true,
    });
    expect(
      aliceRoom
        .getRtcConfiguration('video')
        .iceServers?.some((s) => String(s.urls).startsWith('turn:'))
    ).toBe(true);

    // Video share now succeeds over TURN!
    const camStream = createFakeStream('alice-cam', [
      createFakeTrack('video', 'a-vid-1'),
    ]);
    await aliceRoom.video.startCamera({ stream: camStream });
    await testClock.advanceUntilIdle();
    expect(
      bobRoom.video
        .getStreams()
        .some((s) => s.ownerClientId === aliceRoom.clientId && s.kind === 'camera')
    ).toBe(true);

    // Verify CLI policy `turn` command works and persists overrides/resets.
    const logs: string[] = [];
    const cliCode = await runPolicyCommand(
      db,
      ['turn', gameBaseUrl, 'none'],
      {
        io: { log: (m) => logs.push(m), error: (m) => logs.push(m) },
      }
    );
    expect(cliCode).toBe(0);
    expect(logs.join('\n')).toContain('-> none');

    // Clean up and verify credential refresh works before TTL expiry.
    await aliceRoom.leave();
    await bobRoom.leave();
    await shutdownTestServer(server, db, testClock);
  }, 15_000);

  test('JS API turnServers bypasses base_url_policies restrictions and is not billed as Lobby relay traffic', async () => {
    const testClock = new MockClock({ autoAdvance: true });
    const db = new MockDB({
      clock: testClock,
      baseDate: new Date('2026-12-22T12:00:00.000Z'),
      setup: async (pg) => {
        await initializeDatabase(pg);
      },
    });
    await db.initialized;

    const world = new MockEnvironment(testClock);
    const serverHost = world.createClient({ address: 'byo-turn.lobby.test' });
    const server = new Server({
      hostname: 'byo-turn.lobby.test',
      port: 8000,
      emailFrom: 'no-reply@byo-turn.lobby.test',
      keyEncryptionSecret: 'byo-turn-secret',
      bcryptSaltRounds: 4,
      db,
      clock: testClock.api(),
      transport: new MockTransport(),
      createServer: serverHost.createServer,
      WebSocketServer: serverHost.WebSocketServer,
      statsStreamIntervalMs: 0,
      turnConfig: {
        urls: ['turn:server-turn.lobby.test:3478'],
        secret: 'server-secret',
        ttlSeconds: 3600,
      },
    });
    const address = await server.listen();
    const restrictedUrl = 'https://no-server-turn.example';

    // Explicitly disable ALL server TURN and WS relay for this origin!
    await server.rooms.setBaseUrlPolicy(restrictedUrl, 'p2p_only', 'no server relay/turn', {
      data: false,
      audio: false,
      video: false,
    });

    let providerCalls = 0;
    const byoTurnProvider = async (): Promise<RTCIceServer[]> => {
      providerCalls += 1;
      return [
        {
          urls: 'turn:custom-author-turn.example:3478?transport=udp',
          username: `author-user-${providerCalls}`,
          credential: 'author-pass',
        },
      ];
    };

    const alice = await createAuthedSdk(
      world,
      address,
      restrictedUrl,
      'byo-alice',
      'Alice',
      { clock: testClock, turnServers: byoTurnProvider }
    );
    const bob = await createAuthedSdk(
      world,
      address,
      restrictedUrl,
      'byo-bob',
      'Bob',
      {
        clock: testClock,
        turnServers: [
          {
            urls: 'turn:custom-author-turn.example:3478?transport=udp',
            username: 'bob-author',
            credential: 'author-pass',
          },
        ],
      }
    );

    world.blockWebRTC(alice.netClient, bob.netClient, true, 'all');

    const created = await alice.sdk.createRoom({
      name: 'BYO TURN Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });

    // Server sent NO TURN policy/credentials, yet BYO TURN is present on all 3 subsystems!
    expect(aliceRoom.turnPolicy).toBeNull();
    expect(providerCalls).toBe(1);
    for (const kind of ['data', 'audio', 'video'] as const) {
      expect(
        aliceRoom
          .getRtcConfiguration(kind)
          .iceServers?.some((s) =>
            String(s.urls).includes('custom-author-turn.example')
          )
      ).toBe(true);
    }

    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);
    await testClock.advanceUntilIdle();

    // Connected via BYO TURN (NOT server WS relay, NOT server TURN!).
    expect(aliceRoom.mesh.isPeerRelayed(bobRoom.clientId)).toBe(false);
    expect(aliceRoom.mesh.isPeerUsingServerTurn(bobRoom.clientId)).toBe(false);

    // Send data & media over BYO TURN -> should NOT be counted as Lobby server relay!
    aliceRoom.mesh.sendTo(bobRoom.clientId, 'ordered', { byo: true });
    const aliceMic = createFakeStream('byo-mic', [
      createFakeTrack('audio', 'byo-a1'),
    ]);
    const bobMic = createFakeStream('byo-mic-b', [
      createFakeTrack('audio', 'byo-b1'),
    ]);
    await aliceRoom.voice.connect({ stream: aliceMic, vadAutoPoll: false });
    await bobRoom.voice.connect({ stream: bobMic, vadAutoPoll: false });
    await Promise.all([
      aliceRoom.voice.waitForVoicePeers([bobRoom.clientId]),
      bobRoom.voice.waitForVoicePeers([aliceRoom.clientId]),
    ]);
    await testClock.advanceUntilIdle();
    expect(alice.netClient.addMockMediaBytesSent(12_000, bob.netClient)).toBe(1);
    await aliceRoom.reportStatsNow();
    await testClock.advanceUntilIdle();

    const stats = await server.signaling.getServerStats();
    expect(stats.relayBytesTotal).toBe(0);
    expect(stats.p2pBytesTotal).toBeGreaterThan(0);
    expect(stats.mediaBytesTotal).toBe(12_000);

    await aliceRoom.leave();
    await bobRoom.leave();
    await shutdownTestServer(server, db, testClock);
  }, 15_000);

  test('automatically refreshes ephemeral server TURN credentials before TTL expiry', async () => {
    const manualClock = new MockClock({ autoAdvance: false });
    const db = new MockDB({
      clock: manualClock,
      baseDate: new Date('2026-12-22T12:00:00.000Z'),
      setup: async (pg) => {
        await initializeDatabase(pg);
      },
    });
    await db.initialized;

    const world = new MockEnvironment(manualClock);
    const serverHost = world.createClient({ address: 'refresh-turn.lobby.test' });
    const server = new Server({
      hostname: 'refresh-turn.lobby.test',
      port: 8000,
      emailFrom: 'no-reply@refresh-turn.lobby.test',
      keyEncryptionSecret: 'refresh-turn-secret',
      bcryptSaltRounds: 4,
      db,
      clock: manualClock.api(),
      transport: new MockTransport(),
      createServer: serverHost.createServer,
      WebSocketServer: serverHost.WebSocketServer,
      statsStreamIntervalMs: 0,
      turnConfig: {
        urls: ['turn:refresh.lobby.test:3478'],
        secret: 'refresh-hmac-secret',
        ttlSeconds: 120,
      },
    });

    const run = async <T>(p: Promise<T>): Promise<T> => {
      let done = false;
      let result!: T;
      let err: unknown;
      p.then(
        (v) => {
          result = v;
          done = true;
        },
        (e) => {
          err = e;
          done = true;
        }
      );
      const maxVirtualMs = manualClock.now() + 200;
      while (!done) {
        await manualClock.advanceUntil((next) => next.when > maxVirtualMs);
        if (!done) {
          await new Promise<void>((r) => setImmediate(r));
        }
      }
      if (err !== undefined) throw err;
      return result;
    };

    const address = await run(server.listen());
    const alice = await run(
      createAuthedSdk(
        world,
        address,
        'https://turn-refresh-game.example',
        'refresh-alice',
        'Alice',
        { clock: manualClock, autoTurnRefresh: true }
      )
    );
    const created = await run(
      alice.sdk.createRoom({
        name: 'Refresh TURN Room',
        visibility: 'public',
        persistenceMode: 'p2p_only',
      })
    );
    const room = await run(alice.sdk.joinRoom({ roomId: created.id }));

    const initialTurn = room
      .getRtcConfiguration('data')
      .iceServers?.find((s) => String(s.urls).startsWith('turn:'));
    expect(initialTurn).toBeDefined();
    const initialUsername = initialTurn!.username;

    // Advance 95 seconds (> 75% of 120s TTL = 90s) -> auto-refresh fires!
    await manualClock.advanceBy(95_000);
    for (let i = 0; i < 10; i++) {
      await manualClock.advanceBy(20);
      await new Promise<void>((r) => setImmediate(r));
    }

    const refreshedTurn = room
      .getRtcConfiguration('data')
      .iceServers?.find((s) => String(s.urls).startsWith('turn:'));
    expect(refreshedTurn).toBeDefined();
    expect(refreshedTurn!.username).not.toBe(initialUsername);

    await run(room.leave());
    await shutdownTestServer(server, db, manualClock);
  }, 15_000);

  test('Broadcaster election deprioritizes peers whose data link uses TURN and promotes a direct-P2P peer', async () => {
    const testClock = new MockClock({ autoAdvance: true });
    const db = new MockDB({
      clock: testClock,
      baseDate: new Date('2026-12-22T12:00:00.000Z'),
      setup: async (pg) => {
        await initializeDatabase(pg);
      },
    });
    await db.initialized;

    const world = new MockEnvironment(testClock);
    const serverHost = world.createClient({
      address: 'turn-election.lobby.test',
    });
    const server = new Server({
      hostname: 'turn-election.lobby.test',
      port: 8000,
      emailFrom: 'no-reply@turn-election.lobby.test',
      keyEncryptionSecret: 'turn-election-secret',
      bcryptSaltRounds: 4,
      db,
      clock: testClock.api(),
      transport: new MockTransport(),
      createServer: serverHost.createServer,
      WebSocketServer: serverHost.WebSocketServer,
      statsStreamIntervalMs: 0,
      broadcasterSwitchCooldownMs: 0,
      turnConfig: {
        urls: ['turn:relay.lobby.test:3478?transport=udp'],
        secret: 'election-hmac-secret',
        ttlSeconds: 3600,
      },
    });
    const address = await server.listen();
    const baseUrl = 'https://turn-election-game.example';

    const alice = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'te-alice',
      'Alice',
      {
        clock: testClock,
        latency: 20,
        autoBroadcasterElection: true,
        broadcasterSwitchCooldownMs: 0,
        broadcasterSwitchConfirmations: 1,
      }
    );
    const bob = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'te-bob',
      'Bob',
      {
        clock: testClock,
        latency: 20,
        autoBroadcasterElection: true,
        broadcasterSwitchCooldownMs: 0,
        broadcasterSwitchConfirmations: 1,
      }
    );
    const cathy = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'te-cathy',
      'Cathy',
      {
        clock: testClock,
        latency: 20,
        autoBroadcasterElection: true,
        broadcasterSwitchCooldownMs: 0,
        broadcasterSwitchConfirmations: 1,
      }
    );

    // Block direct WebRTC between Alice and Bob so Alice <-> Bob uses TURN,
    // while Cathy has direct P2P data connections to BOTH Alice and Bob!
    world.blockWebRTC(alice.netClient, bob.netClient, true, 'all');

    const created = await alice.sdk.createRoom({
      name: 'TURN Election Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const cathyRoom = await cathy.sdk.joinRoom({ roomId: created.id });

    const allIds = [aliceRoom.clientId, bobRoom.clientId, cathyRoom.clientId];
    await Promise.all([
      aliceRoom.waitForMesh(allIds),
      bobRoom.waitForMesh(allIds),
      cathyRoom.waitForMesh(allIds),
    ]);
    await testClock.advanceUntilIdle();

    expect(aliceRoom.mesh.isPeerUsingTurn(bobRoom.clientId)).toBe(true);
    expect(cathyRoom.mesh.isPeerUsingTurn(aliceRoom.clientId)).toBe(false);
    expect(cathyRoom.mesh.isPeerUsingTurn(bobRoom.clientId)).toBe(false);

    // Exchange peer pings so connectivity scores & TURN-relayed edges propagate,
    // triggering broadcaster election to hand off from Alice (TURN-relayed to Bob) to Cathy (direct to all)!
    for (let i = 0; i < 3; i++) {
      aliceRoom.sendPeerPing();
      bobRoom.sendPeerPing();
      cathyRoom.sendPeerPing();
      await testClock.advanceUntilIdle();
    }

    const evalResult = aliceRoom.evaluateBroadcasterElection(false);
    expect(evalResult.recommendedBroadcasterId).toBe(cathyRoom.clientId);
    expect(evalResult.reason).toBe('better-reachability');

    const promoted = new Promise<void>((resolve) => {
      cathyRoom.onBroadcasterChange((id) => {
        if (id === cathyRoom.clientId) resolve();
      });
    });
    aliceRoom.evaluateBroadcasterElection(true);
    await promoted;
    await testClock.advanceUntilIdle();

    expect(cathyRoom.isBroadcaster).toBe(true);
    expect(aliceRoom.broadcasterClientId).toBe(cathyRoom.clientId);
    expect(bobRoom.broadcasterClientId).toBe(cathyRoom.clientId);

    await Promise.all([aliceRoom.leave(), bobRoom.leave(), cathyRoom.leave()]);
    await shutdownTestServer(server, db, testClock);
  }, 15_000);
});
