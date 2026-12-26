import type {
  AnalyserNodeLike,
  AudioContextLike,
  AudioNodeLike,
  BiquadFilterNodeLike,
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
import { isReportServerTurnRelayed } from './rtc_stats.ts';

export type VoiceTransmissionMode = 'open' | 'push-to-talk' | 'voice-activity';
export type VadMode = 'auto' | 'manual';
export type SpatialDistanceModel = 'linear' | 'inverse' | 'exponential';

export interface AdaptiveVadConfig {
  /** Hold time (ms) to keep gate open after speech drops below close threshold (default 300). */
  holdMs?: number;
  /** Minimum open threshold floor so near-zero electrical hum does not chatter (default 0.0035). */
  minOpenThreshold?: number;
  /** Maximum open threshold ceiling so noisy rooms remain speakable (default 0.18). */
  maxOpenThreshold?: number;
  /** Multiplier applied to estimated noiseFloor for open threshold (default 2.4). */
  openMultiplier?: number;
  /** Additive margin for open threshold (default 0.0025). */
  openMargin?: number;
  /** Multiplier applied to estimated noiseFloor for close threshold (default 1.65). */
  closeMultiplier?: number;
  /** Additive margin for close threshold (default 0.0012). */
  closeMargin?: number;
  /** Continuous onset duration (ms) required for moderate signals to ignore brief clicks (default 45). */
  onsetMs?: number;
  /** Strong signal factor (>= openThreshold * strongOnsetFactor opens immediately, default 2.5). */
  strongOnsetFactor?: number;
  /** Continuous open duration (ms) before steady-noise minimum-statistics recovery engages (default 3000). */
  stuckOpenMs?: number;
}

export interface AdaptiveVadSample {
  level: number;
  active: boolean;
  openThreshold: number;
  closeThreshold: number;
  noiseFloor: number;
}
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
  /** Minimum attenuation floor (`0..1`, default `0`). When `> 0`, far peers never fade to silence. */
  minGain?: number;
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
  relayed: boolean;
  relayedBy: string | null;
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
  vadMode?: VadMode;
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
  /** Server-issued TURN URLs active for voice (used to classify TURN relay stats). */
  serverTurnUrls?: string[];
  logger?: LoggerInterface;
  getUserMedia?: (constraints: {
    audio: boolean | MediaTrackConstraints;
  }) => Promise<MediaStreamLike>;
  createAudioContext?: () => AudioContextLike;
  /** Watchdog timeout (ms) before treating a stalled connecting voice PC as failed (default 6000). */
  connectTimeoutMs?: number;
  /** Base backoff delay (ms) between direct voice retry attempts (default 1000). */
  retryBaseDelayMs?: number;
  /** Maximum direct retry attempts before falling back to P2P media track relay (default 2). */
  maxDirectRetries?: number;
  /** Optional connectivity-aware relay peer selector shared with LobbyRoom. */
  selectRelayPeer?: (
    originClientId: string,
    targetClientId: string,
    eligibleRelayIds: readonly string[],
    excludeIds: ReadonlySet<string>
  ) => string | null;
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
    }
  | {
      __lobbyVoice: 'retry';
    }
  | {
      __lobbyVoice: 'relay-request';
      originClientId: string;
    }
  | {
      __lobbyVoice: 'relay-reject';
      originClientId: string;
      reason: string;
    }
  | {
      __lobbyVoice: 'relay-offer';
      originClientId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      __lobbyVoice: 'relay-answer';
      originClientId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      __lobbyVoice: 'relay-ice';
      originClientId: string;
      direction: 'to-target' | 'to-relay';
      candidate: RTCIceCandidateInit;
    }
  | {
      __lobbyVoice: 'relay-stop';
      originClientId: string;
    };

export interface VoiceEventMap {
  statechange: () => void;
  level: (level: number, speaking: boolean, effectiveThreshold: number) => void;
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
  directConnected: boolean;
  connected: boolean;
  offerPending: boolean;
  connectionState: VoiceConnectionState;
  lastMediaBytesSent: number;
  inboundStream: MediaStreamLike | null;
  pipeline: RemoteAudioPipeline | null;
  directAttempts: number;
  connectTimerId: number | null;
  retryTimerId: number | null;
  relayedBy: string | null;
  relayPending: boolean;
  inboundRelayPc: RTCPeerConnectionInterface | null;
  inboundRelayPendingIce: RTCIceCandidateInit[];
  inboundRelayConnected: boolean;
  relayTimerId: number | null;
  failedRelays: Set<string>;
}

interface RelayOutboundRecord {
  key: string;
  originClientId: string;
  targetClientId: string;
  pc: RTCPeerConnectionInterface;
  pendingIce: RTCIceCandidateInit[];
  lastMediaBytesSent: number;
  forwardedTrackId: string | null;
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
  const minGain = clamp(config.minGain ?? 0, 0, 1);

  let attenuation = 1;
  if (rolloff === 0) {
    attenuation = 1;
  } else if (config.distanceModel === 'linear') {
    const d = clamp(distance, refDistance, maxDistance);
    const raw = clamp(
      1 - rolloff * ((d - refDistance) / (maxDistance - refDistance)),
      0,
      1
    );
    attenuation = minGain + (1 - minGain) * raw;
  } else if (config.distanceModel === 'inverse') {
    if (minGain > 0) {
      const d = Number.isFinite(config.maxDistance)
        ? clamp(distance, refDistance, maxDistance)
        : Math.max(distance, refDistance);
      const raw = clamp(
        refDistance / (refDistance + rolloff * (d - refDistance)),
        0,
        1
      );
      attenuation = Math.max(minGain, raw);
    } else if (Number.isFinite(config.maxDistance) && distance >= maxDistance) {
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
    if (minGain > 0) {
      const d = Number.isFinite(config.maxDistance)
        ? clamp(distance, refDistance, maxDistance)
        : Math.max(distance, refDistance);
      const raw = clamp(Math.pow(d / refDistance, -rolloff), 0, 1);
      attenuation = Math.max(minGain, raw);
    } else if (Number.isFinite(config.maxDistance) && distance >= maxDistance) {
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

/**
 * Adaptive Voice Activity Detection (Auto-VAD) tracker.
 *
 * Continuously estimates the ambient room noise floor using asymmetric
 * continuous-time exponential smoothing (fast decay down, slow rise when idle)
 * plus minimum-statistics recovery if steady background noise (e.g. a fan or AC)
 * turns on mid-call. Uses hysteresis (higher open threshold, lower close
 * threshold) and a short onset guard so brief clicks/key-taps don't chatter
 * while quiet microphones in quiet rooms trigger cleanly without manual tuning.
 */
export class AdaptiveVadTracker {
  #holdMs: number;
  #minOpenThreshold: number;
  #maxOpenThreshold: number;
  #openMultiplier: number;
  #openMargin: number;
  #closeMultiplier: number;
  #closeMargin: number;
  #onsetMs: number;
  #strongOnsetFactor: number;
  #stuckOpenMs: number;

  #initialized: boolean = false;
  #noiseFloor: number = 0.002;
  #openMinRms: number = 0.002;
  #active: boolean = false;
  #lastSampleMs: number | null = null;
  #lastAboveMs: number = -Infinity;
  #onsetStartMs: number | null = null;
  #continuousOpenMs: number = 0;

  constructor(config: AdaptiveVadConfig = {}) {
    this.#holdMs = Math.max(0, config.holdMs ?? 300);
    this.#minOpenThreshold = clamp(config.minOpenThreshold ?? 0.0035, 0.0005, 0.5);
    this.#maxOpenThreshold = clamp(
      config.maxOpenThreshold ?? 0.18,
      this.#minOpenThreshold,
      1
    );
    this.#openMultiplier = Math.max(1.1, config.openMultiplier ?? 2.4);
    this.#openMargin = Math.max(0, config.openMargin ?? 0.0025);
    this.#closeMultiplier = Math.max(1.0, config.closeMultiplier ?? 1.65);
    this.#closeMargin = Math.max(0, config.closeMargin ?? 0.0012);
    this.#onsetMs = Math.max(0, config.onsetMs ?? 45);
    this.#strongOnsetFactor = Math.max(1, config.strongOnsetFactor ?? 2.5);
    this.#stuckOpenMs = Math.max(500, config.stuckOpenMs ?? 3000);
  }

  get active(): boolean {
    return this.#active;
  }

  get noiseFloor(): number {
    return this.#noiseFloor;
  }

  get openThreshold(): number {
    return clamp(
      this.#noiseFloor * this.#openMultiplier + this.#openMargin,
      this.#minOpenThreshold,
      this.#maxOpenThreshold
    );
  }

  get closeThreshold(): number {
    const open = this.openThreshold;
    return clamp(
      this.#noiseFloor * this.#closeMultiplier + this.#closeMargin,
      this.#minOpenThreshold * 0.55,
      open * 0.82
    );
  }

  setHoldMs(holdMs: number): void {
    this.#holdMs = Math.max(0, holdMs);
  }

  reset(): void {
    this.#initialized = false;
    this.#noiseFloor = 0.002;
    this.#openMinRms = 0.002;
    this.#active = false;
    this.#lastSampleMs = null;
    this.#lastAboveMs = -Infinity;
    this.#onsetStartMs = null;
    this.#continuousOpenMs = 0;
  }

  update(rms: number, nowMs: number): AdaptiveVadSample {
    const level = clamp(rms, 0, 1);
    if (!this.#initialized) {
      this.#initialized = true;
      this.#noiseFloor = clamp(level, 0.0005, 0.025);
      this.#openMinRms = level;
      this.#lastSampleMs = nowMs;
    }

    const dtMs =
      this.#lastSampleMs !== null
        ? clamp(nowMs - this.#lastSampleMs, 0, 1000)
        : 50;
    this.#lastSampleMs = nowMs;

    let openThreshold = this.openThreshold;

    if (!this.#active) {
      if (level >= openThreshold) {
        const strongOnset =
          this.#onsetMs <= 0 ||
          level >= openThreshold * this.#strongOnsetFactor;
        if (strongOnset) {
          this.#openGate(level, nowMs);
        } else {
          if (this.#onsetStartMs === null) {
            this.#onsetStartMs = nowMs;
          }
          if (nowMs - this.#onsetStartMs >= this.#onsetMs) {
            this.#openGate(level, nowMs);
          }
        }
      } else {
        this.#onsetStartMs = null;
        if (dtMs > 0) {
          if (level < this.#noiseFloor) {
            const alphaDown = 1 - Math.exp(-dtMs / 250);
            this.#noiseFloor += (level - this.#noiseFloor) * alphaDown;
          } else {
            const alphaUpIdle = 1 - Math.exp(-dtMs / 1200);
            this.#noiseFloor += (level - this.#noiseFloor) * alphaUpIdle;
          }
          this.#noiseFloor = clamp(this.#noiseFloor, 0.0005, 0.12);
        }
      }
    } else {
      this.#continuousOpenMs += dtMs;
      if (dtMs > 0 && level < this.#noiseFloor) {
        const alphaDown = 1 - Math.exp(-dtMs / 250);
        this.#noiseFloor += (level - this.#noiseFloor) * alphaDown;
      }

      if (level < this.#openMinRms) {
        this.#openMinRms = level;
      } else if (dtMs > 0) {
        const alphaMinRelax = 1 - Math.exp(-dtMs / 1500);
        this.#openMinRms += (level - this.#openMinRms) * alphaMinRelax;
      }

      if (
        dtMs > 0 &&
        this.#continuousOpenMs >= this.#stuckOpenMs &&
        this.#openMinRms > this.#noiseFloor
      ) {
        const alphaStuck = 1 - Math.exp(-dtMs / 1800);
        this.#noiseFloor += (this.#openMinRms - this.#noiseFloor) * alphaStuck;
      }

      this.#noiseFloor = clamp(this.#noiseFloor, 0.0005, 0.12);

      const closeThreshold = this.closeThreshold;
      if (level >= closeThreshold) {
        this.#lastAboveMs = nowMs;
      } else if (nowMs - this.#lastAboveMs >= this.#holdMs) {
        this.#active = false;
        this.#continuousOpenMs = 0;
        this.#onsetStartMs = null;
      }
    }

    openThreshold = this.openThreshold;
    return {
      level,
      active: this.#active,
      openThreshold,
      closeThreshold: this.closeThreshold,
      noiseFloor: this.#noiseFloor,
    };
  }

  #openGate(level: number, nowMs: number): void {
    this.#active = true;
    this.#lastAboveMs = nowMs;
    this.#continuousOpenMs = 0;
    this.#openMinRms = level;
    this.#onsetStartMs = null;
  }
}

export class VoiceChat {
  #config: VoiceChatConfig;
  #logger: LoggerInterface;
  #connected: boolean = false;
  #connecting: boolean = false;
  #destroyed: boolean = false;
  #connectTimeoutMs: number;
  #retryBaseDelayMs: number;
  #maxDirectRetries: number;
  #mode: VoiceTransmissionMode = 'voice-activity';
  #muted: boolean = false;
  #pushToTalkActive: boolean = false;
  #vadMode: VadMode = 'auto';
  #vadActive: boolean = false;
  #vadLastAboveMs: number = -Infinity;
  #vadThreshold: number = 0.02;
  #vadHoldMs: number = 300;
  #vadIntervalMs: number = 50;
  #vadAutoPoll: boolean = true;
  #vadTimerId: number | null = null;
  #adaptiveVad: AdaptiveVadTracker = new AdaptiveVadTracker({ holdMs: 300 });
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
    minGain: 0,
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
  #localAnalyserFilter: BiquadFilterNodeLike | null = null;
  #localAnalyser: AnalyserNodeLike | null = null;
  #localSamples: Float32Array<ArrayBuffer> = new Float32Array(256);

  #peers: Map<string, RemotePeerVoiceRecord> = new Map();
  #earlyOffers: Map<
    string,
    { sdp: RTCSessionDescriptionInit; ice: RTCIceCandidateInit[] }
  > = new Map();
  #relayOutbound: Map<string, RelayOutboundRecord> = new Map();
  #serverTurnUrls: string[] = [];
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
    this.#serverTurnUrls = config.serverTurnUrls
      ? [...config.serverTurnUrls]
      : [];
    this.#connectTimeoutMs =
      config.connectTimeoutMs ?? (typeof window !== 'undefined' ? 6_000 : 0);
    this.#retryBaseDelayMs = config.retryBaseDelayMs ?? 1_000;
    this.#maxDirectRetries = config.maxDirectRetries ?? 2;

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
      config.mesh.onPeerUpgraded((entry) => {
        if (this.#destroyed) return;
        this.retryFailedPeers(entry.clientId);
      }),
      config.mesh.onPeerLeft((clientId) => {
        if (this.#destroyed) return;
        this.#handlePeerDeparted(clientId, true);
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

  get vadMode(): VadMode {
    return this.#vadMode;
  }

  get vadThreshold(): number {
    return this.#vadThreshold;
  }

  get effectiveVadThreshold(): number {
    return this.#vadMode === 'auto'
      ? this.#adaptiveVad.openThreshold
      : this.#vadThreshold;
  }

  get vadNoiseFloor(): number {
    return this.#adaptiveVad.noiseFloor;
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
    if (this.#connected || this.#connecting) {
      return;
    }
    this.#connecting = true;
    try {
      if (options.mode) {
        this.#mode = options.mode;
      }
      if (options.muted !== undefined) {
        this.#muted = options.muted;
      }
      if (options.vadMode !== undefined) {
        this.#vadMode = options.vadMode;
      } else if (options.vadThreshold !== undefined) {
        this.#vadMode = 'manual';
      }
      if (options.vadThreshold !== undefined) {
        this.#vadThreshold = clamp(options.vadThreshold, 0, 1);
      }
      if (options.vadHoldMs !== undefined) {
        this.#vadHoldMs = Math.max(0, options.vadHoldMs);
      }
      this.#adaptiveVad.setHoldMs(this.#vadHoldMs);
      this.#adaptiveVad.reset();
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
          throw new Error(
            'Provided media stream does not contain an audio track'
          );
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

      if (this.#destroyed) {
        return;
      }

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

      // Drain any offers that arrived while getUserMedia() was pending.
      const bufferedOffers = Array.from(this.#earlyOffers.entries());
      this.#earlyOffers.clear();
      for (const [peerId, early] of bufferedOffers) {
        const rec = this.#ensurePeerRecord(peerId);
        rec.voiceJoined = true;
        rec.pendingIce.push(...early.ice);
        if (this.#config.localClientId > peerId) {
          void this.#acceptVoiceOffer(rec, early.sdp);
        }
      }

      // Initiate offers (or arm watchdog) for remote peers already in voice.
      for (const record of this.#peers.values()) {
        if (record.voiceJoined) {
          this.#maybeStartPeerConnection(record);
        }
      }

      this.#emitStateChange();
      this.#emitParticipants();
    } finally {
      this.#connecting = false;
      if (!this.#connected) {
        this.#earlyOffers.clear();
      }
    }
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
    this.#earlyOffers.clear();
    this.#closeAllOutboundRelays(true);

    for (const clientId of Array.from(this.#peers.keys())) {
      const rec = this.#peers.get(clientId)!;
      this.#closeInboundRelay(rec, true);
      this.#closePeerConnection(rec, true);
    }

    if (this.#localAnalyserSource?.disconnect) {
      this.#localAnalyserSource.disconnect();
    }
    if (this.#localAnalyserFilter?.disconnect) {
      this.#localAnalyserFilter.disconnect();
    }
    this.#localAnalyserSource = null;
    this.#localAnalyserFilter = null;
    this.#localAnalyser = null;
    this.#adaptiveVad.reset();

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

  setVadConfig(config: {
    mode?: VadMode;
    threshold?: number;
    holdMs?: number;
  }): void {
    if (config.mode !== undefined) {
      if (this.#vadMode !== config.mode) {
        this.#vadMode = config.mode;
        if (config.mode === 'auto') {
          this.#adaptiveVad.reset();
        }
      }
    } else if (config.threshold !== undefined) {
      this.#vadMode = 'manual';
    }
    if (config.threshold !== undefined) {
      this.#vadThreshold = clamp(config.threshold, 0, 1);
    }
    if (config.holdMs !== undefined) {
      this.#vadHoldMs = Math.max(0, config.holdMs);
      this.#adaptiveVad.setHoldMs(this.#vadHoldMs);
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
      if (this.#vadMode === 'auto') {
        const sample = this.#adaptiveVad.update(rms, now);
        this.#vadActive = sample.active;
      } else {
        if (rms >= this.#vadThreshold) {
          this.#vadLastAboveMs = now;
          this.#vadActive = true;
        } else if (
          this.#vadActive &&
          now - this.#vadLastAboveMs >= this.#vadHoldMs
        ) {
          this.#vadActive = false;
        }
      }
      const prevSpeaking = this.#isSpeaking;
      this.#applyTransmissionGate(true);
      if (prevSpeaking !== this.#isSpeaking) {
        this.#emitStateChange();
      }
    }

    const effectiveThreshold = this.effectiveVadThreshold;
    for (const listener of this.#listeners.level) {
      listener(this.#inputLevel, this.#isSpeaking, effectiveThreshold);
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
    rec.directAttempts = 0;
    rec.failedRelays.clear();
    this.#closeInboundRelay(rec, true);
    this.#closePeerConnection(rec, true);
    void this.#initiateVoiceOffer(rec);
    this.#emitParticipants();
  }

  /**
   * Re-attempts direct voice WebRTC connections for any voice-joined peers
   * whose media connection is currently failed, disconnected, or idle (without
   * interrupting already-connected peers). Called automatically when a peer's
   * PeerMesh link upgrades from WS relay or when the device wakes/comes online.
   */
  retryFailedPeers(targetClientId?: string): number {
    if (!this.#connected || this.#destroyed) {
      return 0;
    }
    let initiated = 0;
    for (const rec of this.#peers.values()) {
      if (targetClientId && rec.clientId !== targetClientId) {
        continue;
      }
      if (
        !rec.voiceJoined ||
        rec.directConnected ||
        rec.inboundRelayConnected ||
        rec.relayPending ||
        rec.retryTimerId !== null ||
        rec.connectionState === 'connecting' ||
        !this.#config.mesh.isPeerReady(rec.clientId)
      ) {
        continue;
      }
      this.#logger.info('retrying failed/disconnected voice peer connection', {
        peerId: rec.clientId,
        previousState: rec.connectionState,
      });
      rec.directAttempts = 0;
      rec.failedRelays.clear();
      this.#closePeerConnection(rec, false);
      if (this.#config.localClientId < rec.clientId) {
        void this.#initiateVoiceOffer(rec);
      } else {
        rec.connectionState = 'connecting';
        this.#armDirectConnectWatchdog(rec);
        this.#sendVoiceMessage(rec.clientId, { __lobbyVoice: 'retry' });
      }
      initiated += 1;
    }
    if (initiated > 0) {
      this.#emitParticipants();
    }
    return initiated;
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

  updateRtcConfiguration(
    rtcConfiguration: RTCConfiguration,
    serverTurnUrls?: readonly string[]
  ): void {
    this.#config = {
      ...this.#config,
      rtcConfiguration,
    };
    if (serverTurnUrls !== undefined) {
      this.#serverTurnUrls = [...serverTurnUrls];
    }
  }

  /**
   * Collects and resets the delta of outbound voice/media bytes sent (`outbound-rtp`
   * `bytesSent`) across all active voice/media RTCPeerConnections via `getStats()`,
   * split between direct P2P media and server-TURN-relayed media.
   */
  async consumeMediaBytesSentBreakdown(): Promise<{
    directBytes: number;
    turnRelayBytes: number;
  }> {
    if (
      !this.#connected ||
      this.#destroyed ||
      (this.#peers.size === 0 && this.#relayOutbound.size === 0)
    ) {
      return { directBytes: 0, turnRelayBytes: 0 };
    }
    let directBytes = 0;
    let turnRelayBytes = 0;
    const readStatsDelta = async (
      pc: RTCPeerConnectionInterface,
      isStillCurrent: () => boolean,
      getLast: () => number,
      setLast: (bytes: number) => void
    ) => {
      if (typeof pc.getStats !== 'function') {
        return;
      }
      try {
        const report = await pc.getStats();
        if (!isStillCurrent()) {
          return;
        }
        const entries = Array.from(report);
        let sentBytes = 0;
        for (const [, stat] of entries) {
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
        const delta = Math.max(0, sentBytes - getLast());
        setLast(sentBytes);
        if (delta > 0) {
          if (isReportServerTurnRelayed(entries, this.#serverTurnUrls)) {
            turnRelayBytes += delta;
          } else {
            directBytes += delta;
          }
        }
      } catch {
        // Ignore getStats() errors on closing/unsupported peer connections.
      }
    };

    for (const rec of this.#peers.values()) {
      const pc = rec.pc;
      if (!pc) continue;
      await readStatsDelta(
        pc,
        () => rec.pc === pc,
        () => rec.lastMediaBytesSent,
        (b) => {
          rec.lastMediaBytesSent = b;
        }
      );
    }

    for (const relay of this.#relayOutbound.values()) {
      const pc = relay.pc;
      await readStatsDelta(
        pc,
        () => this.#relayOutbound.get(relay.key) === relay && relay.pc === pc,
        () => relay.lastMediaBytesSent,
        (b) => {
          relay.lastMediaBytesSent = b;
        }
      );
    }
    return { directBytes, turnRelayBytes };
  }

  /**
   * Collects and resets the total delta of peer-to-peer media bytes sent
   * (`outbound-rtp` `bytesSent`) across all active voice/media RTCPeerConnections.
   */
  async consumeMediaBytesSentDelta(): Promise<number> {
    const { directBytes, turnRelayBytes } =
      await this.consumeMediaBytesSentBreakdown();
    return directBytes + turnRelayBytes;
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
    if (typeof ctx.createBiquadFilter === 'function') {
      // Speech-band bandpass (~350 Hz - 3400 Hz) feeds the VAD analyser ONLY so
      // low-frequency fan/desk rumble and high-frequency hiss don't false-trigger
      // while the transmitted audio track remains full-bandwidth Opus.
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 1100;
      filter.Q.value = 0.65;
      source.connect(filter);
      filter.connect(analyser);
      this.#localAnalyserFilter = filter;
    } else {
      source.connect(analyser);
      this.#localAnalyserFilter = null;
    }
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
        directConnected: false,
        connected: false,
        offerPending: false,
        connectionState: 'idle',
        lastMediaBytesSent: 0,
        inboundStream: null,
        pipeline: null,
        directAttempts: 0,
        connectTimerId: null,
        retryTimerId: null,
        relayedBy: null,
        relayPending: false,
        inboundRelayPc: null,
        inboundRelayPendingIce: [],
        inboundRelayConnected: false,
        relayTimerId: null,
        failedRelays: new Set(),
      };
      this.#peers.set(clientId, rec);
    }
    return rec;
  }

  #clearDirectTimers(rec: RemotePeerVoiceRecord): void {
    if (rec.connectTimerId !== null) {
      this.#config.clock.clearTimeout(rec.connectTimerId);
      rec.connectTimerId = null;
    }
    if (rec.retryTimerId !== null) {
      this.#config.clock.clearTimeout(rec.retryTimerId);
      rec.retryTimerId = null;
    }
  }

  #clearRelayTimer(rec: RemotePeerVoiceRecord): void {
    if (rec.relayTimerId !== null) {
      this.#config.clock.clearTimeout(rec.relayTimerId);
      rec.relayTimerId = null;
    }
  }

  #armDirectConnectWatchdog(rec: RemotePeerVoiceRecord): void {
    if (rec.connectTimerId !== null) {
      this.#config.clock.clearTimeout(rec.connectTimerId);
      rec.connectTimerId = null;
    }
    if (
      !this.#connected ||
      this.#destroyed ||
      !rec.voiceJoined ||
      rec.directConnected ||
      this.#connectTimeoutMs <= 0
    ) {
      return;
    }
    rec.connectTimerId = this.#config.clock.setTimeout(() => {
      rec.connectTimerId = null;
      if (
        !this.#connected ||
        this.#destroyed ||
        !rec.voiceJoined ||
        rec.directConnected ||
        rec.inboundRelayConnected
      ) {
        return;
      }
      this.#logger.warn('voice direct connection timed out; retrying', {
        peerId: rec.clientId,
        attempts: rec.directAttempts,
      });
      this.#scheduleDirectRecoveryOrRelay(rec);
    }, this.#connectTimeoutMs);
  }

  #scheduleDirectRecoveryOrRelay(rec: RemotePeerVoiceRecord): void {
    if (
      !this.#connected ||
      this.#destroyed ||
      !rec.voiceJoined ||
      rec.directConnected ||
      rec.inboundRelayConnected ||
      rec.relayPending ||
      rec.retryTimerId !== null
    ) {
      return;
    }

    rec.directAttempts += 1;
    if (rec.directAttempts <= this.#maxDirectRetries) {
      const delayMs = this.#retryBaseDelayMs * rec.directAttempts;
      this.#logger.info('scheduling voice direct retry over PeerMesh', {
        peerId: rec.clientId,
        attempt: rec.directAttempts,
        maxDirectRetries: this.#maxDirectRetries,
        delayMs,
      });
      rec.retryTimerId = this.#config.clock.setTimeout(() => {
        rec.retryTimerId = null;
        if (
          !this.#connected ||
          this.#destroyed ||
          !rec.voiceJoined ||
          rec.directConnected ||
          rec.inboundRelayConnected
        ) {
          return;
        }
        this.#closePeerConnection(rec, false);
        if (this.#config.localClientId < rec.clientId) {
          void this.#initiateVoiceOffer(rec);
        } else {
          rec.connectionState = 'connecting';
          this.#armDirectConnectWatchdog(rec);
          this.#sendVoiceMessage(rec.clientId, { __lobbyVoice: 'retry' });
        }
        this.#emitParticipants();
      }, delayMs);
      return;
    }

    // Direct retries exhausted — attempt P2P audio track relay through a mutually connected peer.
    this.#closePeerConnection(rec, false);
    this.#tryFallbackRelay(rec);
  }

  #getEligibleRelayPeerIds(originClientId: string): string[] {
    const eligible: string[] = [];
    for (const peer of this.#peers.values()) {
      if (
        peer.clientId !== originClientId &&
        peer.voiceJoined &&
        peer.directConnected
      ) {
        eligible.push(peer.clientId);
      }
    }
    return eligible;
  }

  #tryFallbackRelay(rec: RemotePeerVoiceRecord): void {
    if (
      !this.#connected ||
      this.#destroyed ||
      !rec.voiceJoined ||
      rec.directConnected ||
      rec.inboundRelayConnected
    ) {
      return;
    }

    const eligible = this.#getEligibleRelayPeerIds(rec.clientId);
    let relayId: string | null = null;
    if (this.#config.selectRelayPeer) {
      relayId = this.#config.selectRelayPeer(
        rec.clientId,
        this.#config.localClientId,
        eligible,
        rec.failedRelays
      );
    } else {
      relayId = eligible.find((id) => !rec.failedRelays.has(id)) ?? null;
    }

    if (!relayId) {
      this.#logger.warn('no eligible P2P voice relay peer available', {
        peerId: rec.clientId,
        eligibleCount: eligible.length,
        failedRelays: Array.from(rec.failedRelays),
      });
      rec.relayedBy = null;
      rec.relayPending = false;
      rec.connectionState = 'failed';
      this.#emitParticipants();
      return;
    }

    this.#closeInboundRelay(rec, false);
    rec.relayedBy = relayId;
    rec.relayPending = true;
    rec.connectionState = 'connecting';
    this.#logger.info('requesting P2P voice track relay', {
      originClientId: rec.clientId,
      relayClientId: relayId,
    });
    if (this.#connectTimeoutMs > 0) {
      rec.relayTimerId = this.#config.clock.setTimeout(() => {
        rec.relayTimerId = null;
        if (
          !this.#connected ||
          this.#destroyed ||
          rec.inboundRelayConnected ||
          rec.relayedBy !== relayId
        ) {
          return;
        }
        this.#logger.warn('P2P voice relay timed out; trying alternate relay', {
          originClientId: rec.clientId,
          relayClientId: relayId,
        });
        rec.failedRelays.add(relayId);
        this.#closeInboundRelay(rec, true);
        this.#tryFallbackRelay(rec);
      }, this.#connectTimeoutMs);
    }
    this.#sendVoiceMessage(relayId, {
      __lobbyVoice: 'relay-request',
      originClientId: rec.clientId,
    });
    this.#emitParticipants();
  }

  #maybeRetryUnconnectedWithNewRelay(): void {
    if (!this.#connected || this.#destroyed) return;
    for (const rec of this.#peers.values()) {
      if (
        rec.voiceJoined &&
        !rec.directConnected &&
        !rec.inboundRelayConnected &&
        !rec.relayPending &&
        rec.retryTimerId === null &&
        rec.connectTimerId === null &&
        rec.directAttempts > this.#maxDirectRetries
      ) {
        this.#tryFallbackRelay(rec);
      }
    }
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
          if (!rec.pc && !rec.directConnected && !rec.inboundRelayConnected) {
            rec.directAttempts = 0;
            rec.failedRelays.clear();
            this.#maybeStartPeerConnection(rec);
          } else if (
            rec.pc &&
            !rec.directConnected &&
            this.#config.localClientId < fromClientId
          ) {
            // Remote peer just finished connect() — re-send a fresh direct offer
            // in case an earlier offer was dropped while its getUserMedia() was pending.
            void this.#initiateVoiceOffer(rec);
          }
        }
        this.#emitParticipants();
        return;
      }
      case 'leave': {
        rec.voiceJoined = false;
        rec.sending = false;
        rec.speaking = false;
        this.#earlyOffers.delete(fromClientId);
        this.#handlePeerDeparted(fromClientId, false);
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
        rec.voiceJoined = true;
        if (!this.#connected) {
          if (this.#connecting) {
            this.#earlyOffers.set(fromClientId, { sdp: msg.sdp, ice: [] });
          }
          return;
        }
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
        try {
          await rec.pc.setRemoteDescription(msg.sdp);
          await this.#flushPendingIce(rec);
        } catch {
          // Ignore stale answer from superseded attempt.
        }
        return;
      }
      case 'ice': {
        if (!this.#connected) {
          if (this.#connecting) {
            const early = this.#earlyOffers.get(fromClientId);
            if (early) {
              early.ice.push(msg.candidate);
            }
          }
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
      case 'retry': {
        if (!this.#connected || !rec.voiceJoined) {
          return;
        }
        if (!rec.directConnected) {
          this.#logger.info('received voice retry request; sending fresh offer', {
            peerId: fromClientId,
          });
          this.#clearDirectTimers(rec);
          rec.directAttempts = 0;
          rec.failedRelays.clear();
          void this.#initiateVoiceOffer(rec);
        }
        return;
      }
      case 'relay-request': {
        await this.#handleRelayRequest(fromClientId, msg.originClientId);
        return;
      }
      case 'relay-reject': {
        const originRec = this.#peers.get(msg.originClientId);
        if (!originRec || originRec.relayedBy !== fromClientId) {
          return;
        }
        this.#logger.warn('P2P voice relay rejected request', {
          originClientId: msg.originClientId,
          relayClientId: fromClientId,
          reason: msg.reason,
        });
        originRec.failedRelays.add(fromClientId);
        this.#closeInboundRelay(originRec, false);
        this.#tryFallbackRelay(originRec);
        return;
      }
      case 'relay-offer': {
        await this.#handleRelayOffer(fromClientId, msg.originClientId, msg.sdp);
        return;
      }
      case 'relay-answer': {
        const key = `${msg.originClientId}->${fromClientId}`;
        const relay = this.#relayOutbound.get(key);
        if (!relay) return;
        try {
          await relay.pc.setRemoteDescription(msg.sdp);
          await this.#flushIceList(relay.pc, relay.pendingIce);
        } catch {
          // Ignore stale relay answer.
        }
        return;
      }
      case 'relay-ice': {
        if (msg.direction === 'to-relay') {
          const key = `${msg.originClientId}->${fromClientId}`;
          const relay = this.#relayOutbound.get(key);
          if (!relay) return;
          if (relay.pc.remoteDescription) {
            try {
              await relay.pc.addIceCandidate(msg.candidate);
            } catch {
              // Ignore stale ICE.
            }
          } else {
            relay.pendingIce.push(msg.candidate);
          }
        } else {
          const originRec = this.#peers.get(msg.originClientId);
          if (
            !originRec ||
            originRec.relayedBy !== fromClientId ||
            !originRec.inboundRelayPc
          ) {
            return;
          }
          if (originRec.inboundRelayPc.remoteDescription) {
            try {
              await originRec.inboundRelayPc.addIceCandidate(msg.candidate);
            } catch {
              // Ignore stale ICE.
            }
          } else {
            originRec.inboundRelayPendingIce.push(msg.candidate);
          }
        }
        return;
      }
      case 'relay-stop': {
        // Sent either by target to relay, or by relay to target.
        const outKey = `${msg.originClientId}->${fromClientId}`;
        if (this.#relayOutbound.has(outKey)) {
          this.#closeOutboundRelay(outKey, false);
          return;
        }
        const originRec = this.#peers.get(msg.originClientId);
        if (originRec && originRec.relayedBy === fromClientId) {
          originRec.failedRelays.add(fromClientId);
          this.#closeInboundRelay(originRec, false);
          if (
            this.#connected &&
            originRec.voiceJoined &&
            !originRec.directConnected
          ) {
            this.#tryFallbackRelay(originRec);
          } else {
            this.#emitParticipants();
          }
        }
        return;
      }
    }
  }

  async #handleRelayRequest(
    targetClientId: string,
    originClientId: string
  ): Promise<void> {
    if (
      !this.#connected ||
      this.#destroyed ||
      originClientId === this.#config.localClientId ||
      originClientId === targetClientId
    ) {
      this.#sendVoiceMessage(targetClientId, {
        __lobbyVoice: 'relay-reject',
        originClientId,
        reason: 'invalid-relay-request',
      });
      return;
    }

    const originRec = this.#peers.get(originClientId);
    if (!originRec || !originRec.voiceJoined || !originRec.directConnected) {
      this.#sendVoiceMessage(targetClientId, {
        __lobbyVoice: 'relay-reject',
        originClientId,
        reason: 'no-direct-link',
      });
      return;
    }

    await this.#startOutboundRelay(originRec, targetClientId);
  }

  async #startOutboundRelay(
    originRec: RemotePeerVoiceRecord,
    targetClientId: string
  ): Promise<void> {
    const originClientId = originRec.clientId;
    const key = `${originClientId}->${targetClientId}`;
    this.#closeOutboundRelay(key, false);

    const pc = new this.#config.RTCPeerConnection(
      this.#config.rtcConfiguration
    );
    let forwardedTrackId: string | null = null;
    if (originRec.inboundStream && pc.addTrack) {
      const tracks = originRec.inboundStream.getAudioTracks();
      for (const track of tracks) {
        pc.addTrack(track, originRec.inboundStream);
        forwardedTrackId = track.id;
      }
    }

    const relay: RelayOutboundRecord = {
      key,
      originClientId,
      targetClientId,
      pc,
      pendingIce: [],
      lastMediaBytesSent: 0,
      forwardedTrackId,
    };
    this.#relayOutbound.set(key, relay);

    pc.addEventListener('icecandidate', (event) => {
      if (
        event.candidate &&
        this.#connected &&
        this.#relayOutbound.get(key) === relay
      ) {
        this.#sendVoiceMessage(targetClientId, {
          __lobbyVoice: 'relay-ice',
          originClientId,
          direction: 'to-target',
          candidate: event.candidate.toJSON(),
        });
      }
    });

    const onState = () => {
      if (this.#relayOutbound.get(key) !== relay) return;
      const st = pc.connectionState;
      const iceSt = pc.iceConnectionState;
      if (st === 'failed' || st === 'closed' || iceSt === 'failed') {
        this.#closeOutboundRelay(key, true);
      }
    };
    pc.addEventListener('connectionstatechange', onState);
    pc.addEventListener('iceconnectionstatechange', onState);

    try {
      const rawOffer = await pc.createOffer();
      if (this.#relayOutbound.get(key) !== relay || !this.#connected) return;
      const offer: RTCSessionDescriptionInit = rawOffer.sdp
        ? { ...rawOffer, sdp: enableOpusDtx(rawOffer.sdp) }
        : rawOffer;
      await pc.setLocalDescription(offer);
      if (this.#relayOutbound.get(key) !== relay || !this.#connected) return;
      this.#logger.info('forwarding audio track over P2P voice relay', {
        originClientId,
        targetClientId,
        trackId: forwardedTrackId,
      });
      this.#sendVoiceMessage(targetClientId, {
        __lobbyVoice: 'relay-offer',
        originClientId,
        sdp: offer,
      });
    } catch {
      if (this.#relayOutbound.get(key) === relay) {
        this.#closeOutboundRelay(key, true);
      }
    }
  }

  async #handleRelayOffer(
    relayClientId: string,
    originClientId: string,
    offer: RTCSessionDescriptionInit
  ): Promise<void> {
    if (
      !this.#connected ||
      this.#destroyed ||
      originClientId === this.#config.localClientId
    ) {
      return;
    }
    const rec = this.#ensurePeerRecord(originClientId);
    if (rec.directConnected) {
      this.#sendVoiceMessage(relayClientId, {
        __lobbyVoice: 'relay-stop',
        originClientId,
      });
      return;
    }

    this.#closeInboundRelay(rec, false);
    rec.voiceJoined = true;
    rec.relayedBy = relayClientId;
    rec.relayPending = true;
    rec.connectionState = 'connecting';

    const pc = new this.#config.RTCPeerConnection(
      this.#config.rtcConfiguration
    );
    rec.inboundRelayPc = pc;
    rec.inboundRelayPendingIce = [];
    rec.inboundRelayConnected = false;

    pc.addEventListener('icecandidate', (event) => {
      if (
        event.candidate &&
        this.#connected &&
        rec.inboundRelayPc === pc &&
        rec.relayedBy === relayClientId
      ) {
        this.#sendVoiceMessage(relayClientId, {
          __lobbyVoice: 'relay-ice',
          originClientId,
          direction: 'to-relay',
          candidate: event.candidate.toJSON(),
        });
      }
    });

    const syncRelayState = () => {
      if (rec.inboundRelayPc !== pc) return;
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
      if (nextState === 'connected') {
        this.#clearRelayTimer(rec);
        rec.relayPending = false;
        rec.inboundRelayConnected = true;
        rec.connected = true;
        rec.connectionState = 'connected';
        this.#emitParticipants();
      } else if (
        nextState === 'failed' ||
        nextState === 'disconnected' ||
        nextState === 'closed'
      ) {
        rec.failedRelays.add(relayClientId);
        this.#closeInboundRelay(rec, false);
        if (this.#connected && rec.voiceJoined && !rec.directConnected) {
          this.#tryFallbackRelay(rec);
        } else {
          this.#emitParticipants();
        }
      }
    };
    pc.addEventListener('connectionstatechange', syncRelayState);
    pc.addEventListener('iceconnectionstatechange', syncRelayState);

    pc.addEventListener('track', (event) => {
      if (rec.inboundRelayPc !== pc || !this.#connected || rec.directConnected) {
        return;
      }
      const stream: MediaStreamLike =
        event.streams && event.streams.length > 0
          ? event.streams[0]
          : typeof MediaStream !== 'undefined' &&
              typeof MediaStreamTrack !== 'undefined' &&
              event.track instanceof MediaStreamTrack
            ? (new MediaStream([event.track]) as unknown as MediaStreamLike)
            : {
                id: `relayed-audio-${rec.clientId}`,
                getTracks: () => [event.track],
                getAudioTracks: () =>
                  event.track.kind === 'audio' ? [event.track] : [],
              };
      this.#logger.info('relayed remote voice track received', {
        originClientId,
        relayClientId,
        trackId: event.track.id,
        streamId: stream.id,
      });
      this.#attachRemoteAudioStream(rec, stream);
      for (const listener of this.#listeners.peertrack) {
        listener(rec.clientId, stream);
      }
      this.#emitParticipants();
    });

    try {
      await pc.setRemoteDescription(offer);
      if (rec.inboundRelayPc !== pc || !this.#connected) return;
      await this.#flushIceList(pc, rec.inboundRelayPendingIce);
      const rawAnswer = await pc.createAnswer();
      if (rec.inboundRelayPc !== pc || !this.#connected) return;
      const answer: RTCSessionDescriptionInit = rawAnswer.sdp
        ? { ...rawAnswer, sdp: enableOpusDtx(rawAnswer.sdp) }
        : rawAnswer;
      await pc.setLocalDescription(answer);
      this.#sendVoiceMessage(relayClientId, {
        __lobbyVoice: 'relay-answer',
        originClientId,
        sdp: answer,
      });
    } catch {
      if (rec.inboundRelayPc === pc) {
        rec.failedRelays.add(relayClientId);
        this.#closeInboundRelay(rec, true);
        if (this.#connected && rec.voiceJoined && !rec.directConnected) {
          this.#tryFallbackRelay(rec);
        }
      }
    }
  }

  #closeInboundRelay(rec: RemotePeerVoiceRecord, notifyRelay: boolean): void {
    this.#clearRelayTimer(rec);
    const prevRelay = rec.relayedBy;
    const wasRelayed = rec.inboundRelayConnected || rec.inboundRelayPc !== null;
    rec.relayedBy = null;
    rec.relayPending = false;
    rec.inboundRelayConnected = false;
    rec.inboundRelayPendingIce = [];
    if (rec.inboundRelayPc) {
      const pc = rec.inboundRelayPc;
      rec.inboundRelayPc = null;
      pc.close();
    }
    if (wasRelayed && !rec.directConnected) {
      this.#teardownRemotePipeline(rec);
      rec.connected = false;
      if (!rec.pc) {
        rec.connectionState = 'idle';
      }
    }
    if (notifyRelay && prevRelay && !this.#destroyed) {
      this.#sendVoiceMessage(prevRelay, {
        __lobbyVoice: 'relay-stop',
        originClientId: rec.clientId,
      });
    }
  }

  #closeOutboundRelay(key: string, notifyTarget: boolean): void {
    const relay = this.#relayOutbound.get(key);
    if (!relay) return;
    this.#relayOutbound.delete(key);
    try {
      relay.pc.close();
    } catch {
      // Ignore close errors.
    }
    if (notifyTarget && !this.#destroyed) {
      this.#sendVoiceMessage(relay.targetClientId, {
        __lobbyVoice: 'relay-stop',
        originClientId: relay.originClientId,
      });
    }
  }

  #closeOutboundRelaysForOrigin(
    originClientId: string,
    notifyTargets: boolean
  ): void {
    for (const [key, relay] of Array.from(this.#relayOutbound.entries())) {
      if (relay.originClientId === originClientId) {
        this.#closeOutboundRelay(key, notifyTargets);
      }
    }
  }

  #closeOutboundRelaysForTarget(targetClientId: string): void {
    for (const [key, relay] of Array.from(this.#relayOutbound.entries())) {
      if (relay.targetClientId === targetClientId) {
        this.#closeOutboundRelay(key, false);
      }
    }
  }

  #closeAllOutboundRelays(notifyTargets: boolean): void {
    for (const key of Array.from(this.#relayOutbound.keys())) {
      this.#closeOutboundRelay(key, notifyTargets);
    }
  }

  #handlePeerDeparted(clientId: string, deleteRecord: boolean): void {
    this.#earlyOffers.delete(clientId);
    this.#closeOutboundRelaysForOrigin(clientId, true);
    this.#closeOutboundRelaysForTarget(clientId);

    // If any peer was receiving relayed audio through the departed peer, fail over.
    for (const other of this.#peers.values()) {
      other.failedRelays.delete(clientId);
      if (other.relayedBy === clientId) {
        this.#closeInboundRelay(other, false);
        if (
          this.#connected &&
          other.voiceJoined &&
          !other.directConnected &&
          other.clientId !== clientId
        ) {
          this.#tryFallbackRelay(other);
        }
      }
    }

    this.#teardownPeer(clientId, deleteRecord);
  }

  #maybeStartPeerConnection(rec: RemotePeerVoiceRecord): void {
    if (
      !this.#connected ||
      !rec.voiceJoined ||
      rec.pc ||
      rec.directConnected ||
      rec.inboundRelayConnected
    ) {
      return;
    }
    const isOfferer = this.#config.localClientId < rec.clientId;
    if (isOfferer) {
      void this.#initiateVoiceOffer(rec);
    } else {
      // Non-offerer: arm watchdog so if the offerer's offer was dropped or raced
      // during startup, we automatically solicit a fresh offer over PeerMesh.
      rec.connectionState = 'connecting';
      this.#armDirectConnectWatchdog(rec);
    }
  }

  #createVoicePeerConnection(
    rec: RemotePeerVoiceRecord
  ): RTCPeerConnectionInterface {
    if (rec.pc) {
      this.#closePeerConnection(rec, false);
    }
    const pc = new this.#config.RTCPeerConnection(
      this.#config.rtcConfiguration
    );
    rec.pc = pc;
    rec.directConnected = false;
    rec.connected = rec.inboundRelayConnected;
    if (!rec.inboundRelayConnected) {
      rec.connectionState = 'connecting';
    }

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
      const nextDirectConnected = nextState === 'connected';
      const prevState = rec.connectionState;
      const prevConnected = rec.connected;

      if (nextDirectConnected) {
        this.#clearDirectTimers(rec);
        rec.directAttempts = 0;
        rec.failedRelays.clear();
        rec.directConnected = true;
        if (rec.relayedBy) {
          this.#closeInboundRelay(rec, true);
        }
        rec.connected = true;
        rec.connectionState = 'connected';
        if (prevState !== 'connected' || !prevConnected) {
          this.#logger.debug('voice pc state change', {
            peerId: rec.clientId,
            connectionState: state,
            iceConnectionState: iceState,
            effectiveState: nextState,
          });
          this.#emitParticipants();
        }
        // Now that this peer is directly connected, check if any unconnected peer
        // can use it as a P2P media relay.
        this.#maybeRetryUnconnectedWithNewRelay();
        return;
      }

      rec.directConnected = false;
      const nextConnected = rec.inboundRelayConnected;
      const effectiveState: VoiceConnectionState = rec.inboundRelayConnected
        ? 'connected'
        : nextState;

      if (prevState !== effectiveState || prevConnected !== nextConnected) {
        this.#logger.debug('voice pc state change', {
          peerId: rec.clientId,
          connectionState: state,
          iceConnectionState: iceState,
          effectiveState,
        });
        rec.connectionState = effectiveState;
        rec.connected = nextConnected;
        this.#emitParticipants();
        if (
          this.#connected &&
          rec.voiceJoined &&
          !rec.inboundRelayConnected &&
          (nextState === 'failed' ||
            nextState === 'disconnected' ||
            nextState === 'closed')
        ) {
          this.#clearDirectTimers(rec);
          this.#closeOutboundRelaysForOrigin(rec.clientId, true);
          this.#logger.warn('voice peer connection lost', {
            peerId: rec.clientId,
            state: nextState,
          });
          for (const listener of this.#listeners.peerconnectionlost) {
            listener(rec.clientId, nextState);
          }
          if (
            this.#connected &&
            rec.voiceJoined &&
            rec.pc === pc &&
            (nextState === 'failed' || nextState === 'disconnected')
          ) {
            this.#scheduleDirectRecoveryOrRelay(rec);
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
      rec.inboundStream = stream;
      this.#logger.info('remote voice track received', {
        peerId: rec.clientId,
        trackId: event.track.id,
        streamId: stream.id,
      });
      this.#attachRemoteAudioStream(rec, stream);
      for (const listener of this.#listeners.peertrack) {
        listener(rec.clientId, stream);
      }
      // If we are actively relaying this peer's audio to others and didn't have a
      // track yet (or track changed), refresh those outbound relay PCs.
      for (const relay of Array.from(this.#relayOutbound.values())) {
        if (
          relay.originClientId === rec.clientId &&
          relay.forwardedTrackId !== event.track.id
        ) {
          void this.#startOutboundRelay(rec, relay.targetClientId);
        }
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
    this.#armDirectConnectWatchdog(rec);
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
    this.#armDirectConnectWatchdog(rec);
  }

  async #flushIceList(
    pc: RTCPeerConnectionInterface,
    queue: RTCIceCandidateInit[]
  ): Promise<void> {
    const queued = queue.splice(0);
    for (const candidate of queued) {
      try {
        await pc.addIceCandidate(candidate);
      } catch {
        // Ignore stale or unsupported ICE candidates so remaining ones are still added.
      }
    }
  }

  async #flushPendingIce(rec: RemotePeerVoiceRecord): Promise<void> {
    if (!rec.pc) return;
    await this.#flushIceList(rec.pc, rec.pendingIce);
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

  #closePeerConnection(
    rec: RemotePeerVoiceRecord,
    clearTimers: boolean = true
  ): void {
    if (clearTimers) {
      this.#clearDirectTimers(rec);
    }
    rec.pendingIce = [];
    rec.directConnected = false;
    rec.offerPending = false;
    rec.lastMediaBytesSent = 0;
    rec.inboundStream = null;
    if (!rec.inboundRelayConnected) {
      this.#teardownRemotePipeline(rec);
      rec.connected = false;
      if (!rec.relayPending) {
        rec.connectionState = 'idle';
      }
    }
    if (rec.pc) {
      const pc = rec.pc;
      rec.pc = null;
      pc.close();
    }
  }

  #teardownPeer(clientId: string, deleteRecord: boolean): void {
    const rec = this.#peers.get(clientId);
    if (!rec) return;
    this.#closeInboundRelay(rec, true);
    this.#closePeerConnection(rec, true);
    rec.directAttempts = 0;
    rec.failedRelays.clear();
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
    const ctx = this.#audioContext as
      | (AudioContextLike & { currentTime?: number })
      | null;
    const now =
      ctx && typeof ctx.currentTime === 'number' && Number.isFinite(ctx.currentTime)
        ? ctx.currentTime
        : null;
    if (rec.pipeline.gainNode) {
      const gainParam = rec.pipeline.gainNode.gain as {
        value: number;
        setTargetAtTime?: (target: number, startTime: number, timeConstant: number) => void;
      };
      if (now !== null && typeof gainParam.setTargetAtTime === 'function') {
        gainParam.setTargetAtTime(effectiveGain, now, 0.015);
      } else {
        gainParam.value = effectiveGain;
      }
    }
    if (rec.pipeline.pannerNode) {
      const panParam = rec.pipeline.pannerNode.pan as {
        value: number;
        setTargetAtTime?: (target: number, startTime: number, timeConstant: number) => void;
      };
      if (now !== null && typeof panParam.setTargetAtTime === 'function') {
        panParam.setTargetAtTime(effectivePan, now, 0.015);
      } else {
        panParam.value = effectivePan;
      }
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
      relayed: rec.inboundRelayConnected && rec.relayedBy !== null,
      relayedBy: rec.inboundRelayConnected ? rec.relayedBy : null,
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
