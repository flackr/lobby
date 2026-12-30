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
  type RoomStateDivergedEvent,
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
    reconnectMaxDelayMs?: number;
    maxReconnectAttempts?: number;
    maxUnpersistedEvents?: number;
    snapshotEventThreshold?: number;
    broadcasterConnectWatchdogMs?: number;
    backgroundHandoffDelayMs?: number;
    isDocumentHidden?: () => boolean;
    onVisibilityChange?: (callback: () => void) => () => void;
    clock?: MockClock;
    wrapWebSocket?: (
      BaseWs: new (
        url: string,
        protocols?: string | string[]
      ) => import('../../src/common/interfaces.ts').WebSocketInterface
    ) => new (
      url: string,
      protocols?: string | string[]
    ) => import('../../src/common/interfaces.ts').WebSocketInterface;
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

  const WebSocketCtor = options.wrapWebSocket
    ? options.wrapWebSocket(netClient.WebSocket)
    : netClient.WebSocket;

  const sdk = new LobbyClient({
    serverUrl: address,
    fetch: netClient.fetch.bind(netClient),
    WebSocket: WebSocketCtor,
    RTCPeerConnection: netClient.RTCPeerConnection,
    clock: (options.clock ?? world.clock).api(),
    broadcasterOnlyWs: options.broadcasterOnlyWs,
    reconnectBaseDelayMs: options.reconnectBaseDelayMs ?? 100,
    reconnectMaxDelayMs: options.reconnectMaxDelayMs,
    maxReconnectAttempts: options.maxReconnectAttempts ?? 5,
    maxUnpersistedEvents: options.maxUnpersistedEvents,
    snapshotEventThreshold: options.snapshotEventThreshold,
    broadcasterConnectWatchdogMs: options.broadcasterConnectWatchdogMs,
    backgroundHandoffDelayMs: options.backgroundHandoffDelayMs,
    isDocumentHidden: options.isDocumentHidden,
    onVisibilityChange: options.onVisibilityChange,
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

  test('broadcaster buffers P2P ordered events while Lobby server is down and syncs them back on server restart', async () => {
    const world = new MockEnvironment(clock);
    const timerClock = new MockClock({ autoAdvance: false });
    const serverOpts = {
      defaultBaseUrlApproval: 'persisted' as const,
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    };
    const { server } = createLobbyServer(world, serverOpts);
    const address = await server.listen();
    const baseUrl = 'https://recover-restart.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'restart-alice',
      'alice',
      {
        latency: 10,
        clock: timerClock,
        reconnectBaseDelayMs: 1_000,
        maxReconnectAttempts: 6,
      }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'restart-bob',
      'bob',
      {
        latency: 10,
        clock: timerClock,
        reconnectBaseDelayMs: 2_000,
        maxReconnectAttempts: 6,
      }
    );

    const created = await alice.sdk.createRoom({
      name: 'Server Restart Room',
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

    await aliceState.ordered.log.push('before-outage');
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);
    expect(aliceState.persistedSeq).toBe(1);
    expect(bobState.persistedSeq).toBe(1);

    // Shut down the Lobby server completely while P2P mesh stays alive.
    await server.close();
    await clock.advanceUntilIdle();
    expect(aliceRoom.isServerWsConnected).toBe(false);
    expect(bobRoom.isServerWsConnected).toBe(false);
    expect(aliceRoom.mesh.isPeerReady(bobRoom.clientId)).toBe(true);

    // Players keep playing over P2P while Lobby is down!
    let aliceOfflinePersisted = false;
    let bobOfflinePersisted = false;
    const pAlice = aliceState.ordered.log.push('alice-offline').then(() => {
      aliceOfflinePersisted = true;
    });
    await aliceState.flush();
    await clock.advanceUntilIdle();
    const pBob = bobState.ordered.log.push('bob-offline').then(() => {
      bobOfflinePersisted = true;
    });
    await bobState.topic.set('offline-topic');
    await Promise.all([aliceState.flush(), bobState.flush()]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);

    // Both peers immediately see the P2P ordered & eventual updates locally,
    // while persistence promises wait for the server to return.
    expect(aliceState.log.get()).toEqual([
      'before-outage',
      'alice-offline',
      'bob-offline',
    ]);
    expect(bobState.log.get()).toEqual([
      'before-outage',
      'alice-offline',
      'bob-offline',
    ]);
    expect(aliceState.topic.get()).toBe('offline-topic');
    expect(aliceState.lastSeq).toBe(3);
    expect(aliceState.persistedSeq).toBe(1);
    expect(aliceOfflinePersisted).toBe(false);
    expect(bobOfflinePersisted).toBe(false);

    // Bring a brand new Lobby server instance up backed by the same DB.
    const { server: server2 } = createLobbyServer(world, serverOpts);
    await server2.listen();

    const aliceReconnected = new Promise<void>((resolve) => {
      aliceRoom.onConnectionChange((ev) => {
        if (ev.status === 'connected') resolve();
      });
    });
    const bobReconnected = new Promise<void>((resolve) => {
      bobRoom.onConnectionChange((ev) => {
        if (ev.status === 'connected') resolve();
      });
    });

    // Advance reconnect timers so Alice (1s) and Bob (2s) reconnect to server2.
    await timerClock.advanceBy(1_000);
    await aliceReconnected;
    await timerClock.advanceBy(1_000);
    await bobReconnected;

    // Buffered events flush to server2, resolving both persistence promises!
    await Promise.all([pAlice, pBob]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);

    expect(aliceOfflinePersisted).toBe(true);
    expect(bobOfflinePersisted).toBe(true);
    expect(aliceRoom.isBroadcaster).toBe(true);
    expect(aliceRoom.epoch).toBeGreaterThanOrEqual(2);
    expect(aliceState.persistedSeq).toBe(3);
    expect(bobState.persistedSeq).toBe(3);

    // Verify PostgreSQL actually persisted the buffered events by joining a fresh peer.
    const cathy = await createPlayer(
      world,
      address,
      baseUrl,
      'restart-cathy',
      'cathy',
      { latency: 10 }
    );
    const cathyRoom = await cathy.sdk.joinRoom({ roomId: created.id });
    const cathyState = cathyRoom.defineState(roomDefaults);
    await cathyState.ready;
    expect(cathyState.log.get()).toEqual([
      'before-outage',
      'alice-offline',
      'bob-offline',
    ]);
    expect(cathyState.persistedSeq).toBe(3);

    await Promise.all([aliceRoom.leave(), bobRoom.leave(), cathyRoom.leave()]);
    await server2.close();
  });

  test('non-broadcaster peer reconnecting first after server restart persists P2P events cleanly without false divergence', async () => {
    const world = new MockEnvironment(clock);
    const timerClock = new MockClock({ autoAdvance: false });
    const serverOpts = {
      defaultBaseUrlApproval: 'persisted' as const,
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    };
    const { server } = createLobbyServer(world, serverOpts);
    const address = await server.listen();
    const baseUrl = 'https://recover-peer-first.example';

    // Alice (original broadcaster) has a SLOWER reconnect timer than Bob!
    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'peerfirst-alice',
      'alice',
      {
        latency: 10,
        clock: timerClock,
        reconnectBaseDelayMs: 3_000,
        maxReconnectAttempts: 6,
      }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'peerfirst-bob',
      'bob',
      {
        latency: 10,
        clock: timerClock,
        reconnectBaseDelayMs: 1_000,
        maxReconnectAttempts: 6,
      }
    );

    const created = await alice.sdk.createRoom({
      name: 'Peer First Restart Room',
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

    await aliceState.ordered.log.push('initial');
    await clock.advanceUntilIdle();

    // Shut down Lobby server; exchange P2P ordered events from both players.
    await server.close();
    await clock.advanceUntilIdle();

    const pAlice = aliceState.ordered.log.push('from-alice');
    await aliceState.flush();
    await clock.advanceUntilIdle();
    const pBob = bobState.ordered.log.push('from-bob');
    await Promise.all([aliceState.flush(), bobState.flush()]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);
    expect(bobState.log.get()).toEqual(['initial', 'from-alice', 'from-bob']);

    // Restart server (grace disabled so Bob immediately takes over on reconnect at 1s).
    const { server: server2 } = createLobbyServer(world, {
      ...serverOpts,
      broadcasterReconnectGraceMs: 0,
    });
    await server2.listen();

    const bobReconnected = new Promise<void>((resolve) => {
      bobRoom.onConnectionChange((ev) => {
        if (ev.status === 'connected') resolve();
      });
    });
    const aliceReconnected = new Promise<void>((resolve) => {
      aliceRoom.onConnectionChange((ev) => {
        if (ev.status === 'connected') resolve();
      });
    });

    await timerClock.advanceBy(1_000);
    await bobReconnected;
    await bobState.flush();
    await clock.advanceUntilIdle();

    // Bob promoted to broadcaster and persisted Alice's & Bob's signed events!
    expect(bobRoom.isBroadcaster).toBe(true);
    expect(bobState.persistedSeq).toBe(3);

    // Alice reconnects at 3s -> matches server opIds cleanly (NO false divergence!).
    await timerClock.advanceBy(2_000);
    await aliceReconnected;
    await Promise.all([pAlice, pBob]);
    await clock.advanceUntilIdle();

    expect(aliceRoom.broadcasterClientId).toBe(bobRoom.clientId);
    expect(aliceState.log.get()).toEqual(['initial', 'from-alice', 'from-bob']);
    expect(aliceState.persistedSeq).toBe(3);

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server2.close();
  });

  test('broadcaster discovers server has newer events on reconnect (split-brain) and adopts authoritative server state', async () => {
    const world = new MockEnvironment(clock);
    const aliceTimerClock = new MockClock({ autoAdvance: false });
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://recover-splitbrain.example';

    let blockAliceWs = false;
    let closeAliceActiveWs: (() => void) | null = null;
    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'split-alice',
      'alice',
      {
        latency: 10,
        clock: aliceTimerClock,
        reconnectBaseDelayMs: 500,
        maxReconnectAttempts: 6,
        wrapWebSocket: (BaseWs) =>
          class PartitionableWs extends BaseWs {
            constructor(url: string, protocols?: string | string[]) {
              if (blockAliceWs) {
                throw new Error('Simulated network partition');
              }
              super(url, protocols);
              closeAliceActiveWs = () => this.close(1006, 'Network partition');
            }
          },
      }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'split-bob',
      'bob',
      { latency: 10 }
    );

    const created = await alice.sdk.createRoom({
      name: 'Split Brain Room',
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

    await aliceState.ordered.log.push('shared-initial');
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);
    expect(aliceState.persistedSeq).toBe(1);
    expect(bobState.persistedSeq).toBe(1);

    const bobPromoted = new Promise<void>((resolve) => {
      bobRoom.onBroadcasterChange((id) => {
        if (id === bobRoom.clientId) resolve();
      });
    });

    // Partition Alice from BOTH Lobby WS and Bob's WebRTC while Bob stays on Lobby.
    blockAliceWs = true;
    world.blockWebRTC(alice.netClient, bob.netClient, true);
    world.dropWebRTC(alice.netClient, bob.netClient, 'failed', 'all');
    closeAliceActiveWs!();
    await bobPromoted;
    await clock.advanceUntilIdle();

    // Bob is promoted to broadcaster (epoch 2) and commits authoritative events to Lobby!
    expect(bobRoom.isBroadcaster).toBe(true);
    expect(bobRoom.epoch).toBe(2);
    await bobState.ordered.log.push('bob-authoritative-1');
    await bobState.ordered.log.push('bob-authoritative-2');
    await clock.advanceUntilIdle();
    expect(bobState.persistedSeq).toBe(3);

    // Meanwhile, isolated Alice writes stale ordered events locally (unpersisted seq 2 & 3).
    const staleLogPromise = aliceState.ordered.log.push('alice-stale');
    const staleTopicPromise = aliceState.ordered.topic.set('alice-stale-topic');
    // Attach rejection handlers immediately so Jest never sees unhandled rejections.
    const staleLogResult = staleLogPromise.then(
      () => 'resolved',
      (err: Error) => err.message
    );
    const staleTopicResult = staleTopicPromise.then(
      () => 'resolved',
      (err: Error) => err.message
    );
    await aliceState.flush();
    await clock.advanceUntilIdle();
    await aliceState.flush();

    // Locally Alice tentatively sees her stale unpersisted edits before reconnecting.
    expect(aliceState.log.get()).toEqual(['shared-initial', 'alice-stale']);
    expect(aliceState.topic.get()).toBe('alice-stale-topic');
    expect(aliceState.persistedSeq).toBe(1);

    // Even if Bob leaves right before Alice reconnects (so Alice becomes broadcaster again!),
    // Alice MUST detect the server has newer events and discard her stale state.
    await bobRoom.leave();
    await clock.advanceUntilIdle();

    // Heal Alice's network partition and let her reconnect to Lobby.
    blockAliceWs = false;
    world.blockWebRTC(alice.netClient, bob.netClient, false);
    const divergedEvents: RoomStateDivergedEvent[] = [];
    aliceRoom.onStateDiverged((ev) => divergedEvents.push(ev));
    const aliceReconnected = new Promise<void>((resolve) => {
      aliceRoom.onConnectionChange((ev) => {
        if (ev.status === 'connected') resolve();
      });
    });

    await aliceTimerClock.advanceBy(500);
    await aliceReconnected;
    await clock.advanceUntilIdle();
    await aliceState.flush();

    // Application received explicit onStateDiverged notification so it can reload/resync!
    expect(divergedEvents).toEqual([
      {
        localLastSeq: 3,
        previousPersistedSeq: 1,
        serverLastSeq: 3,
        broadcasterClientId: aliceRoom.clientId,
        epoch: 3,
      },
    ]);

    // Alice's stale unpersisted promises were rejected due to divergence!
    expect(await staleLogResult).toMatch(/diverged/i);
    expect(await staleTopicResult).toMatch(/diverged/i);

    // Alice adopted the authoritative server state with ZERO phantom stale edits!
    expect(aliceRoom.isBroadcaster).toBe(true);
    expect(aliceState.persistedSeq).toBe(3);
    expect(aliceState.lastSeq).toBe(3);
    expect(aliceState.log.get()).toEqual([
      'shared-initial',
      'bob-authoritative-1',
      'bob-authoritative-2',
    ]);
    expect(aliceState.topic.get()).toBe('initial');

    // Subsequent writes by Alice cleanly append at seq 4 and persist!
    await aliceState.ordered.log.push('alice-after-resync');
    await clock.advanceUntilIdle();
    expect(aliceState.persistedSeq).toBe(4);

    // Verify PostgreSQL holds the authoritative history (never overwritten by alice-stale).
    const cathy = await createPlayer(
      world,
      address,
      baseUrl,
      'split-cathy',
      'cathy',
      { latency: 10 }
    );
    const cathyRoom = await cathy.sdk.joinRoom({ roomId: created.id });
    const cathyState = cathyRoom.defineState(roomDefaults);
    await cathyState.ready;
    expect(cathyState.log.get()).toEqual([
      'shared-initial',
      'bob-authoritative-1',
      'bob-authoritative-2',
      'alice-after-resync',
    ]);
    expect(cathyState.topic.get()).toBe('initial');

    await Promise.all([aliceRoom.leave(), cathyRoom.leave()]);
    await server.close();
  });

  test('broadcaster falls back to snapshot commit on server restart when unpersisted outbox overflows', async () => {
    const world = new MockEnvironment(clock);
    const timerClock = new MockClock({ autoAdvance: false });
    const serverOpts = {
      defaultBaseUrlApproval: 'persisted' as const,
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    };
    const { server } = createLobbyServer(world, serverOpts);
    const address = await server.listen();
    const baseUrl = 'https://recover-overflow.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'overflow-alice',
      'alice',
      {
        latency: 10,
        clock: timerClock,
        reconnectBaseDelayMs: 500,
        maxReconnectAttempts: 5,
        maxUnpersistedEvents: 2,
        snapshotEventThreshold: 100,
      }
    );

    const created = await alice.sdk.createRoom({
      name: 'Overflow Snapshot Room',
      visibility: 'public',
      persistenceMode: 'persisted',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const aliceState = aliceRoom.defineState(roomDefaults);
    await aliceState.ready;

    await aliceState.ordered.log.push('ev-1');
    expect(aliceState.persistedSeq).toBe(1);

    // Shut down Lobby server and emit 4 events (exceeding maxUnpersistedEvents=2).
    await server.close();
    await clock.advanceUntilIdle();

    const pending = [
      aliceState.ordered.log.push('ev-2'),
      aliceState.ordered.log.push('ev-3'),
      aliceState.ordered.log.push('ev-4'),
      aliceState.ordered.log.push('ev-5'),
    ];
    await aliceState.flush();
    await clock.advanceUntilIdle();
    await aliceState.flush();
    expect(aliceState.lastSeq).toBe(5);
    expect(aliceState.persistedSeq).toBe(1);

    // Restart Lobby server -> Alice reconnects and syncs full state via snapshot.commit!
    const { server: server2 } = createLobbyServer(world, serverOpts);
    await server2.listen();

    const reconnected = new Promise<void>((resolve) => {
      aliceRoom.onConnectionChange((ev) => {
        if (ev.status === 'connected') resolve();
      });
    });

    await timerClock.advanceBy(500);
    await reconnected;
    await Promise.all(pending);
    await clock.advanceUntilIdle();
    await aliceState.flush();

    expect(aliceState.persistedSeq).toBe(5);

    const cathy = await createPlayer(
      world,
      address,
      baseUrl,
      'overflow-cathy',
      'cathy',
      { latency: 10 }
    );
    const cathyRoom = await cathy.sdk.joinRoom({ roomId: created.id });
    const cathyState = cathyRoom.defineState(roomDefaults);
    await cathyState.ready;
    expect(cathyState.log.get()).toEqual([
      'ev-1',
      'ev-2',
      'ev-3',
      'ev-4',
      'ev-5',
    ]);
    expect(cathyState.persistedSeq).toBe(5);

    await Promise.all([aliceRoom.leave(), cathyRoom.leave()]);
    await server2.close();
  });

  test('server restart grace period waits for previous broadcaster while new and existing players stay in connecting state', async () => {
    const world = new MockEnvironment(clock);
    const clientTimerClock = new MockClock({ autoAdvance: false });
    const serverGraceClock = new MockClock({ autoAdvance: false });
    const serverOpts = {
      defaultBaseUrlApproval: 'persisted' as const,
      limits: { maxCreatedUsersPerIPPerHour: 100 },
      broadcasterReconnectGraceMs: 5_000,
    };
    const { server } = createLobbyServer(world, serverOpts);
    const address = await server.listen();
    const baseUrl = 'https://recover-grace-return.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'grace-ret-alice',
      'alice',
      {
        latency: 10,
        clock: clientTimerClock,
        reconnectBaseDelayMs: 3_000,
        maxReconnectAttempts: 6,
      }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'grace-ret-bob',
      'bob',
      {
        latency: 10,
        clock: clientTimerClock,
        reconnectBaseDelayMs: 1_000,
        maxReconnectAttempts: 6,
      }
    );

    const created = await alice.sdk.createRoom({
      name: 'Grace Return Room',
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

    await aliceState.ordered.log.push('before-restart');
    await clock.advanceUntilIdle();

    // Shut down server -> preserves rooms.broadcaster_client_id = aliceRoom.clientId.
    await server.close();
    await clock.advanceUntilIdle();

    // Keep playing P2P while server is down.
    const pOffline = aliceState.ordered.log.push('during-outage');
    await Promise.all([aliceState.flush(), bobState.flush()]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);

    // Start restarted server with manual grace clock (5s grace period).
    const { server: server2 } = createLobbyServer(world, {
      ...serverOpts,
      clock: serverGraceClock.api(),
    });
    await server2.listen();

    // Brand new player Cathy joins BEFORE Alice reconnects!
    const cathy = await createPlayer(
      world,
      address,
      baseUrl,
      'grace-ret-cathy',
      'cathy',
      { latency: 10 }
    );
    const cathyRoom = await cathy.sdk.joinRoom({ roomId: created.id });
    const cathyState = cathyRoom.defineState(roomDefaults);

    let cathyBroadcasterReady = false;
    let cathyStateReady = false;
    const cathyWaitBc = cathyRoom.waitForBroadcaster().then(() => {
      cathyBroadcasterReady = true;
    });
    const cathyWaitState = cathyState.ready.then(() => {
      cathyStateReady = true;
    });

    // Bob also reconnects at t=1s BEFORE Alice (t=3s).
    const bobConnected = new Promise<void>((resolve) => {
      bobRoom.onConnectionChange((ev) => {
        if (ev.status === 'connected') resolve();
      });
    });
    await clientTimerClock.advanceBy(1_000);
    // Let Bob's async DB-backed room.join complete on server2.
    for (let i = 0; i < 10 && bobRoom.broadcasterClientId !== null; i++) {
      await new Promise((r) => setImmediate(r));
      await clock.advanceUntilIdle();
    }

    // Even 3s into the 5s grace period, neither Cathy nor Bob is prematurely elected!
    await serverGraceClock.advanceBy(3_000);
    await clock.advanceUntilIdle();
    expect(cathyRoom.broadcasterClientId).toBeNull();
    expect(cathyRoom.isBroadcaster).toBe(false);
    expect(cathyRoom.connectionStatus).toBe('reconnecting');
    expect(cathyBroadcasterReady).toBe(false);
    expect(cathyStateReady).toBe(false);
    expect(bobRoom.broadcasterClientId).toBeNull();
    expect(bobRoom.isBroadcaster).toBe(false);
    expect(bobRoom.connectionStatus).toBe('reconnecting');

    // Now Alice (previous broadcaster) reconnects at t=3s (before the 5s grace timeout)!
    const aliceConnected = new Promise<void>((resolve) => {
      aliceRoom.onConnectionChange((ev) => {
        if (ev.status === 'connected') resolve();
      });
    });
    await clientTimerClock.advanceBy(2_000);
    await Promise.all([aliceConnected, bobConnected, cathyWaitBc, cathyWaitState]);
    await pOffline;
    await clock.advanceUntilIdle();
    await Promise.all([
      aliceState.flush(),
      bobState.flush(),
      cathyState.flush(),
    ]);

    // Alice was restored as broadcaster, Bob and Cathy connected to Alice, and all state synced!
    expect(aliceRoom.isBroadcaster).toBe(true);
    expect(bobRoom.broadcasterClientId).toBe(aliceRoom.clientId);
    expect(cathyRoom.broadcasterClientId).toBe(aliceRoom.clientId);
    expect(cathyRoom.connectionStatus).toBe('connected');
    expect(cathyBroadcasterReady).toBe(true);
    expect(cathyStateReady).toBe(true);
    expect(aliceState.persistedSeq).toBe(2);
    expect(cathyState.log.get()).toEqual(['before-restart', 'during-outage']);

    await Promise.all([aliceRoom.leave(), bobRoom.leave(), cathyRoom.leave()]);
    await server2.close();
  });

  test('server restart grace period elects waiting peer as broadcaster after grace timeout expires', async () => {
    const world = new MockEnvironment(clock);
    const clientTimerClock = new MockClock({ autoAdvance: false });
    const serverGraceClock = new MockClock({ autoAdvance: false });
    const serverOpts = {
      defaultBaseUrlApproval: 'persisted' as const,
      limits: { maxCreatedUsersPerIPPerHour: 100 },
      broadcasterReconnectGraceMs: 5_000,
    };
    const { server } = createLobbyServer(world, serverOpts);
    const address = await server.listen();
    const baseUrl = 'https://recover-grace-timeout.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'grace-to-alice',
      'alice',
      {
        latency: 10,
        clock: clientTimerClock,
        reconnectBaseDelayMs: 60_000,
        maxReconnectAttempts: 3,
      }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'grace-to-bob',
      'bob',
      {
        latency: 10,
        clock: clientTimerClock,
        reconnectBaseDelayMs: 1_000,
        maxReconnectAttempts: 6,
      }
    );

    const created = await alice.sdk.createRoom({
      name: 'Grace Timeout Room',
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

    await aliceState.ordered.log.push('before-restart');
    await clock.advanceUntilIdle();

    // Shut down server, exchange an event over P2P, then Alice disappears permanently!
    await server.close();
    await clock.advanceUntilIdle();

    aliceState.ordered.log.push('survived-grace-timeout').catch(() => {});
    await Promise.all([aliceState.flush(), bobState.flush()]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);
    expect(bobState.log.get()).toEqual([
      'before-restart',
      'survived-grace-timeout',
    ]);

    // Alice never comes back (leaves locally while server is down).
    await aliceRoom.leave();

    // Restart server with 5s grace window.
    const { server: server2 } = createLobbyServer(world, {
      ...serverOpts,
      clock: serverGraceClock.api(),
    });
    await server2.listen();

    const bobConnected = new Promise<void>((resolve) => {
      bobRoom.onConnectionChange((ev) => {
        if (ev.status === 'connected') resolve();
      });
    });

    // Bob reconnects at t=1s, followed by a new player Cathy joining.
    await clientTimerClock.advanceBy(1_000);
    await clock.advanceUntilIdle();

    const cathy = await createPlayer(
      world,
      address,
      baseUrl,
      'grace-to-cathy',
      'cathy',
      { latency: 10 }
    );
    const cathyRoom = await cathy.sdk.joinRoom({ roomId: created.id });
    const cathyState = cathyRoom.defineState(roomDefaults);
    const cathyWaitBc = cathyRoom.waitForBroadcaster();
    const cathyWaitState = cathyState.ready;

    // At 4,999ms into the grace window, both are still waiting for Alice.
    await serverGraceClock.advanceBy(4_999);
    await clock.advanceUntilIdle();
    expect(bobRoom.broadcasterClientId).toBeNull();
    expect(cathyRoom.broadcasterClientId).toBeNull();

    // At 5,000ms the grace period expires -> Bob is elected broadcaster and flushes P2P events!
    await serverGraceClock.advanceBy(1);
    await Promise.all([bobConnected, cathyWaitBc, cathyWaitState]);
    await clock.advanceUntilIdle();
    await Promise.all([bobState.flush(), cathyState.flush()]);

    expect(bobRoom.isBroadcaster).toBe(true);
    expect(bobState.persistedSeq).toBe(2);
    expect(cathyRoom.broadcasterClientId).toBe(bobRoom.clientId);
    expect(cathyRoom.connectionStatus).toBe('connected');
    expect(cathyState.log.get()).toEqual([
      'before-restart',
      'survived-grace-timeout',
    ]);

    await Promise.all([bobRoom.leave(), cathyRoom.leave()]);
    await server2.close();
  });

  test('p2p_only room keeps playing through server restart, preserves monotonic room.now(), and accepts new players once reconnected', async () => {
    const world = new MockEnvironment(clock);
    const clientTimerClock = new MockClock({ autoAdvance: false });
    const serverGraceClock = new MockClock({ autoAdvance: false });
    const serverOpts = {
      defaultBaseUrlApproval: 'p2p_only' as const,
      limits: { maxCreatedUsersPerIPPerHour: 100 },
      broadcasterReconnectGraceMs: 20_000,
    };
    const { server } = createLobbyServer(world, serverOpts);
    const address = await server.listen();
    const baseUrl = 'https://recover-p2p-restart.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'p2prestart-alice',
      'alice',
      {
        latency: 10,
        clock: clientTimerClock,
        reconnectBaseDelayMs: 4_000,
        maxReconnectAttempts: 6,
      }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'p2prestart-bob',
      'bob',
      {
        latency: 10,
        clock: clientTimerClock,
        reconnectBaseDelayMs: 4_000,
        maxReconnectAttempts: 6,
      }
    );

    const created = await alice.sdk.createRoom({
      name: 'P2P Restart Room',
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

    await aliceState.ordered.log.push('p2p-initial');
    await aliceRoom.description.set('Level 1');
    await clock.advanceUntilIdle();

    // Advance play time by 60 seconds before the server restarts.
    await clock.advanceBy(60_000);
    await clientTimerClock.advanceBy(60_000);
    const timeBeforeRestart = aliceRoom.now();
    expect(timeBeforeRestart).toBeGreaterThanOrEqual(60_000);

    // Shut down Lobby server while Alice & Bob keep playing over P2P.
    await server.close();
    await clock.advanceUntilIdle();
    expect(aliceRoom.isServerWsConnected).toBe(false);
    expect(bobRoom.isServerWsConnected).toBe(false);

    // Raw P2P mesh messages, SharedState, and room.description all keep working offline!
    const bobReceivedRaw: unknown[] = [];
    bobRoom.mesh.onMessage((_from, channel, data) => {
      if (channel === 'ordered' && data && typeof data === 'object' && 'frame' in data) {
        bobReceivedRaw.push(data);
      }
    });
    aliceRoom.mesh.broadcast('ordered', { frame: 42 });
    await aliceState.ordered.log.push('p2p-during-outage');
    await bobState.topic.set('p2p-offline-topic');
    const descSyncPromise = aliceRoom.description.set('Level 5');
    await Promise.all([aliceState.flush(), bobState.flush()]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);

    expect(bobReceivedRaw).toEqual([{ frame: 42 }]);
    expect(bobState.log.get()).toEqual(['p2p-initial', 'p2p-during-outage']);
    expect(aliceState.topic.get()).toBe('p2p-offline-topic');
    expect(bobRoom.description.get()).toBe('Level 5');

    // Restart Lobby server (20s startup-anchored grace window).
    const { server: server2 } = createLobbyServer(world, {
      ...serverOpts,
      clock: serverGraceClock.api(),
    });
    await server2.listen();

    // 2s after server2 starts, new player Cathy joins -> waits for Alice!
    await serverGraceClock.advanceBy(2_000);
    const cathy = await createPlayer(
      world,
      address,
      baseUrl,
      'p2prestart-cathy',
      'cathy',
      { latency: 10 }
    );
    const cathyRoom = await cathy.sdk.joinRoom({ roomId: created.id });
    const cathyState = cathyRoom.defineState(roomDefaults);
    let cathyReady = false;
    const cathyWaitAll = Promise.all([
      cathyRoom.waitForBroadcaster(),
      cathyState.ready,
    ]).then(() => {
      cathyReady = true;
    });

    await clock.advanceUntilIdle();
    expect(cathyRoom.broadcasterClientId).toBeNull();
    expect(cathyReady).toBe(false);

    // At t+4s, Alice & Bob reconnect to server2 -> Alice is restored, Cathy connects to full mesh!
    const aliceReconnected = new Promise<void>((resolve) => {
      aliceRoom.onConnectionChange((ev) => {
        if (ev.status === 'connected') resolve();
      });
    });
    const bobReconnected = new Promise<void>((resolve) => {
      bobRoom.onConnectionChange((ev) => {
        if (ev.status === 'connected') resolve();
      });
    });

    await clientTimerClock.advanceBy(4_000);
    await Promise.all([aliceReconnected, bobReconnected, cathyWaitAll, descSyncPromise]);
    await clock.advanceUntilIdle();
    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId, cathyRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId, cathyRoom.clientId]),
      cathyRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId, cathyRoom.clientId]),
    ]);

    // Cathy received live p2p_only state, room.description synced, and room.now() stayed monotonic!
    expect(aliceRoom.isBroadcaster).toBe(true);
    expect(cathyRoom.broadcasterClientId).toBe(aliceRoom.clientId);
    expect(cathyState.log.get()).toEqual(['p2p-initial', 'p2p-during-outage']);
    expect(cathyState.topic.get()).toBe('p2p-offline-topic');
    expect(aliceRoom.now()).toBeGreaterThanOrEqual(timeBeforeRestart);
    expect(bobRoom.now()).toBeGreaterThanOrEqual(timeBeforeRestart);
    expect(cathyRoom.now()).toBeGreaterThanOrEqual(timeBeforeRestart);

    // Raw P2P messages work seamlessly between all 3 players including Cathy!
    const cathyReceivedRaw: unknown[] = [];
    const gotFromAlice = new Promise<void>((resolve) => {
      cathyRoom.mesh.onMessage((_from, channel, data) => {
        if (channel === 'ordered' && data && typeof data === 'object' && 'frame' in data) {
          cathyReceivedRaw.push(data);
          resolve();
        }
      });
    });
    aliceRoom.mesh.broadcast('ordered', { frame: 99 });
    await gotFromAlice;
    expect(cathyReceivedRaw).toEqual([{ frame: 99 }]);

    await Promise.all([aliceRoom.leave(), bobRoom.leave(), cathyRoom.leave()]);
    await server2.close();
  });

  test('server restart grace period is measured from server startup rather than new client join time', async () => {
    const world = new MockEnvironment(clock);
    const serverGraceClock = new MockClock({ autoAdvance: false });
    const serverOpts = {
      defaultBaseUrlApproval: 'p2p_only' as const,
      limits: { maxCreatedUsersPerIPPerHour: 100 },
      broadcasterReconnectGraceMs: 5_000,
    };
    const { server } = createLobbyServer(world, serverOpts);
    const address = await server.listen();
    const baseUrl = 'https://recover-grace-startup.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'gracestart-alice',
      'alice',
      { latency: 10 }
    );
    const roomA = await alice.sdk.createRoom({
      name: 'Grace Startup Room A',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const roomB = await alice.sdk.createRoom({
      name: 'Grace Startup Room B',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });

    const aliceRoomA = await alice.sdk.joinRoom({ roomId: roomA.id });
    const aliceRoomB = await alice.sdk.joinRoom({ roomId: roomB.id });

    // Shut down server (preserving broadcaster_client_id for both rooms) and drop Alice locally.
    await server.close();
    await aliceRoomA.leave();
    await aliceRoomB.leave();

    // Start restarted server with 5s grace window anchored to startup.
    const { server: server2 } = createLobbyServer(world, {
      ...serverOpts,
      clock: serverGraceClock.api(),
    });
    await server2.listen();

    // Advance 2s since startup BEFORE Bob joins roomA -> Bob must only wait 3s (not 5s)!
    await serverGraceClock.advanceBy(2_000);
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'gracestart-bob',
      'bob',
      { latency: 10 }
    );
    const bobRoomA = await bob.sdk.joinRoom({ roomId: roomA.id });
    const bobPromoted = new Promise<void>((resolve) => {
      bobRoomA.onBroadcasterChange((id) => {
        if (id === bobRoomA.clientId) resolve();
      });
    });

    // At 4,999ms since startup (2,999ms after Bob joined): still waiting.
    await serverGraceClock.advanceBy(2_999);
    await clock.advanceUntilIdle();
    expect(bobRoomA.broadcasterClientId).toBeNull();

    // At 5,000ms since startup (3,000ms after Bob joined): grace window expires -> Bob promoted!
    await serverGraceClock.advanceBy(1);
    await bobPromoted;
    expect(bobRoomA.isBroadcaster).toBe(true);

    // Joining roomB AFTER the 5s startup window already elapsed -> immediate election, ZERO wait!
    const bobRoomB = await bob.sdk.joinRoom({ roomId: roomB.id });
    expect(bobRoomB.isBroadcaster).toBe(true);
    expect(bobRoomB.connectionStatus).toBe('connected');

    await Promise.all([bobRoomA.leave(), bobRoomB.leave()]);
    await server2.close();
  });

  test('watchdog detects frozen/zombie broadcaster, server health.ping evicts it, and waiting peer becomes broadcaster', async () => {
    const world = new MockEnvironment(clock);
    const serverClock = new MockClock({ autoAdvance: false });
    const bobTimerClock = new MockClock({ autoAdvance: false });
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
      appLivenessProbeTimeoutMs: 1_500,
      clock: serverClock.api(),
    });
    const address = await server.listen();
    const baseUrl = 'https://zombie-evict.example';

    let aliceFrozen = false;
    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'zombie-alice',
      'alice',
      {
        latency: 10,
        wrapWebSocket: (BaseWs) =>
          class FreezableWs extends BaseWs {
            override send(data: string | Buffer): void {
              if (aliceFrozen) {
                // Simulate a frozen browser tab: TCP/WS stays open, but JS never sends replies.
                return;
              }
              super.send(data);
            }
          },
      }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'zombie-bob',
      'bob',
      {
        latency: 10,
        clock: bobTimerClock,
        broadcasterConnectWatchdogMs: 2_000,
      }
    );

    const created = await alice.sdk.createRoom({
      name: 'Zombie Broadcaster Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    expect(aliceRoom.isBroadcaster).toBe(true);

    // Freeze Alice's JS tab (WS remains open on the server, simulating Chrome Tab Freeze).
    aliceFrozen = true;

    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const bobState = bobRoom.defineState(roomDefaults);
    expect(bobRoom.isBroadcaster).toBe(false);
    expect(bobRoom.broadcasterClientId).toBe(aliceRoom.clientId);

    let bobUnblocked = false;
    const bobReadyPromise = Promise.all([
      bobRoom.waitForBroadcaster(),
      bobState.ready,
    ]).then(() => {
      bobUnblocked = true;
    });

    await clock.advanceUntilIdle();
    expect(bobUnblocked).toBe(false);

    // At 2,000ms Bob's watchdog fires, retries offer, and notifies server (`broadcaster.unresponsive`).
    await bobTimerClock.advanceBy(2_000);
    await clock.advanceUntilIdle();

    // Server sent `health.ping` to frozen Alice; at 1,499ms she hasn't timed out yet.
    await serverClock.advanceBy(1_499);
    await clock.advanceUntilIdle();
    expect(bobUnblocked).toBe(false);

    // At 1,500ms the liveness probe expires -> server evicts frozen Alice and promotes Bob!
    await serverClock.advanceBy(1);
    await bobReadyPromise;
    await clock.advanceUntilIdle();

    expect(bobUnblocked).toBe(true);
    expect(bobRoom.isBroadcaster).toBe(true);
    expect(bobRoom.epoch).toBe(2);
    await bobState.ordered.log.push('bob-took-over');
    expect(bobState.log.get()).toEqual(['bob-took-over']);

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('server idle zombie sweep evicts frozen tab while keeping responsive peers connected', async () => {
    const world = new MockEnvironment(clock);
    const serverClock = new MockClock({ autoAdvance: false });
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
      appLivenessIdleMs: 9_000,
      appLivenessProbeTimeoutMs: 2_000,
      clock: serverClock.api(),
    });
    const address = await server.listen();
    const baseUrl = 'https://zombie-sweep.example';

    let aliceFrozen = false;
    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'sweep-alice',
      'alice',
      {
        latency: 10,
        wrapWebSocket: (BaseWs) =>
          class FreezableWs extends BaseWs {
            override send(data: string | Buffer): void {
              if (aliceFrozen) return;
              super.send(data);
            }
          },
      }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'sweep-bob',
      'bob',
      { latency: 10 }
    );

    const created = await alice.sdk.createRoom({
      name: 'Idle Sweep Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);

    const bobPromoted = new Promise<void>((resolve) => {
      bobRoom.onBroadcasterChange((id) => {
        if (id === bobRoom.clientId) resolve();
      });
    });

    // Freeze Alice; Bob remains alive and responsive to health.ping.
    aliceFrozen = true;

    // Advance 9s so the idle sweep probes both silent clients.
    await serverClock.advanceBy(9_000);
    await clock.advanceUntilIdle();

    // Advance 2s so frozen Alice's probe times out while Bob (who replied health.pong) stays!
    await serverClock.advanceBy(2_000);
    await bobPromoted;
    await clock.advanceUntilIdle();

    expect(bobRoom.isBroadcaster).toBe(true);
    expect(bobRoom.isServerWsConnected).toBe(true);

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('watchdog falls back to WS relay when broadcaster JS is alive but WebRTC handshake is stalled', async () => {
    const world = new MockEnvironment(clock);
    const serverClock = new MockClock({ autoAdvance: false });
    const bobTimerClock = new MockClock({ autoAdvance: false });
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'relayed',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
      appLivenessProbeTimeoutMs: 1_000,
      clock: serverClock.api(),
    });
    const address = await server.listen();
    const baseUrl = 'https://stalled-relay.example';

    // Alice's JS is alive (answers health.ping!) but her WebRTC signaling never replies.
    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'stall-alice',
      'alice',
      {
        latency: 10,
        wrapWebSocket: (BaseWs) =>
          class NoWebRtcSignalingWs extends BaseWs {
            override send(data: string | Buffer): void {
              if (typeof data === 'string') {
                const msg = JSON.parse(data) as { type?: string };
                if (
                  msg.type === 'signal.offer' ||
                  msg.type === 'signal.answer' ||
                  msg.type === 'signal.ice'
                ) {
                  return;
                }
              }
              super.send(data);
            }
          },
      }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'stall-bob',
      'bob',
      {
        latency: 10,
        clock: bobTimerClock,
        broadcasterConnectWatchdogMs: 1_000,
      }
    );

    const created = await alice.sdk.createRoom({
      name: 'Stalled Relay Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const aliceState = aliceRoom.defineState(roomDefaults);
    await aliceState.ready;
    await aliceState.ordered.log.push('from-alive-broadcaster');

    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const bobState = bobRoom.defineState(roomDefaults);
    const bobReady = Promise.all([
      bobRoom.waitForBroadcaster(),
      bobState.ready,
    ]);

    // Phase 1 at 1,000ms: retries offer + reports unresponsive -> server probes Alice -> Alice responds health.pong!
    await bobTimerClock.advanceBy(1_000);
    await clock.advanceUntilIdle();
    await serverClock.advanceBy(1_000);
    await clock.advanceUntilIdle();
    expect(aliceRoom.isBroadcaster).toBe(true);

    // Phase 2 at 2,000ms: watchdog falls back to WS relay -> Bob connects and receives live state!
    await bobTimerClock.advanceBy(1_000);
    await bobReady;
    await clock.advanceUntilIdle();

    expect(aliceRoom.isBroadcaster).toBe(true);
    expect(bobRoom.broadcasterClientId).toBe(aliceRoom.clientId);
    expect(bobRoom.mesh.isPeerRelayed(aliceRoom.clientId)).toBe(true);
    expect(bobState.log.get()).toEqual(['from-alive-broadcaster']);

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('broadcaster proactively hands off leadership to a foreground peer when tab is hidden', async () => {
    const world = new MockEnvironment(clock);
    const visTimerClock = new MockClock({ autoAdvance: false });
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
      broadcasterSwitchCooldownMs: 60_000,
    });
    const address = await server.listen();
    const baseUrl = 'https://bg-handoff.example';

    let aliceHidden = false;
    const aliceVisListeners = new Set<() => void>();
    const setAliceHidden = (hidden: boolean) => {
      aliceHidden = hidden;
      for (const cb of aliceVisListeners) cb();
    };

    let bobHidden = false;
    const bobVisListeners = new Set<() => void>();
    const setBobHidden = (hidden: boolean) => {
      bobHidden = hidden;
      for (const cb of bobVisListeners) cb();
    };

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'bghand-alice',
      'alice',
      {
        latency: 10,
        clock: visTimerClock,
        backgroundHandoffDelayMs: 3_000,
        isDocumentHidden: () => aliceHidden,
        onVisibilityChange: (cb) => {
          aliceVisListeners.add(cb);
          return () => aliceVisListeners.delete(cb);
        },
      }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'bghand-bob',
      'bob',
      {
        latency: 10,
        clock: visTimerClock,
        backgroundHandoffDelayMs: 3_000,
        isDocumentHidden: () => bobHidden,
        onVisibilityChange: (cb) => {
          bobVisListeners.add(cb);
          return () => bobVisListeners.delete(cb);
        },
      }
    );

    const created = await alice.sdk.createRoom({
      name: 'Background Handoff Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);
    expect(aliceRoom.isBroadcaster).toBe(true);

    // Brief tab switch (< 3s) cancels handoff cleanly when Alice returns to foreground.
    setAliceHidden(true);
    await visTimerClock.advanceBy(2_000);
    setAliceHidden(false);
    await visTimerClock.advanceBy(5_000);
    await clock.advanceUntilIdle();
    expect(aliceRoom.isBroadcaster).toBe(true);

    // If Bob is ALSO hidden, Alice does not bounce leadership to another hidden peer.
    setBobHidden(true);
    await clock.advanceUntilIdle();
    setAliceHidden(true);
    await visTimerClock.advanceBy(3_000);
    await clock.advanceUntilIdle();
    expect(aliceRoom.isBroadcaster).toBe(true);

    // When Bob is in the foreground and Alice stays hidden for 3s, Alice hands off to Bob
    // immediately (bypassing the 60s connectivity switch cooldown)!
    setAliceHidden(false);
    setBobHidden(false);
    await clock.advanceUntilIdle();

    const bobPromoted = new Promise<void>((resolve) => {
      bobRoom.onBroadcasterChange((id) => {
        if (id === bobRoom.clientId) resolve();
      });
    });

    setAliceHidden(true);
    await visTimerClock.advanceBy(2_999);
    await clock.advanceUntilIdle();
    expect(aliceRoom.isBroadcaster).toBe(true);

    await visTimerClock.advanceBy(1);
    await bobPromoted;
    await clock.advanceUntilIdle();

    expect(bobRoom.isBroadcaster).toBe(true);
    expect(aliceRoom.isBroadcaster).toBe(false);
    expect(bobRoom.epoch).toBe(2);

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('watchdog does not interrupt active WebRTC negotiation once SDP answer is received', async () => {
    const world = new MockEnvironment(clock);
    const bobTimerClock = new MockClock({ autoAdvance: false });
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'relayed',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://negotiating-wait.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'negwait-alice',
      'alice',
      { latency: 10 }
    );

    // Give Bob a WebRTC PC whose ICE completes slowly (only when triggered manually),
    // while SDP offer/answer exchange completes normally right away.
    const uiBob = world.createClient({ latency: 10 });
    const netBob = world.createClient({ latency: 10 });
    const keys = await generateUserKeyPair();
    const form = new FormData();
    form.set('username', 'negwait-bob');
    form.set('password', 'pw123456');
    form.set('alias', 'bob');
    form.set('algorithm', keys.algorithm);
    form.set('publicKeyJwk', JSON.stringify(keys.publicKeyJwk));
    form.set('privateKeyJwk', JSON.stringify(keys.privateKeyJwk));
    expect(
      (await uiBob.fetch(`${address}/api/register`, { method: 'POST', body: form }))
        .status
    ).toBe(200);

    let offerCount = 0;
    const deferredIceSends: (() => void)[] = [];
    const OrigBobPC = netBob.RTCPeerConnection;
    const CountingPC = function (this: unknown, config?: RTCConfiguration) {
      const pc = new OrigBobPC(config);
      const origCreateOffer = pc.createOffer.bind(pc);
      pc.createOffer = async () => {
        offerCount++;
        return origCreateOffer();
      };
      return pc;
    } as unknown as typeof OrigBobPC;

    const OrigBobWs = netBob.WebSocket;
    class DeferredIceWs extends OrigBobWs {
      override send(data: string | Buffer): void {
        if (typeof data === 'string') {
          const msg = JSON.parse(data) as { type?: string };
          if (msg.type === 'signal.ice') {
            deferredIceSends.push(() => super.send(data));
            return;
          }
        }
        super.send(data);
      }
    }

    const bobSdk = new LobbyClient({
      serverUrl: address,
      fetch: netBob.fetch.bind(netBob),
      WebSocket: DeferredIceWs,
      RTCPeerConnection: CountingPC,
      clock: bobTimerClock.api(),
      broadcasterConnectWatchdogMs: 1_000,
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
      name: 'Slow ICE Negotiation Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bobSdk.joinRoom({ roomId: created.id });
    for (
      let i = 0;
      i < 10 &&
      bobRoom.mesh.getPeerHandshakeState(aliceRoom.clientId) !== 'negotiating';
      i++
    ) {
      await new Promise((r) => setImmediate(r));
      await clock.advanceUntilIdle();
    }

    // SDP offer/answer succeeded, so Bob is actively 'negotiating' ICE!
    expect(bobRoom.mesh.getPeerHandshakeState(aliceRoom.clientId)).toBe(
      'negotiating'
    );
    const initialOffers = offerCount;

    // Advance past BOTH watchdog phases (5x watchdog interval): watchdog MUST NOT
    // re-offer or prematurely force WS relay while ICE is actively negotiating!
    await bobTimerClock.advanceBy(5_000);
    await clock.advanceUntilIdle();
    expect(offerCount).toBe(initialOffers);
    expect(bobRoom.mesh.isPeerRelayed(aliceRoom.clientId)).toBe(false);
    expect(bobRoom.mesh.getPeerHandshakeState(aliceRoom.clientId)).toBe(
      'negotiating'
    );

    // Now let the slow ICE candidates finish -> direct P2P WebRTC connects cleanly!
    for (const run of deferredIceSends.splice(0)) run();
    await bobRoom.waitForBroadcaster();
    expect(bobRoom.mesh.isPeerReady(aliceRoom.clientId)).toBe(true);
    expect(bobRoom.mesh.isPeerRelayed(aliceRoom.clientId)).toBe(false);

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('voluntary broadcaster handoff with asymmetric WS latency keeps concurrent ordered writes lossless and identical across peers', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://handoff-overlap.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'overlap-alice',
      'alice',
      { latency: 10 }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'overlap-bob',
      'bob',
      { latency: 10 }
    );
    // Give Cathy much higher latency so Bob receives `broadcaster.assigned`
    // and starts sequencing epoch-2 moves while Cathy still thinks Alice is broadcaster!
    const cathy = await createPlayer(
      world,
      address,
      baseUrl,
      'overlap-cathy',
      'cathy',
      { latency: 180 }
    );

    for (const persistenceMode of ['p2p_only', 'persisted'] as const) {
      const created = await alice.sdk.createRoom({
        name: `Overlap Handoff (${persistenceMode})`,
        visibility: 'public',
        persistenceMode,
      });

      const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
      const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
      const cathyRoom = await cathy.sdk.joinRoom({ roomId: created.id });

      const defaults = { log: [] as string[] };
      const aliceState = aliceRoom.defineState(defaults);
      const bobState = bobRoom.defineState(defaults);
      const cathyState = cathyRoom.defineState(defaults);

      await Promise.all([aliceState.ready, bobState.ready, cathyState.ready]);
      await Promise.all([
        aliceRoom.waitForMesh([
          aliceRoom.clientId,
          bobRoom.clientId,
          cathyRoom.clientId,
        ]),
        bobRoom.waitForMesh([
          aliceRoom.clientId,
          bobRoom.clientId,
          cathyRoom.clientId,
        ]),
        cathyRoom.waitForMesh([
          aliceRoom.clientId,
          bobRoom.clientId,
          cathyRoom.clientId,
        ]),
      ]);

      await aliceState.ordered.log.push('init');
      await clock.advanceUntilIdle();

      // Start voluntary handoff Alice -> Bob, and IMMEDIATELY hammer ordered writes
      // from all 3 peers across the exact overlap window before Cathy learns of Bob!
      const transferPromise = aliceRoom.transferBroadcaster(
        bobRoom.clientId,
        'manual'
      );
      const opPromises = [
        aliceState.ordered.log.push('alice-during-handoff-1'),
        cathyState.ordered.log.push('cathy-to-old-bc-1'),
        bobState.ordered.log.push('bob-during-handoff-1'),
        cathyState.ordered.log.push('cathy-to-old-bc-2'),
        aliceState.ordered.log.push('alice-during-handoff-2'),
        bobState.ordered.log.push('bob-during-handoff-2'),
      ];

      await transferPromise;
      await Promise.all(opPromises);
      await clock.advanceUntilIdle();
      await Promise.all([
        aliceState.flush(),
        bobState.flush(),
        cathyState.flush(),
      ]);

      expect(bobRoom.isBroadcaster).toBe(true);
      expect(aliceRoom.isBroadcaster).toBe(false);
      expect(cathyRoom.broadcasterClientId).toBe(bobRoom.clientId);

      const expectedItems = [
        'init',
        'alice-during-handoff-1',
        'alice-during-handoff-2',
        'bob-during-handoff-1',
        'bob-during-handoff-2',
        'cathy-to-old-bc-1',
        'cathy-to-old-bc-2',
      ];
      const aliceLog = aliceState.log.get();
      const bobLog = bobState.log.get();
      const cathyLog = cathyState.log.get();

      // Every peer has ALL 7 entries in the exact same strict order (zero divergence, zero loss)!
      expect(aliceLog).toEqual(bobLog);
      expect(cathyLog).toEqual(bobLog);
      expect([...bobLog].sort()).toEqual([...expectedItems].sort());

      await Promise.all([
        aliceRoom.leave(),
        bobRoom.leave(),
        cathyRoom.leave(),
      ]);
    }

    await server.close();
  });

  test('rejected voluntary broadcaster transfer resumes cleanly without losing deferred proposals', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      broadcasterSwitchCooldownMs: 60_000,
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://handoff-reject.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'reject-alice',
      'alice',
      { latency: 20 }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'reject-bob',
      'bob',
      { latency: 20 }
    );

    const created = await alice.sdk.createRoom({
      name: 'Rejected Transfer Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const aliceState = aliceRoom.defineState({ log: [] as string[] });
    const bobState = bobRoom.defineState({ log: [] as string[] });
    await Promise.all([aliceState.ready, bobState.ready]);
    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);

    // Trigger a 'better-connectivity' transfer immediately while the 60s server cooldown
    // is active -> server rejects with 429! While in flight, both peers queue ordered writes.
    const rejectedTransfer = aliceRoom.transferBroadcaster(
      bobRoom.clientId,
      'better-connectivity'
    );
    const pAlice = aliceState.ordered.log.push('alice-while-quiesced');
    const pBob = bobState.ordered.log.push('bob-while-quiesced');

    await expect(rejectedTransfer).rejects.toThrow(/cooldown/i);
    await Promise.all([pAlice, pBob]);
    await clock.advanceUntilIdle();

    // Alice stayed broadcaster and sequenced both deferred writes cleanly!
    expect(aliceRoom.isBroadcaster).toBe(true);
    expect(aliceState.log.get()).toEqual(bobState.log.get());
    expect([...aliceState.log.get()].sort()).toEqual([
      'alice-while-quiesced',
      'bob-while-quiesced',
    ]);

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('non-broadcaster drops stale lower-epoch ordered.events and recovers cleanly from split-epoch seq collision', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://split-epoch-collision.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'splitcol-alice',
      'alice',
      { latency: 10 }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'splitcol-bob',
      'bob',
      { latency: 10 }
    );
    const cathy = await createPlayer(
      world,
      address,
      baseUrl,
      'splitcol-cathy',
      'cathy',
      { latency: 10 }
    );

    const created = await alice.sdk.createRoom({
      name: 'Split-Epoch Collision Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
      signingMode: 'none',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const cathyRoom = await cathy.sdk.joinRoom({ roomId: created.id });

    const defaults = { log: [] as string[], score: 0 };
    const aliceState = aliceRoom.defineState(defaults);
    const bobState = bobRoom.defineState(defaults);
    const cathyState = cathyRoom.defineState(defaults);

    await Promise.all([aliceState.ready, bobState.ready, cathyState.ready]);
    await Promise.all([
      aliceRoom.waitForMesh([
        aliceRoom.clientId,
        bobRoom.clientId,
        cathyRoom.clientId,
      ]),
      bobRoom.waitForMesh([
        aliceRoom.clientId,
        bobRoom.clientId,
        cathyRoom.clientId,
      ]),
      cathyRoom.waitForMesh([
        aliceRoom.clientId,
        bobRoom.clientId,
        cathyRoom.clientId,
      ]),
    ]);

    // 1. All 3 peers apply seq=1 cleanly under epoch=1 (Alice).
    await aliceState.ordered.log.push('shared-seq-1');
    await clock.advanceUntilIdle();
    expect(bobState.log.get()).toEqual(['shared-seq-1']);
    expect(cathyState.log.get()).toEqual(['shared-seq-1']);

    // 2. Simulate an abrupt crash failover where Alice delivered an orphaned epoch=1, seq=2
    //    ordered.event ONLY to Cathy (never reaching Bob) right before Alice went away!
    aliceRoom.mesh.sendTo(cathyRoom.clientId, 'ordered', {
      kind: 'ordered.event',
      epoch: 1,
      seq: 2,
      hlc: { physical: Math.round(clock.now()) + 1, logical: 0, nodeId: aliceRoom.clientId },
      envelope: {
        senderId: aliceRoom.userId,
        payload: {
          op: 'push',
          opId: 'orphaned-epoch1-seq2',
          path: ['log'],
          item: 'ORPHANED_EPOCH1_EVENT',
          baseSeq: 1,
          hlc: { physical: Math.round(clock.now()), logical: 0, nodeId: aliceRoom.clientId },
        },
      },
    });
    await clock.advanceUntilIdle();
    // Cathy temporarily applied the orphaned epoch-1 event at seq=2, while Bob only has seq=1.
    expect(cathyState.log.get()).toEqual([
      'shared-seq-1',
      'ORPHANED_EPOCH1_EVENT',
    ]);
    expect(bobState.log.get()).toEqual(['shared-seq-1']);

    // 3. Hand off to Bob (epoch 2). Bob sequences authoritative seq=2 and seq=3.
    await aliceRoom.transferBroadcaster(bobRoom.clientId, 'manual');
    await clock.advanceUntilIdle();
    expect(bobRoom.isBroadcaster).toBe(true);
    expect(bobRoom.epoch).toBe(2);

    await bobState.ordered.log.push('authoritative-epoch2-seq2');
    await bobState.ordered.log.push('authoritative-epoch2-seq3');
    await clock.advanceUntilIdle();
    await Promise.all([bobState.flush(), cathyState.flush()]);

    // Cathy detected the epoch-1 vs epoch-2 seq=2 collision, pulled Bob's authoritative
    // snapshot, discarded the orphaned epoch-1 event, and converged 100% with Bob!
    expect(bobState.log.get()).toEqual([
      'shared-seq-1',
      'authoritative-epoch2-seq2',
      'authoritative-epoch2-seq3',
    ]);
    expect(cathyState.log.get()).toEqual(bobState.log.get());

    // 4. Any late/stale epoch-1 ordered.event arriving at Cathy now is strictly dropped!
    aliceRoom.mesh.sendTo(cathyRoom.clientId, 'ordered', {
      kind: 'ordered.event',
      epoch: 1,
      seq: 4,
      hlc: { physical: Math.round(clock.now()) + 10, logical: 0, nodeId: aliceRoom.clientId },
      envelope: {
        senderId: aliceRoom.userId,
        payload: {
          op: 'push',
          opId: 'stale-late-epoch1-seq4',
          path: ['log'],
          item: 'STALE_EPOCH1_SHOULD_BE_DROPPED',
          baseSeq: 3,
          hlc: { physical: Math.round(clock.now()) + 9, logical: 0, nodeId: aliceRoom.clientId },
        },
      },
    });
    await clock.advanceUntilIdle();
    expect(cathyState.log.get()).toEqual(bobState.log.get());

    await Promise.all([
      aliceRoom.leave(),
      bobRoom.leave(),
      cathyRoom.leave(),
    ]);
    await server.close();
  });

  test('detached broadcasterOnlyWs peer learns of voluntary handoff via P2P notice without double-applying add(1)', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://detached-handoff.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'detho-alice',
      'alice',
      { latency: 10 }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'detho-bob',
      'bob',
      { latency: 10 }
    );
    const cathy = await createPlayer(
      world,
      address,
      baseUrl,
      'detho-cathy',
      'cathy',
      { latency: 10, broadcasterOnlyWs: true }
    );

    const created = await alice.sdk.createRoom({
      name: 'Detached Handoff Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const cathyRoom = await cathy.sdk.joinRoom({ roomId: created.id });

    const defaults = { score: 0, log: [] as string[] };
    const aliceState = aliceRoom.defineState(defaults);
    const bobState = bobRoom.defineState(defaults);
    const cathyState = cathyRoom.defineState(defaults);

    await Promise.all([aliceState.ready, bobState.ready, cathyState.ready]);
    await Promise.all([
      aliceRoom.waitForMesh([
        aliceRoom.clientId,
        bobRoom.clientId,
        cathyRoom.clientId,
      ]),
      bobRoom.waitForMesh([
        aliceRoom.clientId,
        bobRoom.clientId,
        cathyRoom.clientId,
      ]),
      cathyRoom.waitForMesh([
        aliceRoom.clientId,
        bobRoom.clientId,
        cathyRoom.clientId,
      ]),
    ]);

    // Cathy has detached her WebSocket (broadcasterOnlyWs: true).
    expect(cathyRoom.isServerWsConnected).toBe(false);

    // Start voluntary handoff Alice -> Bob while detached Cathy sends ordered add(1)!
    const transferPromise = aliceRoom.transferBroadcaster(
      bobRoom.clientId,
      'manual'
    );
    const cathyAdd = cathyState.ordered.score.add(1);
    const bobAdd = bobState.ordered.score.add(10);

    await transferPromise;
    await Promise.all([cathyAdd, bobAdd]);
    await clock.advanceUntilIdle();
    await Promise.all([
      aliceState.flush(),
      bobState.flush(),
      cathyState.flush(),
    ]);

    // Cathy learned of Bob via Alice's P2P handoff notice while remaining detached,
    // resent her pending add(1) once, and all 3 peers converged to exact score 11!
    expect(cathyRoom.isServerWsConnected).toBe(false);
    expect(cathyRoom.broadcasterClientId).toBe(bobRoom.clientId);
    expect(cathyRoom.epoch).toBe(2);
    expect(aliceState.score.get()).toBe(11);
    expect(bobState.score.get()).toBe(11);
    expect(cathyState.score.get()).toBe(11);

    await Promise.all([
      aliceRoom.leave(),
      bobRoom.leave(),
      cathyRoom.leave(),
    ]);
    await server.close();
  });

  test('ignores spoofed P2P handoff notices and future-epoch ordered.events from non-broadcaster peers', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://spoof-epoch.example';

    const alice = await createPlayer(
      world,
      address,
      baseUrl,
      'spoof-alice',
      'alice',
      { latency: 10 }
    );
    const bob = await createPlayer(
      world,
      address,
      baseUrl,
      'spoof-bob',
      'bob',
      { latency: 10 }
    );
    const cathy = await createPlayer(
      world,
      address,
      baseUrl,
      'spoof-cathy',
      'cathy',
      { latency: 10 }
    );

    const created = await alice.sdk.createRoom({
      name: 'Spoof Guard Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
      signingMode: 'none',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const cathyRoom = await cathy.sdk.joinRoom({ roomId: created.id });

    const aliceState = aliceRoom.defineState({ log: [] as string[] });
    const bobState = bobRoom.defineState({ log: [] as string[] });
    const cathyState = cathyRoom.defineState({ log: [] as string[] });
    await Promise.all([aliceState.ready, bobState.ready, cathyState.ready]);
    await Promise.all([
      aliceRoom.waitForMesh([
        aliceRoom.clientId,
        bobRoom.clientId,
        cathyRoom.clientId,
      ]),
      bobRoom.waitForMesh([
        aliceRoom.clientId,
        bobRoom.clientId,
        cathyRoom.clientId,
      ]),
      cathyRoom.waitForMesh([
        aliceRoom.clientId,
        bobRoom.clientId,
        cathyRoom.clientId,
      ]),
    ]);

    // Rogue non-broadcaster Bob sends both a fake P2P handoff notice and a fake epoch=999 event.
    bobRoom.mesh.sendTo(cathyRoom.clientId, 'ordered', {
      __lobbyBroadcaster: 'handoff',
      broadcasterClientId: bobRoom.clientId,
      epoch: 999,
    });
    bobRoom.mesh.sendTo(cathyRoom.clientId, 'ordered', {
      kind: 'ordered.event',
      epoch: 999,
      seq: 1,
      hlc: { physical: Math.round(clock.now()) + 1, logical: 0, nodeId: bobRoom.clientId },
      envelope: {
        senderId: bobRoom.userId,
        payload: {
          op: 'push',
          opId: 'spoofed-epoch-999',
          path: ['log'],
          item: 'SPOOFED_ITEM',
          baseSeq: 0,
          hlc: { physical: Math.round(clock.now()), logical: 0, nodeId: bobRoom.clientId },
        },
      },
    });
    await clock.advanceUntilIdle();

    // Cathy completely ignored Bob's spoofed handoff & epoch-999 event!
    expect(cathyRoom.broadcasterClientId).toBe(aliceRoom.clientId);
    expect(cathyRoom.epoch).toBe(1);
    expect(cathyState.log.get()).toEqual([]);

    // Real epoch-1 ordered events from Alice continue working normally!
    await aliceState.ordered.log.push('legit-epoch-1');
    await clock.advanceUntilIdle();
    expect(cathyState.log.get()).toEqual(['legit-epoch-1']);

    await Promise.all([
      aliceRoom.leave(),
      bobRoom.leave(),
      cathyRoom.leave(),
    ]);
    await server.close();
  });
});
