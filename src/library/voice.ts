import type {
  AnalyserNodeLike,
  AudioContextLike,
  AudioNodeLike,
  ClockAPI,
  GainNodeLike,
  MediaStreamLike,
  MediaStreamTrackLike,
  RTCPeerConnectionConstructor,
  RTCPeerConnectionInterface,
  StereoPannerNodeLike,
} from '../common/interfaces.ts';
import { NOOP_LOGGER, type LoggerInterface } from '../common/logger.ts';
import type { PeerMesh } from './mesh.ts';

export type VoiceTransmissionMode = 'open' | 'push-to-talk' | 'voice-activity';
export type SpatialDistanceModel = 'linear' | 'inverse' | 'exponential';
export type VoiceConnectionState =
  | 'idle'
  | 'new'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'failed'
  | 'closed';

export interface SpatialPosition {
  x: number;
  y: number;
  z?: number;
}

export interface SpatialListenerState {
  x: number;
  y: number;
  z?: number;
  forwardX?: number;
  forwardY?: number;
  forwardZ?: number;
  upX?: number;
  upY?: number;
  upZ?: number;
}

export interface SpatialAudioConfig {
  enabled: boolean;
  distanceModel: SpatialDistanceModel;
  refDistance: number;
  maxDistance: number;
  rolloffFactor: number;
}

export interface SpatialMixResult {
  distance: number;
  attenuation: number;
  pan: number;
}

export interface PeerAudioSettings {
  volume?: number;
  muted?: boolean;
  pan?: number;
}

export interface VoicePeerState {
  clientId: string;
  userId?: number;
  username?: string;
  alias?: string;
  voiceJoined: boolean;
  sending: boolean;
  connected: boolean;
  connectionState: VoiceConnectionState;
  speaking: boolean;
  remoteMuted: boolean;
  remoteMode: VoiceTransmissionMode;
  volume: number;
  muted: boolean;
  pan: number;
  position: SpatialPosition | null;
  distance: number;
  attenuation: number;
  effectiveGain: number;
  effectivePan: number;
}

export interface VoiceConnectOptions {
  mode?: VoiceTransmissionMode;
  muted?: boolean;
  receiveOnly?: boolean;
  stream?: MediaStreamLike;
  audioConstraints?: boolean | MediaTrackConstraints;
  vadThreshold?: number;
  vadHoldMs?: number;
  vadIntervalMs?: number;
  vadAutoPoll?: boolean;
  spatial?: Partial<SpatialAudioConfig>;
  masterVolume?: number;
  outputDeviceId?: string;
}

export interface VoiceChatConfig {
  localClientId: string;
  mesh: PeerMesh;
  clock: ClockAPI;
  RTCPeerConnection: RTCPeerConnectionConstructor;
  rtcConfiguration?: RTCConfiguration;
  logger?: LoggerInterface;
  getUserMedia?: (constraints: {
    audio: boolean | MediaTrackConstraints;
  }) => Promise<MediaStreamLike>;
  createAudioContext?: () => AudioContextLike;
}

type VoiceWireMessage =
  | {
      __lobbyVoice: 'join';
      sending: boolean;
      muted: boolean;
      mode: VoiceTransmissionMode;
      speaking: boolean;
    }
  | {
      __lobbyVoice: 'leave';
    }
  | {
      __lobbyVoice: 'state';
      speaking: boolean;
      muted: boolean;
      mode: VoiceTransmissionMode;
    }
  | {
      __lobbyVoice: 'offer';
      sdp: RTCSessionDescriptionInit;
    }
  | {
      __lobbyVoice: 'answer';
      sdp: RTCSessionDescriptionInit;
    }
  | {
      __lobbyVoice: 'ice';
      candidate: RTCIceCandidateInit;
    };

export interface VoiceEventMap {
  statechange: () => void;
  level: (level: number, speaking: boolean) => void;
  participants: (participants: VoicePeerState[]) => void;
  peertrack: (clientId: string, stream: MediaStreamLike) => void;
  peerconnectionlost: (clientId: string, state: VoiceConnectionState) => void;
}

interface RemoteAudioPipeline {
  stream: MediaStreamLike;
  source: AudioNodeLike | null;
  gainNode: GainNodeLike | null;
  pannerNode: StereoPannerNodeLike | null;
  audioEl: HTMLAudioElement | null;
}

interface RemotePeerVoiceRecord {
  clientId: string;
  voiceJoined: boolean;
  sending: boolean;
  remoteMuted: boolean;
  remoteMode: VoiceTransmissionMode;
  speaking: boolean;
  volume: number;
  muted: boolean;
  pan: number;
  position: SpatialPosition | null;
  pc: RTCPeerConnectionInterface | null;
  pendingIce: RTCIceCandidateInit[];
  connected: boolean;
  offerPending: boolean;
  connectionState: VoiceConnectionState;
  lastMediaBytesSent: number;
  pipeline: RemoteAudioPipeline | null;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function normalize3(
  x: number,
  y: number,
  z: number
): [number, number, number] | null {
  const len = Math.hypot(x, y, z);
  if (len <= 1e-8) return null;
  return [x / len, y / len, z / len];
}

/**
 * Pure spatial audio calculator: maps listener pose + peer position into
 * stereo pan (-1 left to +1 right) and distance attenuation (0..1).
 */
export function computeSpatialMix(
  listener: SpatialListenerState,
  peerPosition: SpatialPosition,
  config: SpatialAudioConfig
): SpatialMixResult {
  const dx = peerPosition.x - listener.x;
  const dy = peerPosition.y - listener.y;
  const dz = (peerPosition.z ?? 0) - (listener.z ?? 0);
  const distance = Math.hypot(dx, dy, dz);

  const refDistance = Math.max(0.0001, config.refDistance);
  const maxDistance = Math.max(refDistance + 0.0001, config.maxDistance);
  const rolloff = Math.max(0, config.rolloffFactor);

  let attenuation = 1;
  if (config.distanceModel === 'linear') {
    const d = clamp(distance, refDistance, maxDistance);
    attenuation = clamp(
      1 - rolloff * ((d - refDistance) / (maxDistance - refDistance)),
      0,
      1
    );
  } else if (config.distanceModel === 'inverse') {
    if (Number.isFinite(config.maxDistance) && distance >= maxDistance) {
      attenuation = 0;
    } else {
      const d = Math.max(distance, refDistance);
      attenuation = clamp(
        refDistance / (refDistance + rolloff * (d - refDistance)),
        0,
        1
      );
    }
  } else {
    // exponential
    if (Number.isFinite(config.maxDistance) && distance >= maxDistance) {
      attenuation = 0;
    } else {
      const d = Math.max(distance, refDistance);
      attenuation = clamp(Math.pow(d / refDistance, -rolloff), 0, 1);
    }
  }

  let pan = 0;
  if (distance > 1e-8) {
    const f =
      normalize3(
        listener.forwardX ?? 0,
        listener.forwardY ?? 0,
        listener.forwardZ ?? -1
      ) ?? [0, 0, -1];
    const u =
      normalize3(listener.upX ?? 0, listener.upY ?? 1, listener.upZ ?? 0) ?? [
        0, 1, 0,
      ];
    // Right vector = normalize(forward x up)
    const rx = f[1] * u[2] - f[2] * u[1];
    const ry = f[2] * u[0] - f[0] * u[2];
    const rz = f[0] * u[1] - f[1] * u[0];
    const r = normalize3(rx, ry, rz) ?? [1, 0, 0];

    const dirX = dx / distance;
    const dirY = dy / distance;
    const dirZ = dz / distance;
    pan = clamp(dirX * r[0] + dirY * r[1] + dirZ * r[2], -1, 1);
  }

  return { distance, attenuation, pan };
}

function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / samples.length);
}

/**
 * Enables Opus Discontinuous Transmission (`usedtx=1`, RFC 7587) in an SDP
 * offer/answer so silenced/gated audio tracks stop sending full silence RTP
 * frames and drop idle voice bandwidth by ~95%+.
 */
export function enableOpusDtx(sdp: string): string {
  if (!sdp) return sdp;
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(/\r?\n/);

  const opusPayloadTypes: string[] = [];
  for (const line of lines) {
    const match = line.match(/^a=rtpmap:(\d+)\s+opus\/48000(?:\/\d+)?/i);
    if (match) {
      opusPayloadTypes.push(match[1]);
    }
  }
  if (opusPayloadTypes.length === 0) {
    return sdp;
  }

  for (const pt of opusPayloadTypes) {
    const fmtpPrefix = `a=fmtp:${pt} `;
    const fmtpIdx = lines.findIndex((line) => line.startsWith(fmtpPrefix));
    if (fmtpIdx !== -1) {
      const line = lines[fmtpIdx];
      if (/\busedtx=1\b/i.test(line)) {
        continue;
      }
      if (/\busedtx=\d+\b/i.test(line)) {
        lines[fmtpIdx] = line.replace(/\busedtx=\d+\b/i, 'usedtx=1');
      } else {
        lines[fmtpIdx] = `${line};usedtx=1`;
      }
    } else {
      const rtpmapIdx = lines.findIndex((line) =>
        new RegExp(`^a=rtpmap:${pt}\\s+opus/48000`, 'i').test(line)
      );
      if (rtpmapIdx !== -1) {
        lines.splice(rtpmapIdx + 1, 0, `a=fmtp:${pt} usedtx=1`);
      }
    }
  }

  return lines.join(eol);
}

function createDefaultAudioContext(): AudioContextLike | null {
  const ctor =
    (globalThis as unknown as { AudioContext?: new () => AudioContextLike })
      .AudioContext ??
    (
      globalThis as unknown as {
        webkitAudioContext?: new () => AudioContextLike;
      }
    ).webkitAudioContext;
  if (!ctor) {
    return null;
  }
  return new ctor();
}

export class VoiceChat {
  #config: VoiceChatConfig;
  #logger: LoggerInterface;
  #connected: boolean = false;
  #destroyed: boolean = false;
  #mode: VoiceTransmissionMode = 'voice-activity';
  #muted: boolean = false;
  #pushToTalkActive: boolean = false;
  #vadActive: boolean = false;
  #vadLastAboveMs: number = -Infinity;
  #vadThreshold: number = 0.02;
  #vadHoldMs: number = 300;
  #vadIntervalMs: number = 50;
  #vadAutoPoll: boolean = true;
  #vadTimerId: number | null = null;
  #inputLevel: number = 0;
  #isSpeaking: boolean = false;
  #lastBroadcastSpeaking: boolean | null = null;
  #lastBroadcastMuted: boolean | null = null;
  #lastBroadcastMode: VoiceTransmissionMode | null = null;
  #masterVolume: number = 1;
  #outputDeviceId: string = '';

  #spatialConfig: SpatialAudioConfig = {
    enabled: true,
    distanceModel: 'linear',
    refDistance: 1,
    maxDistance: 20,
    rolloffFactor: 1,
  };
  #listener: SpatialListenerState = {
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

  #audioContext: AudioContextLike | null = null;
  #sinkDestNode: (AudioNodeLike & { stream: MediaStreamLike }) | null = null;
  #sinkAudioEl:
    | (HTMLAudioElement & { setSinkId?: (sinkId: string) => Promise<void> })
    | null = null;
  #localRawStream: MediaStreamLike | null = null;
  #localRawTrack: MediaStreamTrackLike | null = null;
  #localTxTrack: MediaStreamTrackLike | null = null;
  #localTxStream: MediaStreamLike | null = null;
  #ownsRawStream: boolean = false;
  #localAnalyserSource: AudioNodeLike | null = null;
  #localAnalyser: AnalyserNodeLike | null = null;
  #localSamples: Float32Array<ArrayBuffer> = new Float32Array(256);

  #peers: Map<string, RemotePeerVoiceRecord> = new Map();
  #unsubMesh: (() => void)[] = [];
  #listeners: {
    [K in keyof VoiceEventMap]: Set<VoiceEventMap[K]>;
  } = {
    statechange: new Set(),
    level: new Set(),
    participants: new Set(),
    peertrack: new Set(),
    peerconnectionlost: new Set(),
  };

  constructor(config: VoiceChatConfig) {
    this.#config = config;
    this.#logger = config.logger ?? NOOP_LOGGER;

    this.#unsubMesh.push(
      config.mesh.onMessage((fromClientId, channel, data) => {
        if (channel !== 'ordered' || this.#destroyed) {
          return;
        }
        if (
          data &&
          typeof data === 'object' &&
          '__lobbyVoice' in data &&
          typeof (data as VoiceWireMessage).__lobbyVoice === 'string'
        ) {
          void this.#handleVoiceMessage(fromClientId, data as VoiceWireMessage);
        }
      }),
      config.mesh.onPeerReady((entry) => {
        if (this.#destroyed) return;
        this.#ensurePeerRecord(entry.clientId);
        if (this.#connected) {
          this.#sendVoiceMessage(entry.clientId, this.#buildJoinMessage());
        }
        this.#emitParticipants();
      }),
      config.mesh.onPeerLeft((clientId) => {
        if (this.#destroyed) return;
        this.#teardownPeer(clientId, true);
        this.#emitParticipants();
      })
    );
  }

  get connected(): boolean {
    return this.#connected;
  }

  get mode(): VoiceTransmissionMode {
    return this.#mode;
  }

  get muted(): boolean {
    return this.#muted;
  }

  get isSpeaking(): boolean {
    return this.#isSpeaking;
  }

  get pushToTalkActive(): boolean {
    return this.#pushToTalkActive;
  }

  get inputLevel(): number {
    return this.#inputLevel;
  }

  get masterVolume(): number {
    return this.#masterVolume;
  }

  get outputDeviceId(): string {
    return this.#outputDeviceId;
  }

  get vadThreshold(): number {
    return this.#vadThreshold;
  }

  get vadHoldMs(): number {
    return this.#vadHoldMs;
  }

  get spatialConfig(): SpatialAudioConfig {
    return { ...this.#spatialConfig };
  }

  on<K extends keyof VoiceEventMap>(
    event: K,
    listener: VoiceEventMap[K]
  ): () => void {
    this.#listeners[event].add(listener);
    return () => {
      this.#listeners[event].delete(listener);
    };
  }

  /**
   * Opts this client into room voice chat. Acquires microphone audio (unless
   * `receiveOnly: true` or a custom `stream` is supplied) and establishes voice
   * WebRTC peer connections with all other voice-enabled peers in the room.
   */
  async connect(options: VoiceConnectOptions = {}): Promise<void> {
    if (this.#destroyed) {
      throw new Error('VoiceChat has been destroyed');
    }
    if (this.#connected) {
      return;
    }

    if (options.mode) {
      this.#mode = options.mode;
    }
    if (options.muted !== undefined) {
      this.#muted = options.muted;
    }
    if (options.vadThreshold !== undefined) {
      this.#vadThreshold = clamp(options.vadThreshold, 0, 1);
    }
    if (options.vadHoldMs !== undefined) {
      this.#vadHoldMs = Math.max(0, options.vadHoldMs);
    }
    if (options.vadIntervalMs !== undefined) {
      this.#vadIntervalMs = Math.max(10, options.vadIntervalMs);
    }
    if (options.vadAutoPoll !== undefined) {
      this.#vadAutoPoll = options.vadAutoPoll;
    }
    if (options.masterVolume !== undefined) {
      this.#masterVolume = clamp(options.masterVolume, 0, 2);
    }
    if (options.outputDeviceId !== undefined) {
      this.#outputDeviceId = options.outputDeviceId;
    }
    if (options.spatial) {
      this.#spatialConfig = { ...this.#spatialConfig, ...options.spatial };
    }

    // Create and resume AudioContext synchronously before awaiting getUserMedia()
    // so browser user-gesture activation is not lost during the mic permission prompt.
    this.#ensureAudioContext();
    const initialResume = this.#resumeAudioContext();
    if (this.#outputDeviceId) {
      void this.#applyOutputDeviceToContext();
    }

    // Acquire local audio stream unless receive-only.
    if (!options.receiveOnly) {
      let stream: MediaStreamLike | null = null;
      if (options.stream) {
        stream = options.stream;
        this.#ownsRawStream = false;
      } else {
        const getUserMedia =
          this.#config.getUserMedia ??
          (typeof navigator !== 'undefined' &&
          navigator.mediaDevices &&
          typeof navigator.mediaDevices.getUserMedia === 'function'
            ? (constraints: { audio: boolean | MediaTrackConstraints }) =>
                navigator.mediaDevices.getUserMedia(
                  constraints
                ) as unknown as Promise<MediaStreamLike>
            : null);
        if (!getUserMedia) {
          throw new Error(
            'Microphone access is unavailable (no mediaDevices.getUserMedia)'
          );
        }
        stream = await getUserMedia({
          audio: options.audioConstraints ?? true,
        });
        this.#ownsRawStream = true;
      }

      if (this.#destroyed) {
        if (this.#ownsRawStream && stream) {
          for (const t of stream.getTracks()) t.stop();
        }
        return;
      }

      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length === 0) {
        throw new Error('Provided media stream does not contain an audio track');
      }

      this.#localRawStream = stream;
      this.#localRawTrack = audioTracks[0];
      // Clone the track for outbound WebRTC transmission so gating txTrack.enabled
      // does not silence the local AnalyserNode used for voice activity detection.
      if (typeof this.#localRawTrack.clone === 'function') {
        this.#localTxTrack = this.#localRawTrack.clone();
        const txTrack = this.#localTxTrack;
        this.#localTxStream =
          typeof MediaStream !== 'undefined' &&
          txTrack instanceof MediaStreamTrack
            ? (new MediaStream([txTrack]) as unknown as MediaStreamLike)
            : {
                id: `tx-${stream.id}`,
                getTracks: () => [txTrack],
                getAudioTracks: () => [txTrack],
              };
      } else {
        this.#localTxTrack = this.#localRawTrack;
        this.#localTxStream = stream;
      }
    }

    await initialResume;
    await this.#resumeAudioContext();

    if (this.#localRawStream && this.#audioContext) {
      this.#setupLocalAnalyser(this.#localRawStream);
    }

    this.#connected = true;
    this.#vadActive = false;
    this.#vadLastAboveMs = -Infinity;
    this.#pushToTalkActive = false;
    this.#applyTransmissionGate(false);
    this.#syncVadTimer();

    // Announce voice join to all peers in the room.
    this.#lastBroadcastSpeaking = this.#isSpeaking;
    this.#lastBroadcastMuted = this.#muted;
    this.#lastBroadcastMode = this.#mode;
    this.#broadcastVoiceMessage(this.#buildJoinMessage());

    // Initiate offers to any remote peers already in voice where we are the offerer.
    for (const record of this.#peers.values()) {
      if (record.voiceJoined) {
        this.#maybeStartPeerConnection(record);
      }
    }

    this.#emitStateChange();
    this.#emitParticipants();
  }

  disconnect(): void {
    if (!this.#connected) {
      return;
    }
    this.#connected = false;
    this.#stopVadTimer();
    this.#inputLevel = 0;
    this.#vadActive = false;
    this.#pushToTalkActive = false;
    this.#isSpeaking = false;
    this.#lastBroadcastSpeaking = null;
    this.#lastBroadcastMuted = null;
    this.#lastBroadcastMode = null;

    this.#broadcastVoiceMessage({ __lobbyVoice: 'leave' });

    for (const clientId of Array.from(this.#peers.keys())) {
      this.#closePeerConnection(this.#peers.get(clientId)!);
    }

    if (this.#localAnalyserSource?.disconnect) {
      this.#localAnalyserSource.disconnect();
    }
    this.#localAnalyserSource = null;
    this.#localAnalyser = null;

    if (this.#localTxTrack && this.#localTxTrack !== this.#localRawTrack) {
      this.#localTxTrack.stop();
    }
    if (this.#ownsRawStream && this.#localRawStream) {
      for (const track of this.#localRawStream.getTracks()) {
        track.stop();
      }
    }
    this.#localRawStream = null;
    this.#localRawTrack = null;
    this.#localTxTrack = null;
    this.#localTxStream = null;
    this.#ownsRawStream = false;

    if (this.#sinkAudioEl) {
      this.#sinkAudioEl.pause();
      this.#sinkAudioEl.srcObject = null;
      this.#sinkAudioEl = null;
    }
    this.#sinkDestNode = null;

    if (this.#audioContext?.close) {
      void this.#audioContext.close();
    }
    this.#audioContext = null;

    this.#emitStateChange();
    this.#emitParticipants();
  }

  destroy(): void {
    if (this.#destroyed) {
      return;
    }
    this.disconnect();
    this.#destroyed = true;
    for (const unsub of this.#unsubMesh) {
      unsub();
    }
    this.#unsubMesh = [];
    this.#peers.clear();
    this.#listeners.statechange.clear();
    this.#listeners.level.clear();
    this.#listeners.participants.clear();
    this.#listeners.peertrack.clear();
    this.#listeners.peerconnectionlost.clear();
  }

  setMuted(muted: boolean): void {
    if (this.#muted === muted) return;
    this.#muted = muted;
    this.#applyTransmissionGate(true);
    this.#emitStateChange();
  }

  setMode(mode: VoiceTransmissionMode): void {
    if (this.#mode === mode) return;
    this.#mode = mode;
    if (mode !== 'push-to-talk') {
      this.#pushToTalkActive = false;
    }
    if (mode !== 'voice-activity') {
      this.#vadActive = false;
    }
    this.#syncVadTimer();
    this.#applyTransmissionGate(true);
    this.#emitStateChange();
  }

  setPushToTalkActive(active: boolean): void {
    if (this.#pushToTalkActive === active) return;
    this.#pushToTalkActive = active;
    this.#applyTransmissionGate(true);
    this.#emitStateChange();
  }

  setVadConfig(config: { threshold?: number; holdMs?: number }): void {
    if (config.threshold !== undefined) {
      this.#vadThreshold = clamp(config.threshold, 0, 1);
    }
    if (config.holdMs !== undefined) {
      this.#vadHoldMs = Math.max(0, config.holdMs);
    }
    this.#emitStateChange();
  }

  /**
   * Samples the local microphone analyser node once, computes the RMS level
   * (`0..1`), updates voice-activity gating (if in `'voice-activity'` mode),
   * and returns the measured RMS level.
   */
  sampleVoiceActivity(): number {
    if (!this.#connected || !this.#localAnalyser) {
      return 0;
    }
    this.#localAnalyser.getFloatTimeDomainData(this.#localSamples);
    const rms = computeRms(this.#localSamples);
    this.#inputLevel = rms;

    if (this.#mode === 'voice-activity') {
      const now = this.#config.clock.performance.now();
      if (rms >= this.#vadThreshold) {
        this.#vadLastAboveMs = now;
        this.#vadActive = true;
      } else if (
        this.#vadActive &&
        now - this.#vadLastAboveMs >= this.#vadHoldMs
      ) {
        this.#vadActive = false;
      }
      const prevSpeaking = this.#isSpeaking;
      this.#applyTransmissionGate(true);
      if (prevSpeaking !== this.#isSpeaking) {
        this.#emitStateChange();
      }
    }

    for (const listener of this.#listeners.level) {
      listener(this.#inputLevel, this.#isSpeaking);
    }
    return rms;
  }

  setMasterVolume(volume: number): void {
    this.#masterVolume = clamp(volume, 0, 2);
    void this.#resumeAudioContext();
    this.#updateAllPeerAudioMixes();
    this.#emitStateChange();
    this.#emitParticipants();
  }

  /**
   * Routes remote voice audio playback to a specific `audiooutput` device ID
   * (e.g. Speakerphone, Earpiece, Bluetooth headset, or `''` for system default).
   * Returns `true` if routed, or `false` if the browser does not support `setSinkId`.
   */
  async setOutputDevice(deviceId: string): Promise<boolean> {
    this.#outputDeviceId = deviceId || '';
    const ok = await this.#applyOutputDeviceToContext();
    this.#emitStateChange();
    return ok;
  }

  setSpatialConfig(config: Partial<SpatialAudioConfig>): void {
    this.#spatialConfig = { ...this.#spatialConfig, ...config };
    this.#updateAllPeerAudioMixes();
    this.#emitParticipants();
  }

  setListenerPosition(listener: SpatialListenerState): void {
    this.#listener = {
      ...this.#listener,
      ...listener,
    };
    this.#updateAllPeerAudioMixes();
    this.#emitParticipants();
  }

  setPeerPosition(clientId: string, position: SpatialPosition | null): void {
    const rec = this.#ensurePeerRecord(clientId);
    rec.position = position
      ? { x: position.x, y: position.y, z: position.z ?? 0 }
      : null;
    this.#updatePeerAudioMix(rec);
    this.#emitParticipants();
  }

  setPeerAudio(clientId: string, settings: PeerAudioSettings): void {
    const rec = this.#ensurePeerRecord(clientId);
    if (settings.volume !== undefined) {
      rec.volume = clamp(settings.volume, 0, 2);
    }
    if (settings.muted !== undefined) {
      rec.muted = settings.muted;
    }
    if (settings.pan !== undefined) {
      rec.pan = clamp(settings.pan, -1, 1);
    }
    void this.#resumeAudioContext();
    this.#updatePeerAudioMix(rec);
    this.#emitParticipants();
  }

  getPeerAudioState(clientId: string): VoicePeerState {
    const rec = this.#ensurePeerRecord(clientId);
    return this.#toPeerState(rec);
  }

  getParticipants(): VoicePeerState[] {
    const ids = new Set<string>();
    for (const entry of this.#config.mesh.getAllPeerEntries()) {
      ids.add(entry.clientId);
    }
    for (const id of this.#peers.keys()) {
      ids.add(id);
    }
    const list: VoicePeerState[] = [];
    for (const id of ids) {
      if (id === this.#config.localClientId) continue;
      list.push(this.#toPeerState(this.#ensurePeerRecord(id)));
    }
    list.sort((a, b) =>
      (a.alias || a.clientId).localeCompare(b.alias || b.clientId)
    );
    return list;
  }

  /**
   * Re-establishes the voice WebRTC peer connection to `clientId` (e.g. after
   * a dropped/failed ICE connection or broadcaster recovery).
   */
  reconnectPeer(clientId: string): void {
    if (
      !this.#connected ||
      this.#destroyed ||
      clientId === this.#config.localClientId
    ) {
      return;
    }
    const rec = this.#peers.get(clientId);
    if (!rec || !rec.voiceJoined) {
      return;
    }
    this.#logger.info('reconnectPeer: re-initiating voice WebRTC offer', {
      clientId,
    });
    this.#closePeerConnection(rec);
    void this.#initiateVoiceOffer(rec);
    this.#emitParticipants();
  }

  /**
   * Resolves once all specified peers (or all currently voice-joined peers)
   * have an active voice WebRTC connection.
   */
  async waitForVoicePeers(targetClientIds?: string[]): Promise<void> {
    const getTargets = () => {
      if (targetClientIds) {
        return targetClientIds.filter(
          (id) => id !== this.#config.localClientId
        );
      }
      const joined: string[] = [];
      for (const rec of this.#peers.values()) {
        if (rec.voiceJoined) joined.push(rec.clientId);
      }
      return joined;
    };

    const allConnected = () => {
      const targets = getTargets();
      return (
        targets.length > 0 &&
        targets.every((id) => {
          const rec = this.#peers.get(id);
          return Boolean(rec && rec.voiceJoined && rec.connected);
        })
      );
    };

    if (allConnected()) {
      return;
    }

    await new Promise<void>((resolve) => {
      const check = () => {
        if (allConnected() || !this.#connected || this.#destroyed) {
          unsub();
          resolve();
        }
      };
      const unsub = this.on('participants', check);
    });
  }

  /**
   * Collects and resets the delta of peer-to-peer media bytes sent (`outbound-rtp`
   * `bytesSent`) across all active voice/media RTCPeerConnections via `getStats()`.
   */
  async consumeMediaBytesSentDelta(): Promise<number> {
    if (!this.#connected || this.#destroyed || this.#peers.size === 0) {
      return 0;
    }
    let totalDelta = 0;
    for (const rec of this.#peers.values()) {
      const pc = rec.pc;
      if (!pc || typeof pc.getStats !== 'function') {
        continue;
      }
      try {
        const report = await pc.getStats();
        if (rec.pc !== pc) {
          continue;
        }
        let sentBytes = 0;
        for (const [, stat] of report) {
          if (
            stat &&
            stat.type === 'outbound-rtp' &&
            typeof stat.bytesSent === 'number' &&
            Number.isFinite(stat.bytesSent) &&
            stat.bytesSent > 0
          ) {
            sentBytes += Math.floor(stat.bytesSent);
          }
        }
        const delta = Math.max(0, sentBytes - rec.lastMediaBytesSent);
        rec.lastMediaBytesSent = sentBytes;
        totalDelta += delta;
      } catch {
        // Ignore getStats() errors on closing/unsupported peer connections.
      }
    }
    return totalDelta;
  }

  #ensureAudioContext(): AudioContextLike | null {
    if (!this.#audioContext) {
      this.#audioContext = this.#config.createAudioContext
        ? this.#config.createAudioContext()
        : createDefaultAudioContext();
    }
    return this.#audioContext;
  }

  async #resumeAudioContext(): Promise<void> {
    if (
      this.#audioContext &&
      this.#audioContext.state === 'suspended' &&
      this.#audioContext.resume
    ) {
      try {
        await this.#audioContext.resume();
      } catch {
        // Ignore resume errors outside user gesture.
      }
    }
  }

  #setupLocalAnalyser(stream: MediaStreamLike): void {
    const ctx = this.#audioContext;
    if (!ctx) return;
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);
    this.#localAnalyserSource = source;
    this.#localAnalyser = analyser;
    this.#localSamples = new Float32Array(analyser.fftSize);
  }

  #syncVadTimer(): void {
    this.#stopVadTimer();
    if (
      this.#connected &&
      this.#mode === 'voice-activity' &&
      this.#vadAutoPoll &&
      this.#localAnalyser
    ) {
      this.#vadTimerId = this.#config.clock.setInterval(() => {
        this.sampleVoiceActivity();
      }, this.#vadIntervalMs);
    }
  }

  #stopVadTimer(): void {
    if (this.#vadTimerId !== null) {
      this.#config.clock.clearInterval(this.#vadTimerId);
      this.#vadTimerId = null;
    }
  }

  #computeShouldTransmit(): boolean {
    if (!this.#connected || !this.#localTxTrack || this.#muted) {
      return false;
    }
    if (this.#mode === 'open') {
      return true;
    }
    if (this.#mode === 'push-to-talk') {
      return this.#pushToTalkActive;
    }
    return this.#vadActive;
  }

  #applyTransmissionGate(broadcastIfChanged: boolean): void {
    const shouldTransmit = this.#computeShouldTransmit();
    if (this.#localTxTrack) {
      this.#localTxTrack.enabled = shouldTransmit;
    }
    this.#isSpeaking = shouldTransmit;
    if (
      broadcastIfChanged &&
      this.#connected &&
      (this.#lastBroadcastSpeaking !== this.#isSpeaking ||
        this.#lastBroadcastMuted !== this.#muted ||
        this.#lastBroadcastMode !== this.#mode)
    ) {
      this.#lastBroadcastSpeaking = this.#isSpeaking;
      this.#lastBroadcastMuted = this.#muted;
      this.#lastBroadcastMode = this.#mode;
      this.#broadcastState();
    }
  }

  #buildJoinMessage(): VoiceWireMessage {
    return {
      __lobbyVoice: 'join',
      sending: Boolean(this.#localTxTrack),
      muted: this.#muted,
      mode: this.#mode,
      speaking: this.#isSpeaking,
    };
  }

  #broadcastState(): void {
    this.#broadcastVoiceMessage({
      __lobbyVoice: 'state',
      speaking: this.#isSpeaking,
      muted: this.#muted,
      mode: this.#mode,
    });
  }

  #sendVoiceMessage(targetClientId: string, msg: VoiceWireMessage): void {
    this.#config.mesh.sendTo(targetClientId, 'ordered', msg);
  }

  #broadcastVoiceMessage(msg: VoiceWireMessage): void {
    this.#config.mesh.broadcast('ordered', msg);
  }

  #ensurePeerRecord(clientId: string): RemotePeerVoiceRecord {
    let rec = this.#peers.get(clientId);
    if (!rec) {
      rec = {
        clientId,
        voiceJoined: false,
        sending: false,
        remoteMuted: false,
        remoteMode: 'voice-activity',
        speaking: false,
        volume: 1,
        muted: false,
        pan: 0,
        position: null,
        pc: null,
        pendingIce: [],
        connected: false,
        offerPending: false,
        connectionState: 'idle',
        lastMediaBytesSent: 0,
        pipeline: null,
      };
      this.#peers.set(clientId, rec);
    }
    return rec;
  }

  async #handleVoiceMessage(
    fromClientId: string,
    msg: VoiceWireMessage
  ): Promise<void> {
    if (fromClientId === this.#config.localClientId) {
      return;
    }
    const rec = this.#ensurePeerRecord(fromClientId);

    switch (msg.__lobbyVoice) {
      case 'join': {
        rec.voiceJoined = true;
        rec.sending = msg.sending;
        rec.remoteMuted = msg.muted;
        rec.remoteMode = msg.mode;
        rec.speaking = msg.speaking;
        if (this.#connected) {
          this.#maybeStartPeerConnection(rec);
        }
        this.#emitParticipants();
        return;
      }
      case 'leave': {
        rec.voiceJoined = false;
        rec.sending = false;
        rec.speaking = false;
        this.#closePeerConnection(rec);
        this.#emitParticipants();
        return;
      }
      case 'state': {
        rec.speaking = msg.speaking;
        rec.remoteMuted = msg.muted;
        rec.remoteMode = msg.mode;
        this.#emitParticipants();
        return;
      }
      case 'offer': {
        if (!this.#connected) {
          return;
        }
        rec.voiceJoined = true;
        if (rec.offerPending && this.#config.localClientId < fromClientId) {
          return;
        }
        await this.#acceptVoiceOffer(rec, msg.sdp);
        return;
      }
      case 'answer': {
        if (!this.#connected || !rec.pc) {
          return;
        }
        rec.offerPending = false;
        await rec.pc.setRemoteDescription(msg.sdp);
        await this.#flushPendingIce(rec);
        return;
      }
      case 'ice': {
        if (!this.#connected) {
          return;
        }
        if (rec.pc && rec.pc.remoteDescription) {
          try {
            await rec.pc.addIceCandidate(msg.candidate);
          } catch {
            // Ignore stale or unsupported ICE candidates.
          }
        } else {
          rec.pendingIce.push(msg.candidate);
        }
        return;
      }
    }
  }

  #maybeStartPeerConnection(rec: RemotePeerVoiceRecord): void {
    if (!this.#connected || !rec.voiceJoined || rec.pc) {
      return;
    }
    const isOfferer = this.#config.localClientId < rec.clientId;
    if (isOfferer) {
      void this.#initiateVoiceOffer(rec);
    }
  }

  #createVoicePeerConnection(
    rec: RemotePeerVoiceRecord
  ): RTCPeerConnectionInterface {
    if (rec.pc) {
      this.#closePeerConnection(rec);
    }
    const pc = new this.#config.RTCPeerConnection(
      this.#config.rtcConfiguration
    );
    rec.pc = pc;
    rec.connected = false;
    rec.connectionState = 'connecting';

    if (this.#localTxTrack && this.#localTxStream && pc.addTrack) {
      pc.addTrack(this.#localTxTrack, this.#localTxStream);
    } else if (
      typeof (
        pc as unknown as {
          addTransceiver?: (
            kind: string,
            init: { direction: string }
          ) => unknown;
        }
      ).addTransceiver === 'function'
    ) {
      (
        pc as unknown as {
          addTransceiver: (
            kind: string,
            init: { direction: string }
          ) => unknown;
        }
      ).addTransceiver('audio', { direction: 'recvonly' });
    }

    pc.addEventListener('icecandidate', (event) => {
      if (event.candidate && rec.pc === pc && this.#connected) {
        this.#sendVoiceMessage(rec.clientId, {
          __lobbyVoice: 'ice',
          candidate: event.candidate.toJSON(),
        });
      }
    });

    const syncConnectionState = () => {
      if (rec.pc !== pc) return;
      const state = pc.connectionState;
      const iceState = pc.iceConnectionState;
      let nextState: VoiceConnectionState = state;
      if (iceState === 'failed' || iceState === 'disconnected') {
        nextState = iceState;
      } else if (
        (state === 'new' || state === 'connecting') &&
        (iceState === 'connected' || iceState === 'completed')
      ) {
        nextState = 'connected';
      }
      const nextConnected = nextState === 'connected';
      const prevState = rec.connectionState;
      if (
        prevState !== nextState ||
        rec.connected !== nextConnected
      ) {
        this.#logger.debug('voice pc state change', {
          peerId: rec.clientId,
          connectionState: state,
          iceConnectionState: iceState,
          effectiveState: nextState,
        });
        rec.connectionState = nextState;
        rec.connected = nextConnected;
        this.#emitParticipants();
        if (
          this.#connected &&
          rec.voiceJoined &&
          (nextState === 'failed' ||
            nextState === 'disconnected' ||
            nextState === 'closed')
        ) {
          this.#logger.warn('voice peer connection lost', {
            peerId: rec.clientId,
            state: nextState,
          });
          for (const listener of this.#listeners.peerconnectionlost) {
            listener(rec.clientId, nextState);
          }
        }
      }
    };

    pc.addEventListener('connectionstatechange', syncConnectionState);
    pc.addEventListener('iceconnectionstatechange', syncConnectionState);

    pc.addEventListener('track', (event) => {
      if (rec.pc !== pc || !this.#connected) return;
      const stream: MediaStreamLike =
        event.streams && event.streams.length > 0
          ? event.streams[0]
          : typeof MediaStream !== 'undefined' &&
              typeof MediaStreamTrack !== 'undefined' &&
              event.track instanceof MediaStreamTrack
            ? (new MediaStream([event.track]) as unknown as MediaStreamLike)
            : {
                id: `remote-audio-${rec.clientId}`,
                getTracks: () => [event.track],
                getAudioTracks: () =>
                  event.track.kind === 'audio' ? [event.track] : [],
              };
      this.#logger.info('remote voice track received', {
        peerId: rec.clientId,
        trackId: event.track.id,
        streamId: stream.id,
      });
      this.#attachRemoteAudioStream(rec, stream);
      for (const listener of this.#listeners.peertrack) {
        listener(rec.clientId, stream);
      }
      this.#emitParticipants();
    });

    return pc;
  }

  async #initiateVoiceOffer(rec: RemotePeerVoiceRecord): Promise<void> {
    const pc = this.#createVoicePeerConnection(rec);
    rec.offerPending = true;
    const rawOffer = await pc.createOffer();
    if (rec.pc !== pc || !this.#connected) return;
    const offer: RTCSessionDescriptionInit = rawOffer.sdp
      ? { ...rawOffer, sdp: enableOpusDtx(rawOffer.sdp) }
      : rawOffer;
    await pc.setLocalDescription(offer);
    if (rec.pc !== pc || !this.#connected) return;
    this.#sendVoiceMessage(rec.clientId, {
      __lobbyVoice: 'offer',
      sdp: offer,
    });
  }

  async #acceptVoiceOffer(
    rec: RemotePeerVoiceRecord,
    offer: RTCSessionDescriptionInit
  ): Promise<void> {
    const pc = this.#createVoicePeerConnection(rec);
    await pc.setRemoteDescription(offer);
    if (rec.pc !== pc || !this.#connected) return;
    await this.#flushPendingIce(rec);
    const rawAnswer = await pc.createAnswer();
    if (rec.pc !== pc || !this.#connected) return;
    const answer: RTCSessionDescriptionInit = rawAnswer.sdp
      ? { ...rawAnswer, sdp: enableOpusDtx(rawAnswer.sdp) }
      : rawAnswer;
    await pc.setLocalDescription(answer);
    this.#sendVoiceMessage(rec.clientId, {
      __lobbyVoice: 'answer',
      sdp: answer,
    });
  }

  async #flushPendingIce(rec: RemotePeerVoiceRecord): Promise<void> {
    if (!rec.pc) return;
    const queued = rec.pendingIce.splice(0);
    for (const candidate of queued) {
      if (!rec.pc) return;
      try {
        await rec.pc.addIceCandidate(candidate);
      } catch {
        // Ignore stale or unsupported ICE candidates so remaining ones are still added.
      }
    }
  }

  #getPlaybackDestination(ctx: AudioContextLike): AudioNodeLike {
    return this.#sinkDestNode ?? ctx.destination;
  }

  async #applyOutputDeviceToContext(): Promise<boolean> {
    const ctx = this.#audioContext;
    if (!ctx) {
      return true;
    }
    const sinkId = this.#outputDeviceId;

    // 1. Prefer Web Audio API AudioContext.setSinkId (Chrome/Edge/Android Chrome 110+).
    if (typeof ctx.setSinkId === 'function') {
      try {
        await ctx.setSinkId(sinkId);
        return true;
      } catch {
        // Fall through to HTMLAudioElement.setSinkId fallback if available.
      }
    }

    // 2. Fallback: route Web Audio output through a MediaStreamDestination -> <audio>.setSinkId().
    if (
      typeof document !== 'undefined' &&
      typeof ctx.createMediaStreamDestination === 'function'
    ) {
      if (!sinkId && !this.#sinkAudioEl) {
        return true;
      }
      if (!this.#sinkAudioEl) {
        const audioEl = document.createElement('audio') as HTMLAudioElement & {
          setSinkId?: (id: string) => Promise<void>;
        };
        if (typeof audioEl.setSinkId !== 'function') {
          return false;
        }
        const destNode = ctx.createMediaStreamDestination();
        audioEl.autoplay = true;
        audioEl.srcObject = destNode.stream as unknown as MediaStream;
        this.#sinkDestNode = destNode;
        this.#sinkAudioEl = audioEl;
        // Re-route any already attached remote pipelines into the MediaStreamDestination.
        for (const rec of this.#peers.values()) {
          if (rec.pipeline) {
            const tail = rec.pipeline.pannerNode ?? rec.pipeline.gainNode;
            if (tail) {
              tail.disconnect?.();
              tail.connect(destNode);
            }
          }
        }
      }
      if (typeof this.#sinkAudioEl.setSinkId === 'function') {
        try {
          await this.#sinkAudioEl.setSinkId(sinkId);
          void this.#sinkAudioEl.play().catch(() => {});
          return true;
        } catch {
          return false;
        }
      }
    }

    return !sinkId;
  }

  #attachRemoteAudioStream(
    rec: RemotePeerVoiceRecord,
    stream: MediaStreamLike
  ): void {
    this.#teardownRemotePipeline(rec);

    const ctx = this.#ensureAudioContext();
    void this.#resumeAudioContext();
    let source: AudioNodeLike | null = null;
    let gainNode: GainNodeLike | null = null;
    let pannerNode: StereoPannerNodeLike | null = null;
    let audioEl: HTMLAudioElement | null = null;

    if (ctx) {
      const playbackDest = this.#getPlaybackDestination(ctx);
      source = ctx.createMediaStreamSource(stream);
      gainNode = ctx.createGain();
      source.connect(gainNode);
      if (typeof ctx.createStereoPanner === 'function') {
        pannerNode = ctx.createStereoPanner();
        gainNode.connect(pannerNode);
        pannerNode.connect(playbackDest);
      } else {
        gainNode.connect(playbackDest);
      }
    }

    // Chromium requires remote WebRTC MediaStreams to be attached to a muted
    // <audio> element for MediaStreamAudioSourceNode to pull audio frames.
    if (
      typeof document !== 'undefined' &&
      typeof document.createElement === 'function' &&
      typeof MediaStream !== 'undefined' &&
      stream instanceof MediaStream
    ) {
      audioEl = document.createElement('audio');
      audioEl.muted = true;
      audioEl.autoplay = true;
      audioEl.srcObject = stream;
      void audioEl.play().catch(() => {
        // Ignore autoplay rejection.
      });
    }

    rec.pipeline = { stream, source, gainNode, pannerNode, audioEl };
    this.#updatePeerAudioMix(rec);
  }

  #teardownRemotePipeline(rec: RemotePeerVoiceRecord): void {
    if (!rec.pipeline) return;
    const { source, gainNode, pannerNode, audioEl } = rec.pipeline;
    if (source?.disconnect) source.disconnect();
    if (gainNode?.disconnect) gainNode.disconnect();
    if (pannerNode?.disconnect) pannerNode.disconnect();
    if (audioEl) {
      audioEl.pause();
      audioEl.srcObject = null;
    }
    rec.pipeline = null;
  }

  #closePeerConnection(rec: RemotePeerVoiceRecord): void {
    this.#teardownRemotePipeline(rec);
    rec.pendingIce = [];
    rec.connected = false;
    rec.offerPending = false;
    rec.connectionState = 'idle';
    rec.lastMediaBytesSent = 0;
    if (rec.pc) {
      const pc = rec.pc;
      rec.pc = null;
      pc.close();
    }
  }

  #teardownPeer(clientId: string, deleteRecord: boolean): void {
    const rec = this.#peers.get(clientId);
    if (!rec) return;
    this.#closePeerConnection(rec);
    if (deleteRecord) {
      this.#peers.delete(clientId);
    }
  }

  #computeEffectiveMix(rec: RemotePeerVoiceRecord): {
    distance: number;
    attenuation: number;
    effectiveGain: number;
    effectivePan: number;
  } {
    let distance = 0;
    let attenuation = 1;
    let effectivePan = rec.pan;

    if (rec.position && this.#spatialConfig.enabled) {
      const mix = computeSpatialMix(
        this.#listener,
        rec.position,
        this.#spatialConfig
      );
      distance = mix.distance;
      attenuation = mix.attenuation;
      effectivePan = mix.pan;
    }

    const effectiveGain = rec.muted
      ? 0
      : clamp(this.#masterVolume * rec.volume * attenuation, 0, 2);

    return {
      distance,
      attenuation,
      effectiveGain,
      effectivePan: clamp(effectivePan, -1, 1),
    };
  }

  #updatePeerAudioMix(rec: RemotePeerVoiceRecord): void {
    if (!rec.pipeline) return;
    const { effectiveGain, effectivePan } = this.#computeEffectiveMix(rec);
    if (rec.pipeline.gainNode) {
      rec.pipeline.gainNode.gain.value = effectiveGain;
    }
    if (rec.pipeline.pannerNode) {
      rec.pipeline.pannerNode.pan.value = effectivePan;
    }
  }

  #updateAllPeerAudioMixes(): void {
    for (const rec of this.#peers.values()) {
      this.#updatePeerAudioMix(rec);
    }
  }

  #toPeerState(rec: RemotePeerVoiceRecord): VoicePeerState {
    const entry = this.#config.mesh.getPeerEntry(rec.clientId);
    const { distance, attenuation, effectiveGain, effectivePan } =
      this.#computeEffectiveMix(rec);
    return {
      clientId: rec.clientId,
      userId: entry?.userId,
      username: entry?.username,
      alias: entry?.alias,
      voiceJoined: rec.voiceJoined,
      sending: rec.sending,
      connected: rec.connected,
      connectionState: rec.connectionState,
      speaking: rec.speaking,
      remoteMuted: rec.remoteMuted,
      remoteMode: rec.remoteMode,
      volume: rec.volume,
      muted: rec.muted,
      pan: rec.pan,
      position: rec.position ? { ...rec.position } : null,
      distance,
      attenuation,
      effectiveGain,
      effectivePan,
    };
  }

  #emitStateChange(): void {
    for (const listener of this.#listeners.statechange) {
      listener();
    }
  }

  #emitParticipants(): void {
    if (this.#listeners.participants.size === 0) return;
    const snapshot = this.getParticipants();
    for (const listener of this.#listeners.participants) {
      listener(snapshot);
    }
  }
}
