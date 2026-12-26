import { beforeAll, describe, expect, test } from '@jest/globals';
import { generateUserKeyPair } from '../../src/common/crypto.ts';
import {
  LobbyClient,
  type LobbyClientConfig,
} from '../../src/library/index.ts';
import type {
  AudioContextLike,
  AudioNodeLike,
  GainNodeLike,
  MediaStreamLike,
  MediaStreamTrackLike,
  StereoPannerNodeLike,
} from '../../src/common/interfaces.ts';
import type { MockClock } from '../mock/clock.ts';
import { MockEnvironment, type MockClient } from '../mock/environment.ts';
import { clock, createLobbyServer, lobbyDb } from '../mock/lobby.ts';

class MockTrack implements MediaStreamTrackLike {
  id: string;
  kind: string;
  enabled: boolean = true;
  stopped: boolean = false;
  #listeners: Map<string, Set<() => void>> = new Map();

  constructor(id: string, kind: 'audio' | 'video') {
    this.id = id;
    this.kind = kind;
  }

  stop(): void {
    this.stopped = true;
  }

  clone(): MediaStreamTrackLike {
    return new MockTrack(`${this.id}-clone`, this.kind as 'audio' | 'video');
  }

  addEventListener(type: string, listener: () => void): void {
    let set = this.#listeners.get(type);
    if (!set) {
      set = new Set();
      this.#listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.#listeners.get(type)?.delete(listener);
  }
}

function createMockAudioStream(id: string): {
  stream: MediaStreamLike;
  track: MockTrack;
} {
  const track = new MockTrack(`${id}-audio`, 'audio');
  return {
    track,
    stream: {
      id,
      getTracks: () => [track],
      getAudioTracks: () => [track],
      getVideoTracks: () => [],
    },
  };
}

function createMockVideoStream(id: string): {
  stream: MediaStreamLike;
  videoTrack: MockTrack;
} {
  const videoTrack = new MockTrack(`${id}-video`, 'video');
  return {
    videoTrack,
    stream: {
      id,
      getTracks: () => [videoTrack],
      getAudioTracks: () => [],
      getVideoTracks: () => [videoTrack],
    },
  };
}

class MockAudioContext implements AudioContextLike {
  state: 'suspended' | 'running' | 'closed' = 'running';
  destination: AudioNodeLike = { connect: () => {} };
  gainNodes: Map<string, GainNodeLike> = new Map();
  #lastStreamId: string = '';

  createMediaStreamSource(stream: MediaStreamLike): AudioNodeLike {
    this.#lastStreamId = stream.id;
    return { connect: () => {}, disconnect: () => {} };
  }

  createAnalyser() {
    return {
      fftSize: 256,
      connect: () => {},
      disconnect: () => {},
      getFloatTimeDomainData: (arr: Float32Array) => {
        arr.fill(0);
      },
    };
  }

  createGain(): GainNodeLike {
    const node: GainNodeLike = {
      gain: { value: 1 },
      connect: () => {},
      disconnect: () => {},
    };
    this.gainNodes.set(this.#lastStreamId, node);
    return node;
  }

  createStereoPanner(): StereoPannerNodeLike {
    return {
      pan: { value: 0 },
      connect: () => {},
      disconnect: () => {},
    };
  }

  async resume(): Promise<void> {
    this.state = 'running';
  }

  async close(): Promise<void> {
    this.state = 'closed';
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
    clockApi?: ReturnType<MockClock['api']>;
    getUserMedia?: LobbyClientConfig['getUserMedia'];
    createAudioContext?: LobbyClientConfig['createAudioContext'];
    extraConfig?: Partial<LobbyClientConfig>;
  } = {}
): Promise<{
  sdk: LobbyClient;
  netClient: MockClient;
  audioCtx: MockAudioContext;
}> {
  const uiClient = world.createClient({ latency: options.latency ?? 10 });
  const netClient = world.createClient({ latency: options.latency ?? 10 });
  const audioCtx = new MockAudioContext();

  const keys = await generateUserKeyPair();
  const regForm = new FormData();
  regForm.set('username', username);
  regForm.set('password', 'Password123!');
  regForm.set('email', `${username}@example.com`);
  regForm.set('alias', alias.toLowerCase());
  regForm.set('kid', keys.kid);
  regForm.set('algorithm', keys.algorithm);
  regForm.set('publicKeyJwk', JSON.stringify(keys.publicKeyJwk));
  regForm.set('privateKeyJwk', JSON.stringify(keys.privateKeyJwk));

  const reg = await uiClient.fetch(`${address}/api/register`, {
    method: 'POST',
    body: regForm,
  });
  expect(reg.status).toBe(200);

  const sdk = new LobbyClient({
    serverUrl: address,
    baseUrl,
    fetch: netClient.fetch.bind(netClient),
    WebSocket: netClient.WebSocket,
    RTCPeerConnection: netClient.RTCPeerConnection,
    clock: options.clockApi ?? world.clock.api(),
    getUserMedia:
      options.getUserMedia ??
      (async () => createMockAudioStream(`mic-${username}`).stream),
    createAudioContext: options.createAudioContext ?? (() => audioCtx),
    ...options.extraConfig,
  });

  const redirectUri = `${baseUrl}/cb`;
  const authReq = await sdk.buildAuthorizeUrl({
    redirectUri,
    scopes: ['profile', 'rooms'],
  });
  const params = new URL(
    authReq.url.replace('/#authorize?', '/authorize?')
  ).searchParams;
  const auth = await uiClient.fetch(`${address}/api/auth/authorize`, {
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
  expect(auth.status).toBe(200);
  const { code } = (await auth.json()) as { code: string };

  await sdk.exchangeAuthCode({
    code,
    redirectUri,
    codeVerifier: authReq.codeVerifier,
  });
  return { sdk, netClient, audioCtx };
}

describe('Media retry, P2P media track relay, and connectivity-aware broadcaster election', () => {
  beforeAll(async () => {
    await lobbyDb.initialized;
  }, 15_000);

  test('VoiceChat recovers from getUserMedia startup race and transient non-broadcaster media failure via PeerMesh retries', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://media-retry.example';

    let resolveBobMic!: (stream: MediaStreamLike) => void;
    const bobMicPromise = new Promise<MediaStreamLike>((resolve) => {
      resolveBobMic = resolve;
    });

    const alice = await createPlayer(world, address, baseUrl, 'mr-alice', 'Alice', {
      latency: 10,
      extraConfig: { mediaRetryBaseDelayMs: 50, mediaMaxDirectRetries: 2 },
    });
    const bob = await createPlayer(world, address, baseUrl, 'mr-bob', 'Bob', {
      latency: 10,
      getUserMedia: () => bobMicPromise,
      extraConfig: { mediaRetryBaseDelayMs: 50, mediaMaxDirectRetries: 2 },
    });
    const cathy = await createPlayer(world, address, baseUrl, 'mr-cathy', 'Cathy', {
      latency: 10,
      extraConfig: { mediaRetryBaseDelayMs: 50, mediaMaxDirectRetries: 2 },
    });

    const created = await alice.sdk.createRoom({
      name: 'Voice Retry Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const [aliceRoom, bobRoom, cathyRoom] = await Promise.all([
      alice.sdk.joinRoom({ roomId: created.id }),
      bob.sdk.joinRoom({ roomId: created.id }),
      cathy.sdk.joinRoom({ roomId: created.id }),
    ]);
    const allIds = [aliceRoom.clientId, bobRoom.clientId, cathyRoom.clientId];
    await Promise.all([
      aliceRoom.waitForMesh(allIds),
      bobRoom.waitForMesh(allIds),
      cathyRoom.waitForMesh(allIds),
    ]);

    // 1. Start Bob's connect() while getUserMedia() is still pending, while Alice and Cathy connect first.
    const bobConnectPending = bobRoom.voice.connect({
      mode: 'open',
      vadAutoPoll: false,
    });
    await Promise.all([
      aliceRoom.voice.connect({ mode: 'open', vadAutoPoll: false }),
      cathyRoom.voice.connect({ mode: 'open', vadAutoPoll: false }),
    ]);
    await clock.advanceUntilIdle();

    // Now resolve Bob's getUserMedia() — buffered/re-solicited offers must connect everyone cleanly.
    resolveBobMic(createMockAudioStream('mic-mr-bob').stream);
    await bobConnectPending;
    await Promise.all([
      aliceRoom.voice.waitForVoicePeers([bobRoom.clientId, cathyRoom.clientId]),
      bobRoom.voice.waitForVoicePeers([aliceRoom.clientId, cathyRoom.clientId]),
      cathyRoom.voice.waitForVoicePeers([aliceRoom.clientId, bobRoom.clientId]),
    ]);

    // 2. Drop media ONLY between non-broadcasters Bob and Cathy while transiently blocking media.
    // Neither is the broadcaster (Alice is broadcaster), so PeerMesh retries must recover them automatically!
    world.blockWebRTC(bob.netClient, cathy.netClient, true, 'media');
    expect(world.dropWebRTC(bob.netClient, cathy.netClient, 'failed', 'media')).toBe(1);

    // Unblock direct media before retry #2 completes, then wait for automatic recovery.
    world.blockWebRTC(bob.netClient, cathy.netClient, false, 'media');
    await Promise.all([
      bobRoom.voice.waitForVoicePeers([cathyRoom.clientId]),
      cathyRoom.voice.waitForVoicePeers([bobRoom.clientId]),
    ]);

    expect(bobRoom.voice.getPeerAudioState(cathyRoom.clientId).connected).toBe(true);
    expect(bobRoom.voice.getPeerAudioState(cathyRoom.clientId).relayed).toBe(false);
    expect(cathyRoom.voice.getPeerAudioState(bobRoom.clientId).connected).toBe(true);
    expect(cathyRoom.voice.getPeerAudioState(bobRoom.clientId).relayed).toBe(false);

    await Promise.all([aliceRoom.leave(), bobRoom.leave(), cathyRoom.leave()]);
    await server.close();
  });

  test('VoiceChat automatically falls back to lowest-RTT P2P audio track relay when direct media is blocked, preserves per-peer controls, tracks relayed media bytes, and fails over if relay leaves', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://voice-relay.example';

    const fastOpts = { mediaRetryBaseDelayMs: 30, mediaMaxDirectRetries: 1 };
    const alice = await createPlayer(world, address, baseUrl, 'vr-alice', 'Alice', {
      latency: 10,
      extraConfig: fastOpts,
    });
    const bob = await createPlayer(world, address, baseUrl, 'vr-bob', 'Bob', {
      latency: 10,
      extraConfig: fastOpts,
    });
    const cathy = await createPlayer(world, address, baseUrl, 'vr-cathy', 'Cathy', {
      latency: 10,
      extraConfig: fastOpts,
    });
    const donald = await createPlayer(world, address, baseUrl, 'vr-donald', 'Donald', {
      latency: 10,
      extraConfig: fastOpts,
    });

    // Make Cathy much lower RTT to Bob and Donald than Alice (so Cathy is chosen over Alice as relay,
    // even though Alice is the broadcaster).
    bob.netClient.setLatencyTo(cathy.netClient, 5);
    cathy.netClient.setLatencyTo(bob.netClient, 5);
    donald.netClient.setLatencyTo(cathy.netClient, 5);
    cathy.netClient.setLatencyTo(donald.netClient, 5);

    bob.netClient.setLatencyTo(alice.netClient, 80);
    alice.netClient.setLatencyTo(bob.netClient, 80);
    donald.netClient.setLatencyTo(alice.netClient, 80);
    alice.netClient.setLatencyTo(donald.netClient, 80);

    // Permanently block direct media between Bob and Donald (simulating symmetric NATs).
    world.blockWebRTC(bob.netClient, donald.netClient, true, 'media');

    const created = await alice.sdk.createRoom({
      name: 'Voice Relay Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const [aliceRoom, bobRoom, cathyRoom, donaldRoom] = await Promise.all([
      alice.sdk.joinRoom({ roomId: created.id }),
      bob.sdk.joinRoom({ roomId: created.id }),
      cathy.sdk.joinRoom({ roomId: created.id }),
      donald.sdk.joinRoom({ roomId: created.id }),
    ]);
    const allIds = [
      aliceRoom.clientId,
      bobRoom.clientId,
      cathyRoom.clientId,
      donaldRoom.clientId,
    ];
    await Promise.all([
      aliceRoom.waitForMesh(allIds),
      bobRoom.waitForMesh(allIds),
      cathyRoom.waitForMesh(allIds),
      donaldRoom.waitForMesh(allIds),
    ]);

    // Exchange peer pings so all clients know the pairwise RTT matrix before voice connects.
    for (let i = 0; i < 3; i++) {
      aliceRoom.sendPeerPing();
      bobRoom.sendPeerPing();
      cathyRoom.sendPeerPing();
      donaldRoom.sendPeerPing();
      await clock.advanceUntilIdle();
    }

    const bobReceivedTracks: string[] = [];
    bobRoom.voice.on('peertrack', (id) => bobReceivedTracks.push(id));

    await Promise.all([
      aliceRoom.voice.connect({ mode: 'open', vadAutoPoll: false }),
      bobRoom.voice.connect({ mode: 'open', vadAutoPoll: false }),
      cathyRoom.voice.connect({ mode: 'open', vadAutoPoll: false }),
      donaldRoom.voice.connect({ mode: 'open', vadAutoPoll: false }),
    ]);

    await Promise.all([
      bobRoom.voice.waitForVoicePeers([donaldRoom.clientId]),
      donaldRoom.voice.waitForVoicePeers([bobRoom.clientId]),
    ]);
    await clock.advanceUntilIdle();

    // Bob and Donald should both be connected via Cathy (lowest 2-hop RTT: 20ms vs Alice's 320ms).
    const bobViewOfDonald = bobRoom.voice.getPeerAudioState(donaldRoom.clientId);
    const donaldViewOfBob = donaldRoom.voice.getPeerAudioState(bobRoom.clientId);
    expect(bobViewOfDonald.connected).toBe(true);
    expect(bobViewOfDonald.relayed).toBe(true);
    expect(bobViewOfDonald.relayedBy).toBe(cathyRoom.clientId);
    expect(donaldViewOfBob.connected).toBe(true);
    expect(donaldViewOfBob.relayed).toBe(true);
    expect(donaldViewOfBob.relayedBy).toBe(cathyRoom.clientId);
    expect(bobReceivedTracks).toContain(donaldRoom.clientId);

    // Per-peer volume and mute controls still apply to the relayed peer!
    bobRoom.voice.setPeerAudio(donaldRoom.clientId, { volume: 0.4, muted: false });
    expect(bobRoom.voice.getPeerAudioState(donaldRoom.clientId).effectiveGain).toBeCloseTo(0.4, 2);
    bobRoom.voice.setPeerAudio(donaldRoom.clientId, { muted: true });
    expect(bobRoom.voice.getPeerAudioState(donaldRoom.clientId).effectiveGain).toBe(0);

    // Relay peer Cathy's media bytes telemetry includes forwarded relay PCs.
    expect(cathy.netClient.addMockMediaBytesSent(4_096, bob.netClient)).toBeGreaterThanOrEqual(1);
    const cathyMediaDelta = await cathyRoom.voice.consumeMediaBytesSentDelta();
    expect(cathyMediaDelta).toBeGreaterThanOrEqual(4_096);

    // Now Cathy leaves — Bob and Donald must automatically fail over to relay through Alice!
    await cathyRoom.leave();
    await clock.advanceUntilIdle();
    await Promise.all([
      bobRoom.voice.waitForVoicePeers([donaldRoom.clientId]),
      donaldRoom.voice.waitForVoicePeers([bobRoom.clientId]),
    ]);

    expect(bobRoom.voice.getPeerAudioState(donaldRoom.clientId).connected).toBe(true);
    expect(bobRoom.voice.getPeerAudioState(donaldRoom.clientId).relayedBy).toBe(
      aliceRoom.clientId
    );
    expect(donaldRoom.voice.getPeerAudioState(bobRoom.clientId).connected).toBe(true);
    expect(donaldRoom.voice.getPeerAudioState(bobRoom.clientId).relayedBy).toBe(
      aliceRoom.clientId
    );

    await Promise.all([aliceRoom.leave(), bobRoom.leave(), donaldRoom.leave()]);
    await server.close();
  });

  test('VideoChat automatically relays video streams through a mutually connected peer when direct media is blocked and fails over on relay leave', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://video-relay.example';

    const fastOpts = { mediaRetryBaseDelayMs: 30, mediaMaxDirectRetries: 1 };
    const alice = await createPlayer(world, address, baseUrl, 'vidr-alice', 'Alice', {
      latency: 10,
      extraConfig: fastOpts,
    });
    const bob = await createPlayer(world, address, baseUrl, 'vidr-bob', 'Bob', {
      latency: 10,
      extraConfig: fastOpts,
    });
    const cathy = await createPlayer(world, address, baseUrl, 'vidr-cathy', 'Cathy', {
      latency: 10,
      extraConfig: fastOpts,
    });
    const donald = await createPlayer(world, address, baseUrl, 'vidr-donald', 'Donald', {
      latency: 10,
      extraConfig: fastOpts,
    });

    // Block direct media between Alice (sharer) and Bob (viewer).
    world.blockWebRTC(alice.netClient, bob.netClient, true, 'media');

    // Make Cathy faster than Donald so Cathy is preferred relay first.
    alice.netClient.setLatencyTo(cathy.netClient, 5);
    cathy.netClient.setLatencyTo(alice.netClient, 5);
    bob.netClient.setLatencyTo(cathy.netClient, 5);
    cathy.netClient.setLatencyTo(bob.netClient, 5);

    alice.netClient.setLatencyTo(donald.netClient, 60);
    donald.netClient.setLatencyTo(alice.netClient, 60);
    bob.netClient.setLatencyTo(donald.netClient, 60);
    donald.netClient.setLatencyTo(bob.netClient, 60);

    const created = await alice.sdk.createRoom({
      name: 'Video Relay Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const [aliceRoom, bobRoom, cathyRoom, donaldRoom] = await Promise.all([
      alice.sdk.joinRoom({ roomId: created.id }),
      bob.sdk.joinRoom({ roomId: created.id }),
      cathy.sdk.joinRoom({ roomId: created.id }),
      donald.sdk.joinRoom({ roomId: created.id }),
    ]);
    const allIds = [
      aliceRoom.clientId,
      bobRoom.clientId,
      cathyRoom.clientId,
      donaldRoom.clientId,
    ];
    await Promise.all([
      aliceRoom.waitForMesh(allIds),
      bobRoom.waitForMesh(allIds),
      cathyRoom.waitForMesh(allIds),
      donaldRoom.waitForMesh(allIds),
    ]);
    for (let i = 0; i < 3; i++) {
      aliceRoom.sendPeerPing();
      bobRoom.sendPeerPing();
      cathyRoom.sendPeerPing();
      donaldRoom.sendPeerPing();
      await clock.advanceUntilIdle();
    }

    const cam = createMockVideoStream('alice-cam');
    await aliceRoom.video.startCamera({ stream: cam.stream });

    // Bob should receive Alice's camera stream relayed via Cathy.
    const bobStreams = await bobRoom.video.waitForStreams((list) =>
      list.some((s) => s.ownerClientId === aliceRoom.clientId && s.kind === 'camera')
    );
    const relayedCam = bobStreams.find(
      (s) => s.ownerClientId === aliceRoom.clientId && s.kind === 'camera'
    );
    expect(relayedCam).toBeDefined();
    expect(relayedCam!.relayedBy).toBe(cathyRoom.clientId);

    // When Cathy leaves, Alice fails over Bob's video relay to Donald.
    await cathyRoom.leave();
    await clock.advanceUntilIdle();
    const afterFailover = await bobRoom.video.waitForStreams((list) =>
      list.some(
        (s) =>
          s.ownerClientId === aliceRoom.clientId &&
          s.kind === 'camera' &&
          s.relayedBy === donaldRoom.clientId
      )
    );
    expect(
      afterFailover.find((s) => s.ownerClientId === aliceRoom.clientId)?.relayedBy
    ).toBe(donaldRoom.clientId);

    // Stopping share removes the relayed stream on Bob.
    aliceRoom.video.stopShare('camera');
    await clock.advanceUntilIdle();
    expect(bobRoom.video.getStreams()).toEqual([]);

    await Promise.all([aliceRoom.leave(), bobRoom.leave(), donaldRoom.leave()]);
    await server.close();
  });

  test('Connectivity-aware broadcaster election enforces hysteresis, confirmation streak, and cooldown before handing off, and uses rankedPeers on disconnect', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      broadcasterSwitchCooldownMs: 30_000,
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://broadcaster-election.example';

    const electionOpts: Partial<LobbyClientConfig> = {
      autoBroadcasterElection: true,
      broadcasterSwitchCooldownMs: 30_000,
      broadcasterSwitchConfirmations: 3,
      broadcasterMinRttImprovementRatio: 0.3,
      broadcasterMinRttImprovementMs: 30,
      autoStatsReporting: false,
    };

    const alice = await createPlayer(world, address, baseUrl, 'be-alice', 'Alice', {
      latency: 10,
      extraConfig: electionOpts,
    });
    const bob = await createPlayer(world, address, baseUrl, 'be-bob', 'Bob', {
      latency: 10,
      extraConfig: electionOpts,
    });
    const cathy = await createPlayer(world, address, baseUrl, 'be-cathy', 'Cathy', {
      latency: 10,
      extraConfig: electionOpts,
    });
    const donald = await createPlayer(world, address, baseUrl, 'be-donald', 'Donald', {
      latency: 10,
      extraConfig: electionOpts,
    });

    // Phase 1: Small RTT advantage for Cathy (below hysteresis bar) — must NOT switch.
    const setSymmetric = (a: MockClient, b: MockClient, ms: number) => {
      a.setLatencyTo(b, ms);
      b.setLatencyTo(a, ms);
    };
    setSymmetric(alice.netClient, bob.netClient, 30);
    setSymmetric(alice.netClient, cathy.netClient, 25);
    setSymmetric(alice.netClient, donald.netClient, 30);
    setSymmetric(cathy.netClient, bob.netClient, 20);
    setSymmetric(cathy.netClient, donald.netClient, 20);
    setSymmetric(bob.netClient, donald.netClient, 25);

    const created = await alice.sdk.createRoom({
      name: 'Election Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const [bobRoom, cathyRoom, donaldRoom] = await Promise.all([
      bob.sdk.joinRoom({ roomId: created.id }),
      cathy.sdk.joinRoom({ roomId: created.id }),
      donald.sdk.joinRoom({ roomId: created.id }),
    ]);
    const allIds = [
      aliceRoom.clientId,
      bobRoom.clientId,
      cathyRoom.clientId,
      donaldRoom.clientId,
    ];
    await Promise.all([
      aliceRoom.waitForMesh(allIds),
      bobRoom.waitForMesh(allIds),
      cathyRoom.waitForMesh(allIds),
      donaldRoom.waitForMesh(allIds),
    ]);
    expect(aliceRoom.isBroadcaster).toBe(true);

    const broadcastAllPings = async () => {
      aliceRoom.sendPeerPing();
      bobRoom.sendPeerPing();
      cathyRoom.sendPeerPing();
      donaldRoom.sendPeerPing();
      await clock.advanceUntilIdle();
    };

    await clock.advanceBy(35_000);
    for (let i = 0; i < 5; i++) {
      await broadcastAllPings();
    }
    // Alice stays broadcaster because Cathy's gain is below 30% / 30ms.
    expect(aliceRoom.broadcasterClientId).toBe(aliceRoom.clientId);

    // Phase 2: Alice's network degrades heavily while Cathy remains central and fast.
    setSymmetric(alice.netClient, bob.netClient, 140);
    setSymmetric(alice.netClient, cathy.netClient, 120);
    setSymmetric(alice.netClient, donald.netClient, 140);
    setSymmetric(cathy.netClient, bob.netClient, 10);
    setSymmetric(cathy.netClient, donald.netClient, 10);
    setSymmetric(bob.netClient, donald.netClient, 40);

    // Refresh gossip so Alice sees the new RTTs.
    bobRoom.sendPeerPing();
    cathyRoom.sendPeerPing();
    donaldRoom.sendPeerPing();
    await clock.advanceUntilIdle();

    // First 2 evaluations build the confirmation streak without switching yet.
    expect(aliceRoom.evaluateBroadcasterElection(true).recommendedBroadcasterId).toBe(
      cathyRoom.clientId
    );
    expect(aliceRoom.broadcasterClientId).toBe(aliceRoom.clientId);
    aliceRoom.evaluateBroadcasterElection(true);
    expect(aliceRoom.broadcasterClientId).toBe(aliceRoom.clientId);

    // 3rd consecutive confirmation triggers clean handoff to Cathy!
    const switchedToCathy = new Promise<void>((resolve) => {
      cathyRoom.onBroadcasterChange((id) => {
        if (id === cathyRoom.clientId) resolve();
      });
    });
    const prevEpoch = aliceRoom.epoch;
    aliceRoom.evaluateBroadcasterElection(true);
    await switchedToCathy;
    await clock.advanceUntilIdle();

    expect(cathyRoom.isBroadcaster).toBe(true);
    expect(aliceRoom.broadcasterClientId).toBe(cathyRoom.clientId);
    expect(bobRoom.broadcasterClientId).toBe(cathyRoom.clientId);
    expect(donaldRoom.broadcasterClientId).toBe(cathyRoom.clientId);
    expect(cathyRoom.epoch).toBe(prevEpoch + 1);

    // Phase 3: Even if Donald suddenly becomes much faster right after the switch,
    // cooldown prevents immediate flapping!
    setSymmetric(cathy.netClient, alice.netClient, 180);
    setSymmetric(cathy.netClient, bob.netClient, 180);
    setSymmetric(cathy.netClient, donald.netClient, 160);
    setSymmetric(donald.netClient, alice.netClient, 10);
    setSymmetric(donald.netClient, bob.netClient, 10);
    for (let i = 0; i < 4; i++) {
      await broadcastAllPings();
    }
    expect(cathyRoom.broadcasterClientId).toBe(cathyRoom.clientId);

    // Phase 4: Report stats (including rankedPeers where Donald is #1 backup),
    // then abruptly disconnect Cathy — server must promote Donald (not Alice/Bob)!
    aliceRoom.sendPeerPing();
    await clock.advanceUntilIdle();
    await cathyRoom.reportStatsNow();
    await clock.advanceUntilIdle();

    const donaldPromoted = new Promise<void>((resolve) => {
      donaldRoom.onBroadcasterChange((id) => {
        if (id === donaldRoom.clientId) resolve();
      });
    });
    await cathyRoom.leave();
    await donaldPromoted;
    await clock.advanceUntilIdle();

    expect(donaldRoom.isBroadcaster).toBe(true);
    expect(aliceRoom.broadcasterClientId).toBe(donaldRoom.clientId);
    expect(bobRoom.broadcasterClientId).toBe(donaldRoom.clientId);

    await Promise.all([aliceRoom.leave(), bobRoom.leave(), donaldRoom.leave()]);
    await server.close();
  });

  test('Broadcaster election promotes a peer with superior direct reachability when incumbent is server-relayed to a peer, and server enforces cooldown on early transfers', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'relayed',
      broadcasterSwitchCooldownMs: 20_000,
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://reachability-election.example';

    const electionOpts: Partial<LobbyClientConfig> = {
      autoBroadcasterElection: true,
      broadcasterSwitchCooldownMs: 20_000,
      broadcasterSwitchConfirmations: 2,
      autoStatsReporting: false,
    };

    const alice = await createPlayer(world, address, baseUrl, 're-alice', 'Alice', {
      latency: 10,
      extraConfig: electionOpts,
    });
    const bob = await createPlayer(world, address, baseUrl, 're-bob', 'Bob', {
      latency: 10,
      extraConfig: electionOpts,
    });
    const cathy = await createPlayer(world, address, baseUrl, 're-cathy', 'Cathy', {
      latency: 10,
      extraConfig: electionOpts,
    });

    // Block all direct WebRTC between Alice and Bob so Alice <-> Bob must use server relay,
    // while Cathy connects directly to both Alice and Bob.
    world.blockWebRTC(alice.netClient, bob.netClient, true, 'all');

    const created = await alice.sdk.createRoom({
      name: 'Reachability Election Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const [bobRoom, cathyRoom] = await Promise.all([
      bob.sdk.joinRoom({ roomId: created.id }),
      cathy.sdk.joinRoom({ roomId: created.id }),
    ]);
    const allIds = [aliceRoom.clientId, bobRoom.clientId, cathyRoom.clientId];
    await Promise.all([
      aliceRoom.waitForMesh(allIds),
      bobRoom.waitForMesh(allIds),
      cathyRoom.waitForMesh(allIds),
    ]);

    expect(aliceRoom.isBroadcaster).toBe(true);
    expect(aliceRoom.mesh.isPeerRelayed(bobRoom.clientId)).toBe(true);
    expect(cathyRoom.mesh.isPeerRelayed(aliceRoom.clientId)).toBe(false);
    expect(cathyRoom.mesh.isPeerRelayed(bobRoom.clientId)).toBe(false);

    // Gossip peer pings (carrying `r: [bob]` from Alice and `r: [alice]` from Bob).
    for (let i = 0; i < 3; i++) {
      aliceRoom.sendPeerPing();
      bobRoom.sendPeerPing();
      cathyRoom.sendPeerPing();
      await clock.advanceUntilIdle();
    }

    // Server rejects non-manual transfer while inside cooldown window.
    await expect(
      aliceRoom.transferBroadcaster(cathyRoom.clientId, 'better-connectivity')
    ).rejects.toThrow(/429/);

    // Evaluation identifies Cathy for better direct reachability (2 direct peers vs Alice's 1).
    const evalResult = aliceRoom.evaluateBroadcasterElection(false);
    expect(evalResult.recommendedBroadcasterId).toBe(cathyRoom.clientId);
    expect(evalResult.reason).toBe('better-reachability');

    // Advance past cooldown and confirm over 2 evaluations -> clean handoff to Cathy.
    await clock.advanceBy(25_000);
    const promoted = new Promise<void>((resolve) => {
      cathyRoom.onBroadcasterChange((id) => {
        if (id === cathyRoom.clientId) resolve();
      });
    });
    aliceRoom.evaluateBroadcasterElection(true);
    expect(aliceRoom.broadcasterClientId).toBe(aliceRoom.clientId);
    aliceRoom.evaluateBroadcasterElection(true);
    await promoted;
    await clock.advanceUntilIdle();

    expect(cathyRoom.isBroadcaster).toBe(true);
    expect(aliceRoom.broadcasterClientId).toBe(cathyRoom.clientId);
    expect(bobRoom.broadcasterClientId).toBe(cathyRoom.clientId);

    await Promise.all([aliceRoom.leave(), bobRoom.leave(), cathyRoom.leave()]);
    await server.close();
  });

  test('VoiceChat and VideoChat automatically retry failed peer media when PeerMesh upgrades from WS relay or on retryFailedPeers()', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'relayed',
      relayBeforeP2p: true,
      limits: { maxCreatedUsersPerIPPerHour: 50 },
    });
    const address = await server.listen();
    const baseUrl = 'https://media-retry-upgrade.example';

    const aliceCam = createMockVideoStream('alice-cam-recover');
    const alice = await createPlayer(world, address, baseUrl, 'mru-alice', 'Alice', {
      latency: 10,
      extraConfig: {
        mediaRetryBaseDelayMs: 50,
        mediaMaxDirectRetries: 1,
        getUserMedia: async (constraints) => {
          if (constraints.video) return aliceCam.stream;
          return createMockAudioStream('mru-alice-mic').stream;
        },
      },
    });
    const bob = await createPlayer(world, address, baseUrl, 'mru-bob', 'Bob', {
      latency: 10,
      extraConfig: {
        mediaRetryBaseDelayMs: 50,
        mediaMaxDirectRetries: 1,
        getUserMedia: async () => createMockAudioStream('mru-bob-mic').stream,
      },
    });

    // Block all WebRTC initially so PeerMesh runs on eager WS relay and
    // both voice and video exhaust their quick retries while blocked.
    world.blockWebRTC(alice.netClient, bob.netClient, true, 'all');

    const created = await alice.sdk.createRoom({
      name: 'Media Upgrade Recovery Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });

    await bobRoom.waitForBroadcaster();
    await clock.advanceBy(200);
    expect(aliceRoom.mesh.isPeerRelayed(bobRoom.clientId)).toBe(true);
    expect(bobRoom.mesh.isPeerRelayed(aliceRoom.clientId)).toBe(true);

    // Join voice and start camera while WebRTC is blocked -> both exhaust retries and fail.
    await Promise.all([
      aliceRoom.voice.connect({ mode: 'open', vadAutoPoll: false }),
      bobRoom.voice.connect({ mode: 'open', vadAutoPoll: false }),
    ]);
    await aliceRoom.video.startCamera();
    await clock.advanceBy(500);

    expect(aliceRoom.voice.getPeerAudioState(bobRoom.clientId).connected).toBe(
      false
    );
    expect(bobRoom.voice.getPeerAudioState(aliceRoom.clientId).connected).toBe(
      false
    );
    expect(
      bobRoom.video.getStreams().filter((s) => !s.isLocal).length
    ).toBe(0);

    // 1. Network recovers -> PeerMesh upgrades from WS relay to direct P2P ->
    // VoiceChat & VideoChat automatically detect onPeerUpgraded and recover media!
    let resolveAliceUpgraded!: () => void;
    const aliceUpgraded = new Promise<void>((r) => {
      resolveAliceUpgraded = r;
    });
    aliceRoom.mesh.onPeerUpgraded(() => resolveAliceUpgraded());
    let resolveBobUpgraded!: () => void;
    const bobUpgraded = new Promise<void>((r) => {
      resolveBobUpgraded = r;
    });
    bobRoom.mesh.onPeerUpgraded(() => resolveBobUpgraded());

    world.blockWebRTC(alice.netClient, bob.netClient, false, 'all');
    aliceRoom.mesh.retryRelayedUpgrades();
    bobRoom.mesh.retryRelayedUpgrades();
    await Promise.all([aliceUpgraded, bobUpgraded]);
    await Promise.all([
      aliceRoom.voice.waitForVoicePeers([bobRoom.clientId]),
      bobRoom.voice.waitForVoicePeers([aliceRoom.clientId]),
    ]);
    await clock.advanceBy(200);

    expect(aliceRoom.voice.getPeerAudioState(bobRoom.clientId).connected).toBe(
      true
    );
    expect(bobRoom.voice.getPeerAudioState(aliceRoom.clientId).connected).toBe(
      true
    );
    expect(
      bobRoom.video.getStreams().some((s) => !s.isLocal && s.kind === 'camera')
    ).toBe(true);

    // 2. Simulate a mid-call media-only drop (DataChannel stays up) where quick
    // media retries exhaust while media is blocked, then wake/online calls retryFailedPeers().
    world.blockWebRTC(alice.netClient, bob.netClient, true, 'media');
    world.dropWebRTC(alice.netClient, bob.netClient, 'failed', 'media');
    await clock.advanceBy(500);

    expect(aliceRoom.voice.getPeerAudioState(bobRoom.clientId).connected).toBe(
      false
    );
    expect(
      bobRoom.video.getStreams().filter((s) => !s.isLocal).length
    ).toBe(0);

    world.blockWebRTC(alice.netClient, bob.netClient, false, 'media');
    bobRoom.voice.retryFailedPeers();
    bobRoom.video.retryFailedPeers();
    await Promise.all([
      aliceRoom.voice.waitForVoicePeers([bobRoom.clientId]),
      bobRoom.voice.waitForVoicePeers([aliceRoom.clientId]),
    ]);
    await clock.advanceBy(200);

    expect(aliceRoom.voice.getPeerAudioState(bobRoom.clientId).connected).toBe(
      true
    );
    expect(bobRoom.voice.getPeerAudioState(aliceRoom.clientId).connected).toBe(
      true
    );
    expect(
      bobRoom.video.getStreams().some((s) => !s.isLocal && s.kind === 'camera')
    ).toBe(true);

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });
});
