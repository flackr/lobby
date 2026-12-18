import { beforeAll, describe, expect, test } from '@jest/globals';
import { generateUserKeyPair } from '../../src/common/crypto.ts';
import type {
  AnalyserNodeLike,
  AudioContextLike,
  AudioNodeLike,
  GainNodeLike,
  MediaStreamLike,
  MediaStreamTrackLike,
  RTCDataChannelInterface,
  StereoPannerNodeLike,
} from '../../src/common/interfaces.ts';
import {
  createLogger,
  LobbyClient,
  type LogLevel,
  type RoomConnectionEvent,
} from '../../src/library/index.ts';
import { MockClock } from '../mock/clock.ts';
import { MockEnvironment } from '../mock/environment.ts';
import { clock, createLobbyServer, lobbyDb } from '../mock/lobby.ts';

class MockTrack implements MediaStreamTrackLike {
  readonly id: string;
  readonly kind = 'audio';
  enabled = true;
  stopped = false;

  constructor(id: string) {
    this.id = id;
  }

  stop(): void {
    this.stopped = true;
  }

  clone(): MockTrack {
    const c = new MockTrack(`${this.id}-clone`);
    c.enabled = this.enabled;
    return c;
  }
}

function createMockAudioStream(id: string): MediaStreamLike {
  const track = new MockTrack(`track-${id}`);
  return {
    id,
    getTracks: () => [track],
    getAudioTracks: () => [track],
  };
}

class SimpleAudioNode implements AudioNodeLike {
  connect(): void {}
  disconnect(): void {}
}

class SimpleAudioContext implements AudioContextLike {
  state = 'running';
  destination: AudioNodeLike = new SimpleAudioNode();
  async resume(): Promise<void> {
    this.state = 'running';
  }
  async close(): Promise<void> {
    this.state = 'closed';
  }
  createMediaStreamSource(): AudioNodeLike {
    return new SimpleAudioNode();
  }
  createGain(): GainNodeLike {
    return Object.assign(new SimpleAudioNode(), { gain: { value: 1 } });
  }
  createStereoPanner(): StereoPannerNodeLike {
    return Object.assign(new SimpleAudioNode(), { pan: { value: 0 } });
  }
  createAnalyser(): AnalyserNodeLike {
    return Object.assign(new SimpleAudioNode(), {
      fftSize: 256,
      getFloatTimeDomainData: () => {},
    });
  }
}

async function createPlayer(
  world: MockEnvironment,
  address: string,
  baseUrl: string,
  username: string,
  alias: string,
  options: {
    latency?: number;
    broadcasterOnlyWs?: boolean;
    reconnectBaseDelayMs?: number;
    maxReconnectAttempts?: number;
  } = {}
) {
  const uiClient = world.createClient({ latency: options.latency ?? 10 });
  const netClient = world.createClient({ latency: options.latency ?? 10 });
  const keys = await generateUserKeyPair();

  const form = new FormData();
  form.set('username', username);
  form.set('password', 'pw123456');
  form.set('alias', alias);
  form.set('algorithm', keys.algorithm);
  form.set('publicKeyJwk', JSON.stringify(keys.publicKeyJwk));
  form.set('privateKeyJwk', JSON.stringify(keys.privateKeyJwk));

  const regResp = await uiClient.fetch(`${address}/api/register`, {
    method: 'POST',
    body: form,
  });
  expect(regResp.status).toBe(200);

  const sdk = new LobbyClient({
    serverUrl: address,
    fetch: netClient.fetch.bind(netClient),
    WebSocket: netClient.WebSocket,
    RTCPeerConnection: netClient.RTCPeerConnection,
    clock: world.clock.api(),
    broadcasterOnlyWs: options.broadcasterOnlyWs,
    reconnectBaseDelayMs: options.reconnectBaseDelayMs ?? 100,
    maxReconnectAttempts: options.maxReconnectAttempts ?? 5,
    getUserMedia: async () => createMockAudioStream(`mic-${username}`),
    createAudioContext: () => new SimpleAudioContext(),
  });

  const redirectUri = `${baseUrl}/cb`;
  const authReq = await sdk.buildAuthorizeUrl({
    redirectUri,
    scopes: ['profile', 'rooms'],
  });
  const params = new URL(
    authReq.url.replace('/#authorize?', '/authorize?')
  ).searchParams;
  const approveResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      redirect_uri: redirectUri,
      scope: 'profile rooms',
      state: authReq.state,
      code_challenge: params.get('code_challenge'),
      code_challenge_method: 'S256',
    }),
  });
  expect(approveResp.status).toBe(200);
  const { code } = (await approveResp.json()) as { code: string };
  await sdk.exchangeAuthCode({
    code,
    redirectUri,
    codeVerifier: authReq.codeVerifier,
  });

  return { uiClient, netClient, sdk };
}

const roomDefaults = {
  log: [] as string[],
  topic: 'initial',
  votes: {} as Record<string, number>,
};

describe('Broadcaster WebRTC failure recovery, change caching & reconnect events', () => {
  beforeAll(async () => {
    await lobbyDb.initialized;
  }, 15_000);

  test('reconnects to the same broadcaster when mesh WebRTC drops while caching ordered & eventual writes', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
    });
    const address = await server.listen();
    const baseUrl = 'https://recover-same.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'rec-same-alice',
      'alice',
      { latency: 15 }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'rec-same-bob',
      'bob',
      { latency: 15 }
    );

    const created = await alice.sdk.createRoom({
      name: 'Reconnect Same Broadcaster',
      visibility: 'public',
      persistenceMode: 'persisted',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const aliceState = aliceRoom.defineState(roomDefaults);
    const bobState = bobRoom.defineState(roomDefaults);
    await Promise.all([aliceState.ready, bobState.ready]);
    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);

    expect(aliceRoom.isBroadcaster).toBe(true);
    expect(bobRoom.broadcasterClientId).toBe(aliceRoom.clientId);

    const bobEvents: RoomConnectionEvent[] = [];
    let cachedOrderedPromise: Promise<void> | null = null;
    let cachedEventualPromise: Promise<void> | null = null;
    const bobRecovered = new Promise<void>((resolve) => {
      bobRoom.onConnectionChange((ev) => {
        bobEvents.push(ev);
        if (ev.status === 'reconnecting' && !cachedOrderedPromise) {
          // Mutate ordered & eventual state WHILE reconnecting; both must be cached & flushed!
          cachedOrderedPromise = bobState.ordered.log.push('sent-while-reconnecting');
          cachedEventualPromise = bobState.topic.set('topic-while-reconnecting');
        }
        if (ev.status === 'connected' && bobEvents.length >= 2) {
          resolve();
        }
      });
    });

    // Drop the established mesh WebRTC connection between Bob and broadcaster Alice.
    const dropped = world.dropWebRTC(
      bob.netClient,
      alice.netClient,
      'failed',
      'data'
    );
    expect(dropped).toBe(1);

    await bobRecovered;
    expect(cachedOrderedPromise).not.toBeNull();
    await cachedOrderedPromise;
    await cachedEventualPromise;
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);

    // Verify reconnect event sequence for game UI indicator.
    expect(bobEvents[0]).toMatchObject({
      status: 'reconnecting',
      reason: 'broadcaster-mesh-lost',
      attempt: 1,
    });
    expect(bobEvents[bobEvents.length - 1]).toMatchObject({
      status: 'connected',
      broadcasterClientId: aliceRoom.clientId,
      attempt: 0,
    });
    expect(bobRoom.isReconnecting).toBe(false);
    expect(bobRoom.connectionStatus).toBe('connected');

    // Same broadcaster remained nominated, mesh is healthy again, and cached writes converged!
    expect(bobRoom.broadcasterClientId).toBe(aliceRoom.clientId);
    expect(bobRoom.mesh.isPeerReady(aliceRoom.clientId)).toBe(true);
    expect(aliceState.log.get()).toEqual(['sent-while-reconnecting']);
    expect(bobState.log.get()).toEqual(['sent-while-reconnecting']);
    expect(aliceState.topic.get()).toBe('topic-while-reconnecting');
    expect(bobState.topic.get()).toBe('topic-while-reconnecting');

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('becomes the new broadcaster when the previous broadcaster leaves and flushes cached changes', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
    });
    const address = await server.listen();
    const baseUrl = 'https://recover-become.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'rec-become-alice',
      'alice',
      { latency: 10, broadcasterOnlyWs: true }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'rec-become-bob',
      'bob',
      { latency: 10, broadcasterOnlyWs: true }
    );

    const created = await alice.sdk.createRoom({
      name: 'Become Broadcaster Room',
      visibility: 'public',
      persistenceMode: 'persisted',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const aliceState = aliceRoom.defineState(roomDefaults);
    const bobState = bobRoom.defineState(roomDefaults);
    await Promise.all([aliceState.ready, bobState.ready]);
    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);

    expect(aliceRoom.isBroadcaster).toBe(true);
    expect(bobRoom.isServerWsConnected).toBe(false);

    const bobEvents: RoomConnectionEvent[] = [];
    let cachedOp: Promise<void> | null = null;
    const bobRecovered = new Promise<void>((resolve) => {
      bobRoom.onConnectionChange((ev) => {
        bobEvents.push(ev);
        if (ev.status === 'reconnecting' && !cachedOp) {
          cachedOp = bobState.ordered.log.push('cached-before-promotion');
        }
        if (ev.status === 'connected' && bobEvents.length >= 2) {
          resolve();
        }
      });
    });

    // Broadcaster Alice leaves -> Bob loses WebRTC link, checks WS, becomes broadcaster at epoch 2!
    await aliceRoom.leave();
    await bobRecovered;
    expect(cachedOp).not.toBeNull();
    await cachedOp;
    await bobState.flush();

    expect(bobEvents[0]).toMatchObject({
      status: 'reconnecting',
      reason: 'broadcaster-mesh-lost',
    });
    expect(bobEvents[bobEvents.length - 1]).toMatchObject({
      status: 'connected',
      broadcasterClientId: bobRoom.clientId,
      epoch: 2,
      attempt: 0,
    });
    expect(bobRoom.isBroadcaster).toBe(true);
    expect(bobRoom.epoch).toBe(2);
    expect(bobState.log.get()).toEqual(['cached-before-promotion']);

    // Verify the cached ordered op was actually persisted to PostgreSQL under the new epoch!
    const lateJoiner = await createPlayer(
      world,
      address,
      baseUrl,
      'rec-become-cathy',
      'cathy',
      { latency: 10 }
    );
    const cathyRoom = await lateJoiner.sdk.joinRoom({ roomId: created.id });
    const cathyState = cathyRoom.defineState(roomDefaults);
    await cathyState.ready;
    expect(cathyState.log.get()).toEqual(['cached-before-promotion']);

    await Promise.all([bobRoom.leave(), cathyRoom.leave()]);
    await server.close();
  });

  test('connects to a newly elected broadcaster when the previous broadcaster leaves and flushes cached writes', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
    });
    const address = await server.listen();
    const baseUrl = 'https://recover-newbc.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'rec-newbc-alice',
      'alice',
      { latency: 5, broadcasterOnlyWs: true }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'rec-newbc-bob',
      'bob',
      { latency: 5, broadcasterOnlyWs: true }
    );
    // Higher latency for Cathy so Bob wins broadcaster election first over WS.
    const cathy = await createPlayer(
      world,
      address,
      baseUrl,
      'rec-newbc-cathy',
      'cathy',
      { latency: 40, broadcasterOnlyWs: true }
    );

    const created = await alice.sdk.createRoom({
      name: 'New Broadcaster Room',
      visibility: 'public',
      persistenceMode: 'persisted',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const cathyRoom = await cathy.sdk.joinRoom({ roomId: created.id });
    const aliceState = aliceRoom.defineState(roomDefaults);
    const bobState = bobRoom.defineState(roomDefaults);
    const cathyState = cathyRoom.defineState(roomDefaults);
    await Promise.all([aliceState.ready, bobState.ready, cathyState.ready]);

    const ids = [aliceRoom.clientId, bobRoom.clientId, cathyRoom.clientId];
    await Promise.all([
      aliceRoom.waitForMesh(ids),
      bobRoom.waitForMesh(ids),
      cathyRoom.waitForMesh(ids),
    ]);

    const cathyEvents: RoomConnectionEvent[] = [];
    let cathyCachedOrdered: Promise<void> | null = null;
    let cathyCachedEventual: Promise<void> | null = null;
    const cathyRecovered = new Promise<void>((resolve) => {
      cathyRoom.onConnectionChange((ev) => {
        cathyEvents.push(ev);
        if (ev.status === 'reconnecting' && !cathyCachedOrdered) {
          cathyCachedOrdered = cathyState.ordered.log.push('from-cathy-cached');
          cathyCachedEventual = cathyState.votes.at('next').add(1);
        }
        if (ev.status === 'connected' && cathyEvents.length >= 2) {
          resolve();
        }
      });
    });

    await aliceRoom.leave();
    await cathyRecovered;
    expect(cathyCachedOrdered).not.toBeNull();
    await cathyCachedOrdered;
    await cathyCachedEventual;
    await clock.advanceUntilIdle();
    await Promise.all([bobState.flush(), cathyState.flush()]);

    expect(bobRoom.isBroadcaster).toBe(true);
    expect(cathyRoom.broadcasterClientId).toBe(bobRoom.clientId);
    expect(cathyRoom.epoch).toBe(2);
    expect(cathyEvents[0].status).toBe('reconnecting');
    expect(cathyEvents[cathyEvents.length - 1]).toMatchObject({
      status: 'connected',
      broadcasterClientId: bobRoom.clientId,
      epoch: 2,
    });
    expect(bobState.log.get()).toEqual(['from-cathy-cached']);
    expect(cathyState.log.get()).toEqual(['from-cathy-cached']);
    expect(bobState.votes.get()).toEqual({ next: 1 });

    await Promise.all([bobRoom.leave(), cathyRoom.leave()]);
    await server.close();
  });

  test('recovers when voice WebRTC to the broadcaster fails, checks via WS, reconnects voice, and flushes cached changes', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
    });
    const address = await server.listen();
    const baseUrl = 'https://recover-voice.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'rec-voice-alice',
      'alice',
      { latency: 15 }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'rec-voice-bob',
      'bob',
      { latency: 15 }
    );

    const created = await alice.sdk.createRoom({
      name: 'Voice Recovery Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const aliceState = aliceRoom.defineState(roomDefaults);
    const bobState = bobRoom.defineState(roomDefaults);
    await Promise.all([aliceState.ready, bobState.ready]);
    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);

    await Promise.all([
      aliceRoom.voice.connect({ mode: 'open', vadAutoPoll: false }),
      bobRoom.voice.connect({ mode: 'open', vadAutoPoll: false }),
    ]);
    await Promise.all([
      aliceRoom.voice.waitForVoicePeers([bobRoom.clientId]),
      bobRoom.voice.waitForVoicePeers([aliceRoom.clientId]),
    ]);

    expect(bobRoom.voice.getPeerAudioState(aliceRoom.clientId).connected).toBe(
      true
    );

    let reattachedTracks = 0;
    bobRoom.voice.on('peertrack', (id) => {
      if (id === aliceRoom.clientId) reattachedTracks++;
    });

    const bobEvents: RoomConnectionEvent[] = [];
    let cachedWrite: Promise<void> | null = null;
    const bobRecovered = new Promise<void>((resolve) => {
      bobRoom.onConnectionChange((ev) => {
        bobEvents.push(ev);
        if (ev.status === 'reconnecting' && !cachedWrite) {
          cachedWrite = bobState.ordered.log.push('during-voice-recovery');
        }
        if (ev.status === 'connected' && bobEvents.length >= 2) {
          resolve();
        }
      });
    });

    // Drop ONLY the voice/media WebRTC connection between Bob and broadcaster Alice.
    const droppedMedia = world.dropWebRTC(
      bob.netClient,
      alice.netClient,
      'failed',
      'media'
    );
    expect(droppedMedia).toBe(1);

    await bobRecovered;
    expect(cachedWrite).not.toBeNull();
    await cachedWrite;
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);

    expect(bobEvents[0]).toMatchObject({
      status: 'reconnecting',
      reason: 'broadcaster-voice-lost',
      attempt: 1,
    });
    expect(bobEvents[bobEvents.length - 1]).toMatchObject({
      status: 'connected',
      broadcasterClientId: aliceRoom.clientId,
      attempt: 0,
    });
    expect(bobRoom.voice.getPeerAudioState(aliceRoom.clientId).connected).toBe(
      true
    );
    expect(
      aliceRoom.voice.getPeerAudioState(bobRoom.clientId).connected
    ).toBe(true);
    expect(reattachedTracks).toBeGreaterThanOrEqual(1);
    expect(aliceState.log.get()).toEqual(['during-voice-recovery']);
    expect(bobState.log.get()).toEqual(['during-voice-recovery']);

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('retries voice recovery with ClockAPI backoff across transient failures and reconnects both mesh and voice', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
    });
    const address = await server.listen();
    const baseUrl = 'https://recover-retry.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'rec-retry-alice',
      'alice',
      { latency: 10 }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'rec-retry-bob',
      'bob',
      { latency: 10, reconnectBaseDelayMs: 200, maxReconnectAttempts: 4 }
    );

    const created = await alice.sdk.createRoom({
      name: 'Retry Recovery Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const aliceState = aliceRoom.defineState(roomDefaults);
    const bobState = bobRoom.defineState(roomDefaults);
    await Promise.all([aliceState.ready, bobState.ready]);
    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);

    await Promise.all([
      aliceRoom.voice.connect({ mode: 'open', vadAutoPoll: false }),
      bobRoom.voice.connect({ mode: 'open', vadAutoPoll: false }),
    ]);
    await Promise.all([
      aliceRoom.voice.waitForVoicePeers([bobRoom.clientId]),
      bobRoom.voice.waitForVoicePeers([aliceRoom.clientId]),
    ]);

    const events: RoomConnectionEvent[] = [];
    let cachedWrite: Promise<void> | null = null;
    const recovered = new Promise<void>((resolve) => {
      bobRoom.onConnectionChange((ev) => {
        events.push(ev);
        if (ev.status === 'reconnecting' && ev.attempt === 1) {
          cachedWrite = bobState.ordered.log.push('survived-retry');
        }
        // Unblock WebRTC when attempt 2 begins so attempt 1 fails & attempt 2 succeeds.
        if (ev.status === 'reconnecting' && ev.attempt === 2) {
          world.blockWebRTC(bob.netClient, alice.netClient, false);
        }
        if (ev.status === 'connected' && events.length >= 3) {
          resolve();
        }
      });
    });

    // Block WebRTC transiently, then drop BOTH mesh & voice connections.
    world.blockWebRTC(bob.netClient, alice.netClient, true);
    const droppedAll = world.dropWebRTC(
      bob.netClient,
      alice.netClient,
      'failed',
      'all'
    );
    expect(droppedAll).toBe(2);

    await recovered;
    expect(cachedWrite).not.toBeNull();
    await cachedWrite;
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);

    expect(events.map((e) => `${e.status}:${e.attempt}`)).toEqual([
      'reconnecting:1',
      'reconnecting:2',
      'connected:0',
    ]);
    expect(bobRoom.mesh.isPeerReady(aliceRoom.clientId)).toBe(true);
    expect(bobRoom.voice.getPeerAudioState(aliceRoom.clientId).connected).toBe(
      true
    );
    expect(aliceState.log.get()).toEqual(['survived-retry']);
    expect(bobState.log.get()).toEqual(['survived-retry']);

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('bounds half-open dead WebSocket recovery with step timeout, force-closes stale socket, reconnects cleanly, and logs by verbosity', async () => {
    const world = new MockEnvironment(clock);
    const timerClock = new MockClock({ autoAdvance: false });
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });

    const address = await server.listen();
    const baseUrl = 'https://recover-timeout.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'rec-to-alice',
      'alice',
      { latency: 10 }
    );

    // Create Bob with a wrapped WebSocket so we can simulate a half-open dead WS
    // (readyState === 1 but silently blackholing sent frames) on the first socket only.
    const uiBob = world.createClient({ latency: 10 });
    const netBob = world.createClient({ latency: 10 });
    const keys = await generateUserKeyPair();
    const form = new FormData();
    form.set('username', 'rec-to-bob');
    form.set('password', 'pw123456');
    form.set('alias', 'bob');
    form.set('algorithm', keys.algorithm);
    form.set('publicKeyJwk', JSON.stringify(keys.publicKeyJwk));
    form.set('privateKeyJwk', JSON.stringify(keys.privateKeyJwk));
    expect(
      (
        await uiBob.fetch(`${address}/api/register`, {
          method: 'POST',
          body: form,
        })
      ).status
    ).toBe(200);

    let blackholeFirstSocket = false;
    let socketCount = 0;
    const BaseWs = netBob.WebSocket;
    class FlakyWs extends BaseWs {
      #index: number;
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols);
        this.#index = ++socketCount;
      }
      override send(data: string | Buffer): void {
        if (this.#index === 1 && blackholeFirstSocket) {
          // Simulate half-open TCP socket: send() succeeds locally but server never receives it.
          return;
        }
        super.send(data);
      }
    }

    const debugLogs: { level: string; args: unknown[] }[] = [];
    const warnOnlyLogs: { level: string; args: unknown[] }[] = [];
    const debugLogger = createLogger('debug', 'LobbyTest', {
      error: (...args) => debugLogs.push({ level: 'error', args }),
      warn: (...args) => debugLogs.push({ level: 'warn', args }),
      info: (...args) => debugLogs.push({ level: 'info', args }),
      debug: (...args) => debugLogs.push({ level: 'debug', args }),
    });
    const warnLogger = createLogger('warn', 'LobbyWarn', {
      error: (...args) => warnOnlyLogs.push({ level: 'error', args }),
      warn: (...args) => warnOnlyLogs.push({ level: 'warn', args }),
      info: (...args) => warnOnlyLogs.push({ level: 'info', args }),
      debug: (...args) => warnOnlyLogs.push({ level: 'debug', args }),
    });
    warnLogger.debug('should-be-filtered');
    warnLogger.info('should-be-filtered');
    warnLogger.warn('should-be-kept');
    expect(warnOnlyLogs.map((l) => l.level)).toEqual(['warn']);

    const bobSdk = new LobbyClient({
      serverUrl: address,
      fetch: netBob.fetch.bind(netBob),
      WebSocket: FlakyWs,
      RTCPeerConnection: netBob.RTCPeerConnection,
      clock: timerClock.api(),
      reconnectBaseDelayMs: 100,
      reconnectStepTimeoutMs: 500,
      maxReconnectAttempts: 4,
      logger: debugLogger,
    });
    const redirectUri = `${baseUrl}/cb`;
    const authReq = await bobSdk.buildAuthorizeUrl({
      redirectUri,
      scopes: ['profile', 'rooms'],
    });
    const params = new URL(
      authReq.url.replace('/#authorize?', '/authorize?')
    ).searchParams;
    const approveResp = await uiBob.fetch(`${address}/api/auth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uri: redirectUri,
        scope: 'profile rooms',
        state: authReq.state,
        code_challenge: params.get('code_challenge'),
        code_challenge_method: 'S256',
      }),
    });
    const { code } = (await approveResp.json()) as { code: string };
    await bobSdk.exchangeAuthCode({
      code,
      redirectUri,
      codeVerifier: authReq.codeVerifier,
    });

    const created = await alice.sdk.createRoom({
      name: 'Half-Open WS Timeout Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bobSdk.joinRoom({ roomId: created.id });
    const aliceState = aliceRoom.defineState(roomDefaults);
    const bobState = bobRoom.defineState(roomDefaults);
    await Promise.all([aliceState.ready, bobState.ready]);
    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);

    const events: RoomConnectionEvent[] = [];
    let cachedWrite: Promise<void> | null = null;
    const recovered = new Promise<void>((resolve) => {
      bobRoom.onConnectionChange((ev) => {
        events.push(ev);
        if (ev.status === 'reconnecting' && ev.attempt === 1) {
          cachedWrite = bobState.ordered.log.push('recovered-from-half-open-ws');
        }
        if (ev.status === 'connected' && events.length >= 2) {
          resolve();
        }
      });
    });

    // Blackhole Bob's first WS (half-open dead socket!) AND drop Bob's WebRTC link to Alice.
    blackholeFirstSocket = true;
    world.dropWebRTC(netBob, alice.netClient, 'failed', 'data');
    await clock.advanceUntilIdle();

    // Attempt 1 is waiting on dead socket #1; advancing 499ms does NOT time out yet.
    await timerClock.advanceBy(499);
    expect(events.map((e) => `${e.status}:${e.attempt}`)).toEqual([
      'reconnecting:1',
    ]);
    expect(socketCount).toBe(1);

    // At 500ms the step timeout fires, force-closes dead socket #1, and schedules 100ms backoff.
    await timerClock.advanceBy(1);
    await clock.advanceUntilIdle();
    await timerClock.advanceBy(100);

    // Attempt 2 opens fresh socket #2, completes room.join + WebRTC reconnect, and flushes cached writes!
    await recovered;
    expect(cachedWrite).not.toBeNull();
    await cachedWrite;
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);

    expect(socketCount).toBe(2);
    expect(events.map((e) => `${e.status}:${e.attempt}`)).toEqual([
      'reconnecting:1',
      'reconnecting:2',
      'connected:0',
    ]);
    expect(aliceState.log.get()).toEqual(['recovered-from-half-open-ws']);
    expect(bobState.log.get()).toEqual(['recovered-from-half-open-ws']);
    expect(
      debugLogs.some(
        (entry) =>
          entry.level === 'warn' &&
          String(entry.args[1]).includes('room.join failed during recovery')
      )
    ).toBe(true);

    // Also verify createLogger supports 'silent' cleanly.
    const silentLevels: LogLevel[] = ['silent'];
    const silentSink: unknown[] = [];
    const silentLogger = createLogger(silentLevels[0], 'Silent', {
      error: (a) => silentSink.push(a),
      warn: (a) => silentSink.push(a),
    });
    silentLogger.error('nope');
    silentLogger.warn('nope');
    expect(silentSink).toEqual([]);

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('WS keepalive detects a dead half-open WebSocket proactively and recovers deterministically', async () => {
    const world = new MockEnvironment(clock);
    const timerClock = new MockClock({ autoAdvance: false });
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });

    const address = await server.listen();

    const uiBob = world.createClient({ latency: 5 });
    const netBob = world.createClient({ latency: 5 });
    const keys = await generateUserKeyPair();
    const form = new FormData();
    form.set('username', 'rec-ka-bob');
    form.set('password', 'pw123456');
    form.set('alias', 'bob');
    form.set('algorithm', keys.algorithm);
    form.set('publicKeyJwk', JSON.stringify(keys.publicKeyJwk));
    form.set('privateKeyJwk', JSON.stringify(keys.privateKeyJwk));
    expect(
      (
        await uiBob.fetch(`${address}/api/register`, {
          method: 'POST',
          body: form,
        })
      ).status
    ).toBe(200);

    let blackholeFirstSocket = false;
    let socketCount = 0;
    const BaseWs = netBob.WebSocket;
    class KeepaliveWs extends BaseWs {
      #index: number;
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols);
        this.#index = ++socketCount;
      }
      override send(data: string | Buffer): void {
        if (this.#index === 1 && blackholeFirstSocket) {
          return;
        }
        super.send(data);
      }
    }

    let resolveHealthyPong!: () => void;
    const healthyPong = new Promise<void>((resolve) => {
      resolveHealthyPong = resolve;
    });
    const kaLogger = createLogger('debug', 'KeepaliveTest', {
      error: () => {},
      warn: () => {},
      info: () => {},
      debug: (...args) => {
        if (String(args[1]).includes('ws keepalive pong')) {
          resolveHealthyPong();
        }
      },
    });

    const bobSdk = new LobbyClient({
      serverUrl: address,
      fetch: netBob.fetch.bind(netBob),
      WebSocket: KeepaliveWs,
      RTCPeerConnection: netBob.RTCPeerConnection,
      clock: timerClock.api(),
      wsKeepaliveIntervalMs: 4_000,
      reconnectBaseDelayMs: 100,
      reconnectStepTimeoutMs: 1_000,
      maxReconnectAttempts: 3,
      logger: kaLogger,
    });

    const redirectUri = 'https://recover-ka.example/cb';
    const authReq = await bobSdk.buildAuthorizeUrl({
      redirectUri,
      scopes: ['profile', 'rooms'],
    });
    const params = new URL(
      authReq.url.replace('/#authorize?', '/authorize?')
    ).searchParams;
    const approveResp = await uiBob.fetch(`${address}/api/auth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uri: redirectUri,
        scope: 'profile rooms',
        state: authReq.state,
        code_challenge: params.get('code_challenge'),
        code_challenge_method: 'S256',
      }),
    });
    const { code } = (await approveResp.json()) as { code: string };
    await bobSdk.exchangeAuthCode({
      code,
      redirectUri,
      codeVerifier: authReq.codeVerifier,
    });

    const created = await bobSdk.createRoom({
      name: 'Keepalive Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const bobRoom = await bobSdk.joinRoom({ roomId: created.id });
    expect(socketCount).toBe(1);

    const events: RoomConnectionEvent[] = [];
    bobRoom.onConnectionChange((ev) => events.push(ev));

    // Healthy keepalive ping at t+4s succeeds with no reconnect.
    await timerClock.advanceBy(4_000);
    await healthyPong;
    expect(socketCount).toBe(1);
    expect(events).toEqual([]);

    // Now blackhole socket #1 -> next keepalive ping at t+8s times out after 2s,
    // closes dead socket #1, and automatically reconnects onto socket #2!
    blackholeFirstSocket = true;
    const reconnected = new Promise<void>((resolve) => {
      bobRoom.onConnectionChange((ev) => {
        if (ev.status === 'connected') resolve();
      });
    });

    await timerClock.advanceBy(4_000); // fires keepalive ping
    await timerClock.advanceBy(2_000); // fires pong timeout -> closes socket #1 -> opens socket #2
    await reconnected;

    expect(socketCount).toBe(2);
    expect(events.map((e) => e.status)).toEqual(['reconnecting', 'connected']);
    expect(bobRoom.isServerWsConnected).toBe(true);
    expect(bobRoom.connectionStatus).toBe('connected');

    await bobRoom.leave();
    await server.close();
  });

  test('queues and delivers non-transient ordered messages when a WebRTC data channel throws on send()', async () => {
    await clock.advanceBy(61 * 60 * 1000);
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
    });
    const address = await server.listen();
    const baseUrl = 'https://send-failure-recovery.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'sendfail-alice',
      'Alice',
      { latency: 10 }
    );

    // Wrap Bob's RTCPeerConnection so we can fault the first 'ordered' channel's send().
    const uiBob = world.createClient();
    const netBob = world.createClient({ latency: 10 });
    const keys = await generateUserKeyPair();
    const form = new FormData();
    form.set('username', 'sendfail-bob');
    form.set('password', 'pw123456');
    form.set('alias', 'Bob');
    form.set('algorithm', keys.algorithm);
    form.set('publicKeyJwk', JSON.stringify(keys.publicKeyJwk));
    form.set('privateKeyJwk', JSON.stringify(keys.privateKeyJwk));
    expect(
      (await uiBob.fetch(`${address}/api/register`, { method: 'POST', body: form }))
        .status
    ).toBe(200);

    let failNextOrderedSend = false;
    const OrigPC = netBob.RTCPeerConnection;
    const wrapChannel = (dc: RTCDataChannelInterface) => {
      if (dc.label !== 'ordered') return dc;
      const origSend = dc.send.bind(dc);
      dc.send = ((data: string | Buffer) => {
        if (failNextOrderedSend) {
          failNextOrderedSend = false;
          throw new Error('Simulated abrupt data channel send failure');
        }
        origSend(data);
      }) as typeof dc.send;
      return dc;
    };
    const FaultyPC = function (
      this: unknown,
      config?: RTCConfiguration
    ) {
      const pc = new OrigPC(config);
      const origCreateDC = pc.createDataChannel.bind(pc);
      pc.createDataChannel = ((label: string, init?: RTCDataChannelInit) =>
        wrapChannel(origCreateDC(label, init))) as typeof pc.createDataChannel;
      const origAddListener = pc.addEventListener.bind(pc);
      pc.addEventListener = ((
        type: string,
        cb: (ev: unknown) => void,
        opts?: unknown
      ) => {
        if (type === 'datachannel') {
          origAddListener(
            'datachannel',
            (ev: RTCDataChannelEvent) => {
              wrapChannel(ev.channel as unknown as RTCDataChannelInterface);
              cb(ev);
            },
            opts as boolean | EventListenerOptions | undefined
          );
          return;
        }
        origAddListener(
          type as 'connectionstatechange',
          cb as (ev: Event) => void,
          opts as boolean | EventListenerOptions | undefined
        );
      }) as typeof pc.addEventListener;
      return pc;
    } as unknown as typeof OrigPC;

    const bobSdk = new LobbyClient({
      serverUrl: address,
      fetch: netBob.fetch.bind(netBob),
      WebSocket: netBob.WebSocket,
      RTCPeerConnection: FaultyPC,
      clock: world.clock.api(),
      reconnectBaseDelayMs: 50,
      maxReconnectAttempts: 5,
    });
    const redirectUri = `${baseUrl}/cb`;
    const authReq = await bobSdk.buildAuthorizeUrl({
      redirectUri,
      scopes: ['profile', 'rooms'],
    });
    const params = new URL(
      authReq.url.replace('/#authorize?', '/authorize?')
    ).searchParams;
    const approveResp = await uiBob.fetch(`${address}/api/auth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uri: redirectUri,
        scope: 'profile rooms',
        state: authReq.state,
        code_challenge: params.get('code_challenge'),
        code_challenge_method: 'S256',
      }),
    });
    const { code } = (await approveResp.json()) as { code: string };
    await bobSdk.exchangeAuthCode({
      code,
      redirectUri,
      codeVerifier: authReq.codeVerifier,
    });

    const created = await alice.sdk.createRoom({
      name: 'Reliable Delivery Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bobSdk.joinRoom({ roomId: created.id });
    const ids = [aliceRoom.clientId, bobRoom.clientId];
    await Promise.all([
      aliceRoom.waitForMesh(ids),
      bobRoom.waitForMesh(ids),
    ]);

    const receivedOnAlice: unknown[] = [];
    const gotMessage = new Promise<void>((resolve) => {
      aliceRoom.mesh.onMessage((_from, channel, data) => {
        if (
          channel === 'ordered' &&
          data &&
          typeof data === 'object' &&
          'criticalMove' in data
        ) {
          receivedOnAlice.push(data);
          resolve();
        }
      });
    });

    // Trigger a send() failure on Bob's ordered channel -> PeerMesh must NOT drop
    // the message, must trigger recovery, and must deliver it once reconnected!
    failNextOrderedSend = true;
    bobRoom.mesh.sendTo(aliceRoom.clientId, 'ordered', { criticalMove: 77 });
    await gotMessage;

    expect(receivedOnAlice).toEqual([{ criticalMove: 77 }]);

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('unblocks waitForMesh, waitForBroadcaster, and state.ready if original broadcaster leaves before WebRTC connects', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
    });
    const address = await server.listen();
    const baseUrl = 'https://recover-join-bc.example';

    // Blackhole Alice's outbound WebRTC signaling so Bob stays stuck connecting to Alice.
    const uiAlice = world.createClient();
    const netAlice = world.createClient({ latency: 10 });
    const keysAlice = await generateUserKeyPair();
    const fdAlice = new FormData();
    fdAlice.set('username', 'joinbc-alice');
    fdAlice.set('password', 'supersecret');
    fdAlice.set('alias', 'Alice');
    fdAlice.set('algorithm', keysAlice.algorithm);
    fdAlice.set('publicKeyJwk', JSON.stringify(keysAlice.publicKeyJwk));
    fdAlice.set('privateKeyJwk', JSON.stringify(keysAlice.privateKeyJwk));
    expect(
      (await uiAlice.fetch(`${address}/api/register`, { method: 'POST', body: fdAlice })).status
    ).toBe(200);

    const OrigAliceWS = netAlice.WebSocket;
    const SilentSignalingWS = function (
      this: unknown,
      url: string,
      protocols?: string | string[]
    ) {
      const ws = new OrigAliceWS(url, protocols);
      const origSend = ws.send.bind(ws);
      ws.send = (raw: string | Buffer) => {
        if (typeof raw === 'string') {
          const msg = JSON.parse(raw) as { type?: string };
          if (
            msg.type === 'signal.offer' ||
            msg.type === 'signal.answer' ||
            msg.type === 'signal.ice'
          ) {
            return;
          }
        }
        origSend(raw);
      };
      return ws;
    } as unknown as typeof OrigAliceWS;

    const aliceSdk = new LobbyClient({
      serverUrl: address,
      fetch: netAlice.fetch.bind(netAlice),
      WebSocket: SilentSignalingWS,
      RTCPeerConnection: netAlice.RTCPeerConnection,
      clock: world.clock.api(),
    });
    const aliceRedirect = `${baseUrl}/cb`;
    const aliceAuth = await aliceSdk.buildAuthorizeUrl({
      redirectUri: aliceRedirect,
      scopes: ['profile', 'rooms'],
    });
    const aliceParams = new URL(
      aliceAuth.url.replace('/#authorize?', '/authorize?')
    ).searchParams;
    const aliceApprove = await uiAlice.fetch(`${address}/api/auth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uri: aliceRedirect,
        scope: 'profile rooms',
        state: aliceAuth.state,
        code_challenge: aliceParams.get('code_challenge'),
        code_challenge_method: 'S256',
      }),
    });
    const { code: aliceCode } = (await aliceApprove.json()) as { code: string };
    await aliceSdk.exchangeAuthCode({
      code: aliceCode,
      redirectUri: aliceRedirect,
      codeVerifier: aliceAuth.codeVerifier,
    });

    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'joinbc-bob',
      'Bob',
      { latency: 10 }
    );

    const created = await aliceSdk.createRoom({
      name: 'Mid-Connect Failover Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });

    const aliceRoom = await aliceSdk.joinRoom({ roomId: created.id });
    expect(aliceRoom.isBroadcaster).toBe(true);

    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    expect(bobRoom.isBroadcaster).toBe(false);
    expect(bobRoom.broadcasterClientId).toBe(aliceRoom.clientId);

    const broadcasterEvents: Array<{ id: string | null; epoch: number }> = [];
    bobRoom.onBroadcasterChange((id, epoch) => {
      broadcasterEvents.push({ id, epoch });
    });

    let meshResolved = false;
    let broadcasterResolved = false;
    let stateReadyResolved = false;

    const meshWait = bobRoom.waitForMesh([aliceRoom.clientId]).then(() => {
      meshResolved = true;
    });
    const bcWait = bobRoom.waitForBroadcaster().then(() => {
      broadcasterResolved = true;
    });
    const readyWait = bobRoom.state.ready.then(() => {
      stateReadyResolved = true;
    });

    await clock.advanceUntilIdle();
    // While Alice is still in the room without answering WebRTC, Bob is still connecting.
    expect(meshResolved).toBe(false);
    expect(broadcasterResolved).toBe(false);
    expect(stateReadyResolved).toBe(false);

    // Original broadcaster leaves mid-connect -> Bob becomes broadcaster and ALL waiters unblock!
    await aliceRoom.leave();
    await Promise.all([meshWait, bcWait, readyWait]);

    expect(meshResolved).toBe(true);
    expect(broadcasterResolved).toBe(true);
    expect(stateReadyResolved).toBe(true);
    expect(bobRoom.isBroadcaster).toBe(true);
    expect(bobRoom.broadcasterClientId).toBe(bobRoom.clientId);
    expect(broadcasterEvents).toContainEqual({
      id: bobRoom.clientId,
      epoch: 2,
    });

    // Bob can immediately write ordered state as the newly promoted broadcaster.
    await bobRoom.state.ordered.phase.set('active');
    expect(bobRoom.state.phase.get()).toBe('active');

    await bobRoom.leave();
    await server.close();
  });
});
