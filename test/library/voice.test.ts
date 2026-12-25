import { beforeAll, describe, expect, test } from '@jest/globals';

import { generateUserKeyPair } from '../../src/common/crypto.ts';
import type {
  AnalyserNodeLike,
  AudioContextLike,
  AudioNodeLike,
  BiquadFilterNodeLike,
  GainNodeLike,
  MediaStreamLike,
  MediaStreamTrackLike,
  StereoPannerNodeLike,
} from '../../src/common/interfaces.ts';
import {
  AdaptiveVadTracker,
  computeSpatialMix,
  DEFAULT_ICE_SERVERS,
  enableOpusDtx,
  LobbyClient,
  type SpatialAudioConfig,
} from '../../src/library/index.ts';
import { MockClock } from '../mock/clock.ts';
import { MockEnvironment } from '../mock/environment.ts';
import { clock, createLobbyServer, lobbyDb } from '../mock/lobby.ts';

class MockMediaTrack implements MediaStreamTrackLike {
  readonly id: string;
  readonly kind: string;
  enabled: boolean = true;
  stopped: boolean = false;
  clones: MockMediaTrack[] = [];

  constructor(id: string, kind: string = 'audio') {
    this.id = id;
    this.kind = kind;
  }

  stop(): void {
    this.stopped = true;
  }

  clone(): MockMediaTrack {
    const copy = new MockMediaTrack(`${this.id}-clone-${this.clones.length + 1}`, this.kind);
    copy.enabled = this.enabled;
    this.clones.push(copy);
    return copy;
  }
}

function createMockStream(id: string): {
  stream: MediaStreamLike;
  track: MockMediaTrack;
} {
  const track = new MockMediaTrack(`track-${id}`);
  const stream: MediaStreamLike = {
    id,
    getTracks: () => [track],
    getAudioTracks: () => [track],
  };
  return { stream, track };
}

class MockAudioNode implements AudioNodeLike {
  connections: AudioNodeLike[] = [];
  disconnected: boolean = false;

  connect(destination: AudioNodeLike): AudioNodeLike {
    this.connections.push(destination);
    return destination;
  }

  disconnect(): void {
    this.disconnected = true;
    this.connections = [];
  }
}

class MockGainNode extends MockAudioNode implements GainNodeLike {
  readonly gain = { value: 1 };
}

class MockStereoPannerNode
  extends MockAudioNode
  implements StereoPannerNodeLike
{
  readonly pan = { value: 0 };
}

class MockAnalyserNode extends MockAudioNode implements AnalyserNodeLike {
  fftSize: number = 256;
  #amplitudeProvider: () => number;

  constructor(amplitudeProvider: () => number) {
    super();
    this.#amplitudeProvider = amplitudeProvider;
  }

  getFloatTimeDomainData(array: Float32Array<ArrayBuffer>): void {
    const amp = this.#amplitudeProvider();
    for (let i = 0; i < array.length; i++) {
      array[i] = i % 2 === 0 ? amp : -amp;
    }
  }
}

class MockBiquadFilterNode
  extends MockAudioNode
  implements BiquadFilterNodeLike
{
  type: string = 'lowpass';
  readonly frequency = { value: 350 };
  readonly Q = { value: 1 };
}

class MockAudioContext implements AudioContextLike {
  state: string = 'suspended';
  resumed: boolean = false;
  closed: boolean = false;
  readonly destination: AudioNodeLike = new MockAudioNode();
  readonly gainNodes: MockGainNode[] = [];
  readonly pannerNodes: MockStereoPannerNode[] = [];
  readonly filterNodes: MockBiquadFilterNode[] = [];
  readonly sources: { stream: MediaStreamLike; node: MockAudioNode }[] = [];
  readonly analysers: MockAnalyserNode[] = [];
  sinkId: string = '';
  #amplitudeProvider: () => number;

  constructor(amplitudeProvider: () => number = () => 0) {
    this.#amplitudeProvider = amplitudeProvider;
  }

  async setSinkId(sinkId: string): Promise<void> {
    this.sinkId = sinkId;
  }

  async resume(): Promise<void> {
    this.resumed = true;
    this.state = 'running';
  }

  async close(): Promise<void> {
    this.closed = true;
    this.state = 'closed';
  }

  createMediaStreamSource(stream: MediaStreamLike): AudioNodeLike {
    const node = new MockAudioNode();
    this.sources.push({ stream, node });
    return node;
  }

  createGain(): GainNodeLike {
    const node = new MockGainNode();
    this.gainNodes.push(node);
    return node;
  }

  createStereoPanner(): StereoPannerNodeLike {
    const node = new MockStereoPannerNode();
    this.pannerNodes.push(node);
    return node;
  }

  createBiquadFilter(): BiquadFilterNodeLike {
    const node = new MockBiquadFilterNode();
    this.filterNodes.push(node);
    return node;
  }

  createAnalyser(): AnalyserNodeLike {
    const node = new MockAnalyserNode(this.#amplitudeProvider);
    this.analysers.push(node);
    return node;
  }
}

async function authenticateUser(
  world: MockEnvironment,
  address: string,
  username: string,
  alias: string,
  options: {
    getUserMedia?: () => Promise<MediaStreamLike>;
    createAudioContext?: () => AudioContextLike;
    iceServers?: RTCIceServer[];
    onCreatePc?: (config?: RTCConfiguration) => void;
  } = {}
): Promise<LobbyClient> {
  const uiClient = world.createClient();
  const gameClient = world.createClient();
  const keys = await generateUserKeyPair();
  const formData = new FormData();
  formData.set('username', username);
  formData.set('password', 'supersecret');
  formData.set('alias', alias);
  formData.set('algorithm', keys.algorithm);
  formData.set('publicKeyJwk', JSON.stringify(keys.publicKeyJwk));
  formData.set('privateKeyJwk', JSON.stringify(keys.privateKeyJwk));
  const regResp = await uiClient.fetch(`${address}/api/register`, {
    method: 'POST',
    body: formData,
  });
  expect(regResp.status).toBe(200);

  const BasePC = gameClient.RTCPeerConnection;
  const SpyPC = options.onCreatePc
    ? (class extends BasePC {
        constructor(config?: RTCConfiguration) {
          super(config);
          options.onCreatePc!(config);
        }
      } as typeof BasePC)
    : BasePC;

  const sdk = new LobbyClient({
    serverUrl: address,
    fetch: gameClient.fetch.bind(gameClient),
    WebSocket: gameClient.WebSocket,
    RTCPeerConnection: SpyPC,
    iceServers: options.iceServers,
    clock: world.clock.api(),
    getUserMedia: options.getUserMedia,
    createAudioContext: options.createAudioContext,
  });

  const redirectUri = 'https://voice-game.example/play';
  const authReq = await sdk.buildAuthorizeUrl({
    redirectUri,
    scopes: ['profile', 'rooms'],
  });
  const params = new URL(
    authReq.url.replace('/#authorize?', '/authorize?')
  ).searchParams;
  const approve = await uiClient.fetch(`${address}/api/auth/authorize`, {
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
  expect(approve.status).toBe(200);
  const { code } = (await approve.json()) as { code: string };
  await sdk.exchangeAuthCode({
    code,
    redirectUri,
    codeVerifier: authReq.codeVerifier,
  });
  return sdk;
}

describe('VoiceChat: spatial audio, opt-in WebRTC media, push-to-talk, and VAD', () => {
  beforeAll(async () => {
    await lobbyDb.initialized;
  }, 15_000);

  test('computeSpatialMix calculates stereo left/right pan, listener rotation, and distance fade-out', () => {
    const linearConfig: SpatialAudioConfig = {
      enabled: true,
      distanceModel: 'linear',
      refDistance: 2,
      maxDistance: 22,
      rolloffFactor: 1,
    };

    const originListener = {
      x: 0,
      y: 0,
      z: 0,
      forwardX: 0,
      forwardY: 0,
      forwardZ: -1,
      upX: 0,
      upY: 1,
      upZ: 0,
    };

    // Directly right at refDistance -> full right pan (+1), no attenuation (1).
    expect(
      computeSpatialMix(originListener, { x: 2, y: 0, z: 0 }, linearConfig)
    ).toEqual({ distance: 2, attenuation: 1, pan: 1 });

    // Directly left at midpoint (distance 12 => (12 - 2) / 20 = 0.5 attenuation).
    const leftMid = computeSpatialMix(
      originListener,
      { x: -12, y: 0, z: 0 },
      linearConfig
    );
    expect(leftMid.pan).toBeCloseTo(-1, 5);
    expect(leftMid.attenuation).toBeCloseTo(0.5, 5);

    // Beyond maxDistance -> faded out completely (attenuation = 0).
    const far = computeSpatialMix(
      originListener,
      { x: 0, y: 0, z: -25 },
      linearConfig
    );
    expect(far.pan).toBeCloseTo(0, 5);
    expect(far.attenuation).toBe(0);

    // Turning listener 180 degrees (facing +z) flips right vector to -x!
    const turnedAround = { ...originListener, forwardZ: 1 };
    const flipped = computeSpatialMix(
      turnedAround,
      { x: 5, y: 0, z: 0 },
      linearConfig
    );
    expect(flipped.pan).toBeCloseTo(-1, 5);

    // Inverse & exponential models attenuate smoothly and fade to 0 at maxDistance.
    const invConfig: SpatialAudioConfig = {
      enabled: true,
      distanceModel: 'inverse',
      refDistance: 2,
      maxDistance: 20,
      rolloffFactor: 1,
    };
    expect(
      computeSpatialMix(originListener, { x: 6, y: 0, z: 0 }, invConfig)
        .attenuation
    ).toBeCloseTo(2 / (2 + 4), 5);
    expect(
      computeSpatialMix(originListener, { x: 20, y: 0, z: 0 }, invConfig)
        .attenuation
    ).toBe(0);

    const expConfig: SpatialAudioConfig = {
      enabled: true,
      distanceModel: 'exponential',
      refDistance: 2,
      maxDistance: 20,
      rolloffFactor: 2,
    };
    expect(
      computeSpatialMix(originListener, { x: 4, y: 0, z: 0 }, expConfig)
        .attenuation
    ).toBeCloseTo(0.25, 5);
    expect(
      computeSpatialMix(originListener, { x: 20, y: 0, z: 0 }, expConfig)
        .attenuation
    ).toBe(0);

    // minGain prevents far peers from ever dropping to silence (no cliff at maxDistance).
    const invFloorConfig: SpatialAudioConfig = {
      enabled: true,
      distanceModel: 'inverse',
      refDistance: 2.5,
      maxDistance: 10,
      rolloffFactor: 0.75,
      minGain: 0.3,
    };
    expect(
      computeSpatialMix(originListener, { x: 2.5, y: 0, z: 0 }, invFloorConfig)
        .attenuation
    ).toBeCloseTo(1, 5);
    expect(
      computeSpatialMix(originListener, { x: 10, y: 0, z: 0 }, invFloorConfig)
        .attenuation
    ).toBeCloseTo(2.5 / (2.5 + 0.75 * 7.5), 5);
    expect(
      computeSpatialMix(originListener, { x: 100, y: 0, z: 0 }, invFloorConfig)
        .attenuation
    ).toBeCloseTo(2.5 / (2.5 + 0.75 * 7.5), 5);
    expect(
      computeSpatialMix(
        originListener,
        { x: 100, y: 0, z: 0 },
        { ...invFloorConfig, maxDistance: Number.POSITIVE_INFINITY }
      ).attenuation
    ).toBeCloseTo(0.3, 5);

    // Linear and exponential models also honor minGain floor.
    expect(
      computeSpatialMix(
        originListener,
        { x: 50, y: 0, z: 0 },
        { ...linearConfig, minGain: 0.25 }
      ).attenuation
    ).toBeCloseTo(0.25, 5);
    expect(
      computeSpatialMix(
        originListener,
        { x: 50, y: 0, z: 0 },
        { ...expConfig, minGain: 0.2 }
      ).attenuation
    ).toBeCloseTo(0.2, 5);

    // rolloffFactor === 0 keeps full volume regardless of distance (global voice mode).
    expect(
      computeSpatialMix(
        originListener,
        { x: 500, y: 0, z: 0 },
        { ...invConfig, rolloffFactor: 0 }
      ).attenuation
    ).toBe(1);
  });

  test('opt-in voice connection, push-to-talk, per-peer levels, spatial mixing, receiveOnly, and disconnect', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();

    let aliceMicCalls = 0;
    let bobMicCalls = 0;
    let cathyMicCalls = 0;

    const aliceMic = createMockStream('alice-mic');
    const bobMic = createMockStream('bob-mic');
    const aliceCtx = new MockAudioContext();
    const bobCtx = new MockAudioContext();
    const cathyCtx = new MockAudioContext();

    const aliceSdk = await authenticateUser(
      world,
      address,
      'voice-optin-alice',
      'Alice',
      {
        getUserMedia: async () => {
          aliceMicCalls++;
          return aliceMic.stream;
        },
        createAudioContext: () => aliceCtx,
      }
    );
    const bobSdk = await authenticateUser(
      world,
      address,
      'voice-optin-bob',
      'Bob',
      {
        getUserMedia: async () => {
          bobMicCalls++;
          return bobMic.stream;
        },
        createAudioContext: () => bobCtx,
      }
    );
    const cathySdk = await authenticateUser(
      world,
      address,
      'voice-optin-cathy',
      'Cathy',
      {
        getUserMedia: async () => {
          cathyMicCalls++;
          return createMockStream('unused').stream;
        },
        createAudioContext: () => cathyCtx,
      }
    );

    const created = await aliceSdk.createRoom({
      name: 'Voice Lounge',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const [aliceRoom, bobRoom, cathyRoom] = await Promise.all([
      aliceSdk.joinRoom({ roomId: created.id }),
      bobSdk.joinRoom({ roomId: created.id }),
      cathySdk.joinRoom({ roomId: created.id }),
    ]);
    const allIds = [aliceRoom.clientId, bobRoom.clientId, cathyRoom.clientId];
    await Promise.all([
      aliceRoom.waitForMesh(allIds),
      bobRoom.waitForMesh(allIds),
      cathyRoom.waitForMesh(allIds),
    ]);

    // Voice is strictly opt-in: joining a room does NOT touch the microphone or voice PCs.
    expect(aliceMicCalls).toBe(0);
    expect(bobMicCalls).toBe(0);
    expect(aliceRoom.voice.connected).toBe(false);
    expect(bobRoom.voice.connected).toBe(false);

    // Alice opts into voice in push-to-talk mode; Bob observes her voiceJoined status before joining.
    await aliceRoom.voice.connect({ mode: 'push-to-talk' });
    await clock.advanceUntilIdle();

    expect(aliceMicCalls).toBe(1);
    expect(aliceRoom.voice.connected).toBe(true);
    expect(aliceRoom.voice.isSpeaking).toBe(false);
    expect(aliceMic.track.clones.length).toBe(1);
    const aliceTxTrack = aliceMic.track.clones[0];
    expect(aliceTxTrack.enabled).toBe(false);
    expect(aliceMic.track.enabled).toBe(true);
    expect(bobRoom.voice.getPeerAudioState(aliceRoom.clientId).voiceJoined).toBe(
      true
    );

    // Bob opts into voice in open-mic mode, and Cathy joins receive-only (no mic prompt!).
    await Promise.all([
      bobRoom.voice.connect({ mode: 'open' }),
      cathyRoom.voice.connect({ receiveOnly: true }),
    ]);
    await Promise.all([
      aliceRoom.voice.waitForVoicePeers([bobRoom.clientId, cathyRoom.clientId]),
      bobRoom.voice.waitForVoicePeers([aliceRoom.clientId, cathyRoom.clientId]),
      cathyRoom.voice.waitForVoicePeers([aliceRoom.clientId, bobRoom.clientId]),
    ]);
    await clock.advanceUntilIdle();

    expect(bobMicCalls).toBe(1);
    expect(cathyMicCalls).toBe(0);
    expect(bobRoom.voice.isSpeaking).toBe(true);
    expect(cathyRoom.voice.isSpeaking).toBe(false);
    expect(aliceCtx.resumed).toBe(true);
    // Alice receives Bob's audio track (1 remote audio pipeline); Cathy receives both Alice & Bob!
    expect(aliceCtx.gainNodes.length).toBe(1);
    expect(aliceCtx.pannerNodes.length).toBe(1);
    expect(cathyCtx.gainNodes.length).toBe(2);

    // Push-to-talk toggles Alice's cloned outbound track and notifies Bob!
    aliceRoom.voice.setPushToTalkActive(true);
    await clock.advanceUntilIdle();
    expect(aliceTxTrack.enabled).toBe(true);
    expect(aliceRoom.voice.isSpeaking).toBe(true);
    expect(bobRoom.voice.getPeerAudioState(aliceRoom.clientId).speaking).toBe(
      true
    );

    // Mute overrides push-to-talk.
    aliceRoom.voice.setMuted(true);
    await clock.advanceUntilIdle();
    expect(aliceTxTrack.enabled).toBe(false);
    expect(aliceRoom.voice.isSpeaking).toBe(false);
    expect(bobRoom.voice.getPeerAudioState(aliceRoom.clientId).remoteMuted).toBe(
      true
    );
    aliceRoom.voice.setMuted(false);
    aliceRoom.voice.setPushToTalkActive(false);

    // Per-peer volume, mute, manual pan, and spatial audio update Web Audio nodes live!
    const aliceGainForBob = aliceCtx.gainNodes[0];
    const alicePanForBob = aliceCtx.pannerNodes[0];

    aliceRoom.voice.setPeerAudio(bobRoom.clientId, { volume: 0.6, pan: -0.75 });
    expect(aliceGainForBob.gain.value).toBeCloseTo(0.6, 5);
    expect(alicePanForBob.pan.value).toBeCloseTo(-0.75, 5);

    // Spatial placement overrides pan and applies distance fade-out combined with peer volume.
    aliceRoom.voice.setSpatialConfig({
      enabled: true,
      distanceModel: 'linear',
      refDistance: 0,
      maxDistance: 20,
      rolloffFactor: 1,
    });
    aliceRoom.voice.setListenerPosition({ x: 0, y: 0, z: 0 });
    aliceRoom.voice.setPeerPosition(bobRoom.clientId, { x: 10, y: 0, z: 0 });
    // Distance 10 / 20 => attenuation 0.5; peer volume 0.6 => effectiveGain 0.3; pan +1 (full right).
    expect(aliceGainForBob.gain.value).toBeCloseTo(0.3, 5);
    expect(alicePanForBob.pan.value).toBeCloseTo(1, 5);

    // Peer moves beyond maxDistance -> fades to 0.
    aliceRoom.voice.setPeerPosition(bobRoom.clientId, { x: 25, y: 0, z: 0 });
    expect(aliceGainForBob.gain.value).toBe(0);

    // Peer moves back close; muting Bob forces gain to 0 regardless of spatial proximity.
    aliceRoom.voice.setPeerPosition(bobRoom.clientId, { x: -2, y: 0, z: 0 });
    expect(aliceGainForBob.gain.value).toBeGreaterThan(0);
    expect(alicePanForBob.pan.value).toBeCloseTo(-1, 5);
    aliceRoom.voice.setPeerAudio(bobRoom.clientId, { muted: true });
    expect(aliceGainForBob.gain.value).toBe(0);

    // Disconnect stops local tracks (both raw & cloned), tears down Web Audio, and notifies peers.
    aliceRoom.voice.disconnect();
    await clock.advanceUntilIdle();

    expect(aliceRoom.voice.connected).toBe(false);
    expect(aliceMic.track.stopped).toBe(true);
    expect(aliceTxTrack.stopped).toBe(true);
    expect(aliceCtx.closed).toBe(true);
    expect(aliceGainForBob.disconnected).toBe(true);
    expect(bobRoom.voice.getPeerAudioState(aliceRoom.clientId).voiceJoined).toBe(
      false
    );

    await Promise.all([
      aliceRoom.leave(),
      bobRoom.leave(),
      cathyRoom.leave(),
    ]);
    await server.close();
  });

  test('voice activity detection (VAD) opens on threshold and holds for vadHoldMs deterministically', async () => {
    // Use an isolated manual MockClock so we step the 50ms VAD interval deterministically.
    const manualClock = new MockClock({ autoAdvance: false });
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();

    let micAmplitude = 0.005;
    const mic = createMockStream('vad-alice-mic');
    const audioCtx = new MockAudioContext(() => micAmplitude);

    const aliceSdk = await authenticateUser(
      world,
      address,
      'voice-vad-alice',
      'Alice',
      {
        getUserMedia: async () => mic.stream,
        createAudioContext: () => audioCtx,
      }
    );

    const created = await aliceSdk.createRoom({
      name: 'VAD Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const room = await aliceSdk.joinRoom({ roomId: created.id });

    // Connect voice in VAD mode using manual polling via sampleVoiceActivity() first,
    // and also verify timer-driven VAD with a dedicated VoiceChat on manualClock.
    const levels: { rms: number; speaking: boolean }[] = [];
    room.voice.on('level', (rms, speaking) => levels.push({ rms, speaking }));

    await room.voice.connect({
      mode: 'voice-activity',
      vadThreshold: 0.05,
      vadHoldMs: 300,
      vadAutoPoll: false,
    });

    const txTrack = mic.track.clones[0];
    expect(txTrack.enabled).toBe(false);
    expect(mic.track.enabled).toBe(true);

    // Below threshold -> remains closed.
    micAmplitude = 0.01;
    expect(room.voice.sampleVoiceActivity()).toBeCloseTo(0.01, 4);
    expect(txTrack.enabled).toBe(false);
    expect(room.voice.isSpeaking).toBe(false);

    // Above threshold -> opens immediately!
    micAmplitude = 0.2;
    expect(room.voice.sampleVoiceActivity()).toBeCloseTo(0.2, 4);
    expect(txTrack.enabled).toBe(true);
    expect(room.voice.isSpeaking).toBe(true);
    expect(levels[levels.length - 1].speaking).toBe(true);

    // Signal drops below threshold -> stays open during vadHoldMs (300ms).
    micAmplitude = 0.0;
    await clock.advanceBy(250);
    room.voice.sampleVoiceActivity();
    expect(txTrack.enabled).toBe(true);
    expect(room.voice.isSpeaking).toBe(true);

    // Once hold time elapses (300ms total), gate closes!
    await clock.advanceBy(50);
    room.voice.sampleVoiceActivity();
    expect(txTrack.enabled).toBe(false);
    expect(room.voice.isSpeaking).toBe(false);
    // Raw mic track stayed enabled the entire time so AnalyserNode can detect the next utterance!
    expect(mic.track.enabled).toBe(true);

    // Also verify automatic interval-driven VAD polling with manualClock.
    const { VoiceChat } = await import('../../src/library/voice.ts');
    const autoMic = createMockStream('vad-auto-mic');
    let autoAmp = 0.0;
    const autoCtx = new MockAudioContext(() => autoAmp);
    const autoVoice = new VoiceChat({
      localClientId: room.clientId,
      mesh: room.mesh,
      clock: manualClock.api(),
      RTCPeerConnection: world.createClient().RTCPeerConnection,
      getUserMedia: async () => autoMic.stream,
      createAudioContext: () => autoCtx,
    });

    await autoVoice.connect({
      mode: 'voice-activity',
      vadThreshold: 0.05,
      vadHoldMs: 200,
      vadIntervalMs: 50,
      vadAutoPoll: true,
    });

    await manualClock.advanceBy(50);
    expect(autoVoice.isSpeaking).toBe(false);

    autoAmp = 0.15;
    await manualClock.advanceBy(50);
    expect(autoVoice.isSpeaking).toBe(true);

    autoAmp = 0.0;
    await manualClock.advanceBy(150);
    expect(autoVoice.isSpeaking).toBe(true); // still within 200ms hold

    await manualClock.advanceBy(50);
    expect(autoVoice.isSpeaking).toBe(false); // 200ms hold expired

    autoVoice.destroy();
    await room.leave();
    await server.close();
  });

  test('passes default, server-advertised, and client-overridden ICE servers to mesh & voice RTCPeerConnections and resumes AudioContext before getUserMedia', async () => {
    const world = new MockEnvironment(clock);

    // 1. Default STUN servers when neither server nor client specifies iceServers.
    const { server: defaultServer } = createLobbyServer(world);
    const defaultAddr = await defaultServer.listen();
    const defaultConfigsA: (RTCConfiguration | undefined)[] = [];
    const defaultConfigsB: (RTCConfiguration | undefined)[] = [];
    const eventOrder: string[] = [];

    const micA = createMockStream('ice-mic-a');
    const micB = createMockStream('ice-mic-b');
    const ctxA = new MockAudioContext();
    const origResume = ctxA.resume.bind(ctxA);
    ctxA.resume = async () => {
      eventOrder.push('audioContext.resume');
      await origResume();
    };

    const aliceDefault = await authenticateUser(
      world,
      defaultAddr,
      'voiceice1',
      'alice',
      {
        onCreatePc: (cfg) => defaultConfigsA.push(cfg),
        createAudioContext: () => {
          eventOrder.push('audioContext.create');
          return ctxA;
        },
        getUserMedia: async () => {
          eventOrder.push('getUserMedia');
          return micA.stream;
        },
      }
    );
    const bobDefault = await authenticateUser(
      world,
      defaultAddr,
      'voiceice2',
      'bob',
      {
        onCreatePc: (cfg) => defaultConfigsB.push(cfg),
        createAudioContext: () => new MockAudioContext(),
        getUserMedia: async () => micB.stream,
      }
    );

    const created1 = await aliceDefault.createRoom({
      name: 'Default ICE Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const roomA1 = await aliceDefault.joinRoom({ roomId: created1.id });
    const roomB1 = await bobDefault.joinRoom({ roomId: created1.id });
    await Promise.all([roomA1.mesh.waitForPeers(), roomB1.mesh.waitForPeers()]);

    // Mesh RTCPeerConnection received DEFAULT_ICE_SERVERS.
    expect(roomA1.rtcConfiguration.iceServers).toEqual(DEFAULT_ICE_SERVERS);
    expect(defaultConfigsA.length).toBe(1);
    expect(defaultConfigsA[0]?.iceServers).toEqual(DEFAULT_ICE_SERVERS);

    await Promise.all([
      roomA1.voice.connect({ mode: 'open', vadAutoPoll: false }),
      roomB1.voice.connect({ mode: 'open', vadAutoPoll: false }),
    ]);
    await Promise.all([
      roomA1.voice.waitForVoicePeers([roomB1.clientId]),
      roomB1.voice.waitForVoicePeers([roomA1.clientId]),
    ]);

    // AudioContext must be created and resumed BEFORE getUserMedia resolves.
    expect(eventOrder.indexOf('audioContext.create')).toBeLessThan(
      eventOrder.indexOf('getUserMedia')
    );
    expect(eventOrder.indexOf('audioContext.resume')).toBeLessThan(
      eventOrder.indexOf('getUserMedia')
    );

    // Voice RTCPeerConnection also received DEFAULT_ICE_SERVERS and tracks connectionState.
    expect(defaultConfigsA.length).toBe(2);
    expect(defaultConfigsA[1]?.iceServers).toEqual(DEFAULT_ICE_SERVERS);
    expect(defaultConfigsB.length).toBe(2);
    expect(defaultConfigsB[1]?.iceServers).toEqual(DEFAULT_ICE_SERVERS);
    expect(roomA1.voice.getPeerAudioState(roomB1.clientId).connectionState).toBe(
      'connected'
    );

    await roomA1.leave();
    await roomB1.leave();
    await defaultServer.close();

    // 2. Server-advertised TURN/STUN servers + explicit client override.
    const serverIceServers: RTCIceServer[] = [
      { urls: 'stun:stun.example.net:3478' },
      {
        urls: 'turn:turn.example.net:3478',
        username: 'lobby',
        credential: 'secret',
      },
    ];
    const clientOverrideIceServers: RTCIceServer[] = [
      { urls: 'stun:custom.client.example:3478' },
    ];
    const { server: customServer } = createLobbyServer(world, {
      iceServers: serverIceServers,
    });
    const customAddr = await customServer.listen();
    const serverConfigs: (RTCConfiguration | undefined)[] = [];
    const overrideConfigs: (RTCConfiguration | undefined)[] = [];

    const cathyServerIce = await authenticateUser(
      world,
      customAddr,
      'voiceice3',
      'cathy',
      {
        onCreatePc: (cfg) => serverConfigs.push(cfg),
        createAudioContext: () => new MockAudioContext(),
        getUserMedia: async () => createMockStream('ice-mic-c').stream,
      }
    );
    const donaldClientOverride = await authenticateUser(
      world,
      customAddr,
      'voiceice4',
      'donald',
      {
        iceServers: clientOverrideIceServers,
        onCreatePc: (cfg) => overrideConfigs.push(cfg),
        createAudioContext: () => new MockAudioContext(),
        getUserMedia: async () => createMockStream('ice-mic-d').stream,
      }
    );

    const created2 = await cathyServerIce.createRoom({
      name: 'Custom ICE Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const roomC = await cathyServerIce.joinRoom({ roomId: created2.id });
    const roomD = await donaldClientOverride.joinRoom({ roomId: created2.id });
    await Promise.all([roomC.mesh.waitForPeers(), roomD.mesh.waitForPeers()]);

    expect(roomC.rtcConfiguration.iceServers).toEqual(serverIceServers);
    expect(serverConfigs[0]?.iceServers).toEqual(serverIceServers);
    expect(roomD.rtcConfiguration.iceServers).toEqual(clientOverrideIceServers);
    expect(overrideConfigs[0]?.iceServers).toEqual(clientOverrideIceServers);

    await Promise.all([
      roomC.voice.connect({
        mode: 'open',
        vadAutoPoll: false,
        outputDeviceId: 'speakerphone-1',
      }),
      roomD.voice.connect({ mode: 'open', vadAutoPoll: false }),
    ]);
    await Promise.all([
      roomC.voice.waitForVoicePeers([roomD.clientId]),
      roomD.voice.waitForVoicePeers([roomC.clientId]),
    ]);
    expect(roomC.voice.outputDeviceId).toBe('speakerphone-1');
    expect(await roomC.voice.setOutputDevice('bluetooth-2')).toBe(true);
    expect(roomC.voice.outputDeviceId).toBe('bluetooth-2');
    expect(serverConfigs[1]?.iceServers).toEqual(serverIceServers);
    expect(overrideConfigs[1]?.iceServers).toEqual(clientOverrideIceServers);

    await roomC.leave();
    await roomD.leave();
    await customServer.close();
  });

  test('enableOpusDtx adds or enables usedtx=1 on Opus fmtp lines while preserving CRLF', () => {
    const baseSdp = [
      'v=0',
      'm=audio 9 UDP/TLS/RTP/SAVPF 111 0',
      'a=rtpmap:111 opus/48000/2',
      'a=fmtp:111 minptime=10;useinbandfec=1',
      'a=rtpmap:0 PCMU/8000',
      '',
    ].join('\r\n');

    const withDtx = enableOpusDtx(baseSdp);
    expect(withDtx).toContain(
      'a=fmtp:111 minptime=10;useinbandfec=1;usedtx=1\r\n'
    );
    // Idempotent when already enabled
    expect(enableOpusDtx(withDtx)).toBe(withDtx);

    // Upgrades usedtx=0 -> usedtx=1
    const disabledDtx = baseSdp.replace(
      'useinbandfec=1',
      'useinbandfec=1;usedtx=0'
    );
    expect(enableOpusDtx(disabledDtx)).toContain(
      'a=fmtp:111 minptime=10;useinbandfec=1;usedtx=1\r\n'
    );

    // Inserts a=fmtp line when Opus has no existing fmtp line
    const noFmtp = [
      'v=0',
      'a=rtpmap:111 opus/48000/2',
      'a=rtpmap:0 PCMU/8000',
    ].join('\r\n');
    expect(enableOpusDtx(noFmtp)).toBe(
      [
        'v=0',
        'a=rtpmap:111 opus/48000/2',
        'a=fmtp:111 usedtx=1',
        'a=rtpmap:0 PCMU/8000',
      ].join('\r\n')
    );

    // Leaves non-Opus SDPs untouched
    const pcmuOnly = 'v=0\r\na=rtpmap:0 PCMU/8000\r\n';
    expect(enableOpusDtx(pcmuOnly)).toBe(pcmuOnly);
  });

  test('AdaptiveVadTracker adapts to quiet mics, noisy fans, clicks, and mid-call noise changes', () => {
    const tracker = new AdaptiveVadTracker({ holdMs: 300 });
    let t = 0;
    const step = (rms: number, dt = 50) => {
      t += dt;
      return tracker.update(rms, t);
    };

    // 1. Quiet room (~0.0008 ambient) with a quiet microphone speaking at 0.006.
    for (let i = 0; i < 10; i++) {
      const s = step(0.0008);
      expect(s.active).toBe(false);
    }
    expect(tracker.openThreshold).toBeLessThan(0.0055);

    // Single-frame moderate click (0.006 for 1 frame) should NOT trigger the gate.
    expect(step(0.006).active).toBe(false);
    expect(step(0.0008).active).toBe(false);

    // Sustained quiet speech (0.006 across >= 45ms onset) opens cleanly.
    expect(step(0.006).active).toBe(false); // onset begins
    expect(step(0.006).active).toBe(true); // 50ms >= 45ms onset -> opens

    // Hysteresis keeps the gate open when syllable dips slightly below openThreshold
    // (0.0038 > closeThreshold ~0.0025).
    expect(step(0.0038).active).toBe(true);

    // Drops back to ambient -> holds for 300ms then closes.
    for (let i = 0; i < 5; i++) {
      expect(step(0.0008).active).toBe(true); // 50..250ms < 300ms hold
    }
    expect(step(0.0008).active).toBe(false); // 300ms hold elapsed -> closed

    // 2. Strong loud speech opens immediately on the first frame (0ms onset delay).
    expect(step(0.08).active).toBe(true);

    // Continuous lively speech for 8 seconds (with natural inter-word valleys)
    // must NOT be cut off by stuck-open recovery.
    for (let i = 0; i < 160; i++) {
      const rms = i % 6 === 0 ? 0.003 : 0.05;
      expect(step(rms).active).toBe(true);
    }

    // End speech and let gate close.
    for (let i = 0; i < 8; i++) step(0.0008);
    expect(tracker.active).toBe(false);

    // 3. Steady fan turns on mid-call (0.020 constant): initially opens, then
    // stuck-open minimum-statistics recovery raises noiseFloor and closes it.
    expect(step(0.02).active).toBe(true);
    for (let i = 0; i < 140; i++) {
      step(0.02);
    }
    expect(tracker.active).toBe(false);
    expect(tracker.noiseFloor).toBeGreaterThan(0.015);
    expect(tracker.openThreshold).toBeGreaterThan(0.04);

    // Speaking above the fan (0.08) opens after onset, and strong speech (0.15) opens immediately!
    step(0.08);
    expect(step(0.08).active).toBe(true);
    for (let i = 0; i < 8; i++) step(0.02);
    expect(tracker.active).toBe(false);
    expect(step(0.15).active).toBe(true);
    for (let i = 0; i < 8; i++) step(0.02);
    expect(tracker.active).toBe(false);

    // 4. Fan turns off -> noise floor decays quickly so quiet speech triggers again.
    for (let i = 0; i < 30; i++) {
      expect(step(0.0008).active).toBe(false);
    }
    expect(tracker.openThreshold).toBeLessThan(0.006);
    step(0.0065);
    expect(step(0.0065).active).toBe(true);

    // 5. Joining in an already noisy room (0.020 steady fan) stays closed immediately.
    const noisyTracker = new AdaptiveVadTracker({ holdMs: 300 });
    for (let i = 0; i < 20; i++) {
      expect(noisyTracker.update(0.02, i * 50).active).toBe(false);
    }
    noisyTracker.update(0.09, 1000);
    expect(noisyTracker.update(0.09, 1050).active).toBe(true);
  });

  test('VoiceChat defaults to auto VAD, wires speech bandpass filter, and supports auto/manual switching', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();
    const mic = createMockStream('autovad-mic');
    let micAmplitude = 0.0008;
    const audioCtx = new MockAudioContext(() => micAmplitude);

    const sdk = await authenticateUser(
      world,
      address,
      'voice-autovad-alice',
      'Alice',
      {
        getUserMedia: async () => mic.stream,
        createAudioContext: () => audioCtx,
      }
    );

    const created = await sdk.createRoom({
      name: 'Auto VAD Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const room = await sdk.joinRoom({ roomId: created.id });

    const levelEvents: {
      rms: number;
      speaking: boolean;
      effectiveThreshold: number;
    }[] = [];
    room.voice.on('level', (rms, speaking, effectiveThreshold) => {
      levelEvents.push({ rms, speaking, effectiveThreshold });
    });

    // No vadMode or vadThreshold specified -> defaults to adaptive 'auto' mode.
    await room.voice.connect({
      mode: 'voice-activity',
      vadAutoPoll: false,
    });
    expect(room.voice.vadMode).toBe('auto');

    // Verify speech-band bandpass BiquadFilterNode was inserted before AnalyserNode.
    expect(audioCtx.filterNodes.length).toBe(1);
    const filter = audioCtx.filterNodes[0];
    expect(filter.type).toBe('bandpass');
    expect(filter.frequency.value).toBe(1100);
    expect(filter.Q.value).toBeCloseTo(0.65, 2);
    expect(audioCtx.sources[0].node.connections).toContain(filter);
    expect(filter.connections).toContain(audioCtx.analysers[0]);

    // Settle in a quiet room (~0.0008) -> quiet voice (0.007) triggers cleanly.
    for (let i = 0; i < 5; i++) {
      await clock.advanceBy(50);
      room.voice.sampleVoiceActivity();
      expect(room.voice.isSpeaking).toBe(false);
    }
    expect(room.voice.effectiveVadThreshold).toBeLessThan(0.006);
    expect(levelEvents[levelEvents.length - 1].effectiveThreshold).toBeCloseTo(
      room.voice.effectiveVadThreshold,
      5
    );

    micAmplitude = 0.007;
    await clock.advanceBy(50);
    room.voice.sampleVoiceActivity(); // onset start
    await clock.advanceBy(50);
    room.voice.sampleVoiceActivity(); // onset satisfied
    expect(room.voice.isSpeaking).toBe(true);

    // Switch to manual mode with a high threshold (0.05) -> 0.007 closes after hold.
    room.voice.setVadConfig({ mode: 'manual', threshold: 0.05 });
    expect(room.voice.vadMode).toBe('manual');
    expect(room.voice.effectiveVadThreshold).toBe(0.05);
    await clock.advanceBy(350);
    room.voice.sampleVoiceActivity();
    expect(room.voice.isSpeaking).toBe(false);

    // Switch back to auto mode -> resets tracker and adapts again.
    micAmplitude = 0.001;
    room.voice.setVadConfig({ mode: 'auto' });
    expect(room.voice.vadMode).toBe('auto');
    await clock.advanceBy(50);
    room.voice.sampleVoiceActivity();
    expect(room.voice.effectiveVadThreshold).toBeLessThan(0.006);

    room.voice.disconnect();
    expect(filter.disconnected).toBe(true);

    await room.leave();
    await server.close();
  });
});
