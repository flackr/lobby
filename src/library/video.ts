import {
  defaultClockAPI,
  type ClockAPI,
  type MediaStreamLike,
  type MediaStreamTrackLike,
  type RTCPeerConnectionConstructor,
  type RTCPeerConnectionInterface,
} from '../common/interfaces.ts';
import { NOOP_LOGGER, type LoggerInterface } from '../common/logger.ts';
import type { PeerMesh } from './mesh.ts';
import { isReportServerTurnRelayed } from './rtc_stats.ts';

export type VideoSourceKind = 'camera' | 'screen';
export type CameraFacingMode = 'user' | 'environment';

export interface VideoCameraOptions {
  facingMode?: CameraFacingMode;
  stream?: MediaStreamLike;
  videoConstraints?: boolean | MediaTrackConstraints;
}

export interface VideoScreenOptions {
  audio?: boolean | MediaTrackConstraints;
  videoConstraints?: boolean | MediaTrackConstraints;
  stream?: MediaStreamLike;
}

export interface ActiveVideoStream {
  key: string;
  ownerClientId: string;
  userId?: number;
  username?: string;
  alias?: string;
  isLocal: boolean;
  kind: VideoSourceKind;
  streamId: string;
  stream: MediaStreamLike;
  hasAudio: boolean;
  relayedBy?: string | null;
}

export interface VideoChatConfig {
  localClientId: string;
  mesh: PeerMesh;
  clock?: ClockAPI;
  RTCPeerConnection: RTCPeerConnectionConstructor;
  rtcConfiguration?: RTCConfiguration;
  /** Server-issued TURN URLs active for video (used to classify TURN relay stats). */
  serverTurnUrls?: string[];
  logger?: LoggerInterface;
  getUserMedia?: (constraints: {
    audio?: boolean | MediaTrackConstraints;
    video?: boolean | MediaTrackConstraints;
  }) => Promise<MediaStreamLike>;
  getDisplayMedia?: (constraints: {
    audio?: boolean | MediaTrackConstraints;
    video?: boolean | MediaTrackConstraints;
  }) => Promise<MediaStreamLike>;
  createMediaStream?: (tracks: MediaStreamTrackLike[]) => MediaStreamLike;
  /** Watchdog timeout (ms) before retrying a stalled outbound video PC (default 6000 in browsers, 0 in Node). */
  connectTimeoutMs?: number;
  /** Base backoff delay (ms) between direct video retry attempts (default 1000). */
  retryBaseDelayMs?: number;
  /** Maximum direct retry attempts before falling back to P2P video track relay (default 2). */
  maxDirectRetries?: number;
  /** Optional connectivity-aware relay peer selector shared with LobbyRoom. */
  selectRelayPeer?: (
    originClientId: string,
    targetClientId: string,
    eligibleRelayIds: readonly string[],
    excludeIds: ReadonlySet<string>
  ) => string | null;
}

export interface VideoEventMap {
  streams: (streams: ActiveVideoStream[]) => void;
  statechange: () => void;
}

type VideoWireMessage =
  | {
      __lobbyVideo: 'offer';
      kind: VideoSourceKind;
      streamId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      __lobbyVideo: 'answer';
      kind: VideoSourceKind;
      streamId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      __lobbyVideo: 'ice';
      kind: VideoSourceKind;
      streamId: string;
      direction: 'to-viewer' | 'to-sender';
      candidate: RTCIceCandidateInit;
    }
  | {
      __lobbyVideo: 'stop';
      kind: VideoSourceKind;
      streamId: string;
    }
  | {
      __lobbyVideo: 'retry-request';
      kind: VideoSourceKind;
      streamId: string;
    }
  | {
      __lobbyVideo: 'sync-request';
    }
  | {
      __lobbyVideo: 'relay-request';
      originClientId: string;
      targetClientId: string;
      kind: VideoSourceKind;
      streamId: string;
    }
  | {
      __lobbyVideo: 'relay-reject';
      originClientId: string;
      targetClientId: string;
      kind: VideoSourceKind;
      streamId: string;
      reason: string;
    }
  | {
      __lobbyVideo: 'relay-offer';
      originClientId: string;
      kind: VideoSourceKind;
      streamId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      __lobbyVideo: 'relay-answer';
      originClientId: string;
      kind: VideoSourceKind;
      streamId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      __lobbyVideo: 'relay-ice';
      originClientId: string;
      kind: VideoSourceKind;
      streamId: string;
      direction: 'to-viewer' | 'to-relay';
      candidate: RTCIceCandidateInit;
    }
  | {
      __lobbyVideo: 'relay-stop';
      originClientId: string;
      targetClientId?: string;
      kind: VideoSourceKind;
      streamId: string;
    };

interface OutboundPeerRecord {
  pc: RTCPeerConnectionInterface | null;
  pendingIce: RTCIceCandidateInit[];
  lastMediaBytesSent: number;
  connected: boolean;
  directAttempts: number;
  connectTimerId: number | null;
  retryTimerId: number | null;
  relayedBy: string | null;
  failedRelays: Set<string>;
}

interface OutboundShare {
  kind: VideoSourceKind;
  streamId: string;
  stream: MediaStreamLike;
  ownsStream: boolean;
  pcs: Map<string, OutboundPeerRecord>;
  endedCleanup: Array<() => void>;
}

interface InboundShare {
  ownerClientId: string;
  fromClientId: string;
  relayedBy: string | null;
  kind: VideoSourceKind;
  streamId: string;
  pc: RTCPeerConnectionInterface;
  pendingIce: RTCIceCandidateInit[];
  stream: MediaStreamLike | null;
}

interface VideoRelayOutboundRecord {
  key: string;
  originClientId: string;
  targetClientId: string;
  kind: VideoSourceKind;
  streamId: string;
  pc: RTCPeerConnectionInterface;
  pendingIce: RTCIceCandidateInit[];
  lastMediaBytesSent: number;
}

export function supportsCamera(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices) &&
    typeof navigator.mediaDevices.getUserMedia === 'function'
  );
}

export function supportsScreenShare(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices) &&
    typeof navigator.mediaDevices.getDisplayMedia === 'function'
  );
}

function getStreamVideoTracks(stream: MediaStreamLike): MediaStreamTrackLike[] {
  if (typeof stream.getVideoTracks === 'function') {
    return stream.getVideoTracks();
  }
  return stream.getTracks().filter((t) => t.kind === 'video');
}

function getStreamAudioTracks(stream: MediaStreamLike): MediaStreamTrackLike[] {
  if (typeof stream.getAudioTracks === 'function') {
    return stream.getAudioTracks();
  }
  return stream.getTracks().filter((t) => t.kind === 'audio');
}

function isVideoWireMessage(data: unknown): data is VideoWireMessage {
  return (
    Boolean(data) &&
    typeof data === 'object' &&
    '__lobbyVideo' in (data as Record<string, unknown>) &&
    typeof (data as VideoWireMessage).__lobbyVideo === 'string'
  );
}

/**
 * Opt-in peer-to-peer camera video and screen sharing for a `LobbyRoom`.
 *
 * Uses sender-initiated unidirectional `RTCPeerConnection`s per active
 * `(owner, 'camera' | 'screen')` stream signaled over `PeerMesh`'s ordered
 * channel so:
 * - Starting/stopping video or screen share never interrupts `VoiceChat` audio.
 * - There is zero offer glare (the sharer always offers, viewers always answer).
 * - Multiple peers can simultaneously share camera and/or screen (with optional audio).
 * - Late-joining peers automatically receive offers for active shares on `onPeerReady`.
 * - Failed or stalled direct video PCs automatically retry over `PeerMesh` and fall back
 *   to forwarding tracks through a mutually connected peer when direct media is blocked.
 * - Outbound (and relayed) video/screen bytes are reported to Lobby's P2P media bandwidth telemetry.
 */
export class VideoChat {
  #config: VideoChatConfig;
  #clock: ClockAPI;
  #logger: LoggerInterface;
  #connectTimeoutMs: number;
  #retryBaseDelayMs: number;
  #maxDirectRetries: number;
  #outbound: Map<VideoSourceKind, OutboundShare> = new Map();
  #inbound: Map<string, InboundShare> = new Map(); // key: `${ownerClientId}:${kind}`
  #relayOutbound: Map<string, VideoRelayOutboundRecord> = new Map(); // key: `${origin}:${kind}->${target}`
  #serverTurnUrls: string[] = [];
  #facingMode: CameraFacingMode = 'user';
  #streamCounter: number = 0;
  #destroyed: boolean = false;
  #unsubMesh: Array<() => void> = [];
  #listeners: { [K in keyof VideoEventMap]: Set<VideoEventMap[K]> } = {
    streams: new Set(),
    statechange: new Set(),
  };

  constructor(config: VideoChatConfig) {
    this.#config = config;
    this.#clock = config.clock ?? defaultClockAPI;
    this.#logger = config.logger ?? NOOP_LOGGER;
    this.#serverTurnUrls = config.serverTurnUrls
      ? [...config.serverTurnUrls]
      : [];
    this.#connectTimeoutMs =
      config.connectTimeoutMs ?? (typeof window !== 'undefined' ? 6_000 : 0);
    this.#retryBaseDelayMs = config.retryBaseDelayMs ?? 1_000;
    this.#maxDirectRetries = config.maxDirectRetries ?? 2;

    this.#unsubMesh = [
      config.mesh.onMessage((fromClientId, channel, data) => {
        if (this.#destroyed || channel !== 'ordered') return;
        if (isVideoWireMessage(data)) {
          void this.#handleMessage(fromClientId, data);
        }
      }),
      config.mesh.onPeerReady((entry) => {
        if (this.#destroyed || entry.clientId === this.#config.localClientId) {
          return;
        }
        for (const share of this.#outbound.values()) {
          void this.#offerShareToPeer(share, entry.clientId, true);
        }
      }),
      config.mesh.onPeerUpgraded((entry) => {
        if (this.#destroyed || entry.clientId === this.#config.localClientId) {
          return;
        }
        this.retryFailedPeers(entry.clientId);
      }),
      config.mesh.onPeerLeft((clientId) => {
        if (this.#destroyed) return;
        this.#handlePeerLeft(clientId);
      }),
    ];
  }

  /**
   * Re-offers any active outbound camera/screen shares to peers whose direct
   * video connection failed or stalled, and requests remote sharers to re-sync
   * any active shares that dropped while connectivity was disrupted.
   */
  retryFailedPeers(
    targetClientId?: string,
    requestRemoteSync: boolean = true
  ): number {
    if (this.#destroyed) return 0;
    const targets = targetClientId
      ? [targetClientId]
      : this.#config.mesh.getReadyPeerIds();
    let initiated = 0;

    for (const share of this.#outbound.values()) {
      for (const peerId of targets) {
        if (
          peerId === this.#config.localClientId ||
          !this.#config.mesh.isPeerReady(peerId)
        ) {
          continue;
        }
        const rec = share.pcs.get(peerId);
        if (
          !rec ||
          (!rec.connected &&
            rec.relayedBy === null &&
            rec.retryTimerId === null)
        ) {
          if (rec) {
            rec.directAttempts = 0;
            rec.failedRelays.clear();
          }
          void this.#offerShareToPeer(share, peerId, true);
          initiated += 1;
        }
      }
    }

    if (requestRemoteSync) {
      for (const peerId of targets) {
        if (
          peerId === this.#config.localClientId ||
          !this.#config.mesh.isPeerReady(peerId)
        ) {
          continue;
        }
        this.#config.mesh.sendTo(peerId, 'ordered', {
          __lobbyVideo: 'sync-request',
        } satisfies VideoWireMessage);
      }
    }

    return initiated;
  }

  get facingMode(): CameraFacingMode {
    return this.#facingMode;
  }

  get hasActiveOutbound(): boolean {
    return this.#outbound.size > 0 || this.#relayOutbound.size > 0;
  }

  isSharing(kind: VideoSourceKind): boolean {
    return this.#outbound.has(kind);
  }

  on<K extends keyof VideoEventMap>(
    event: K,
    listener: VideoEventMap[K]
  ): () => void {
    this.#listeners[event].add(listener);
    return () => {
      this.#listeners[event].delete(listener);
    };
  }

  getStreams(): ActiveVideoStream[] {
    const result: ActiveVideoStream[] = [];
    for (const share of this.#outbound.values()) {
      result.push({
        key: `local:${share.kind}`,
        ownerClientId: this.#config.localClientId,
        isLocal: true,
        kind: share.kind,
        streamId: share.streamId,
        stream: share.stream,
        hasAudio: getStreamAudioTracks(share.stream).length > 0,
        relayedBy: null,
      });
    }
    for (const [key, inbound] of this.#inbound.entries()) {
      if (!inbound.stream) continue;
      const entry = this.#config.mesh.getPeerEntry(inbound.ownerClientId);
      result.push({
        key,
        ownerClientId: inbound.ownerClientId,
        userId: entry?.userId,
        username: entry?.username,
        alias: entry?.alias,
        isLocal: false,
        kind: inbound.kind,
        streamId: inbound.streamId,
        stream: inbound.stream,
        hasAudio: getStreamAudioTracks(inbound.stream).length > 0,
        relayedBy: inbound.relayedBy,
      });
    }
    return result;
  }

  async startCamera(
    options: VideoCameraOptions | CameraFacingMode = {}
  ): Promise<void> {
    if (this.#destroyed) {
      throw new Error('VideoChat has been destroyed');
    }
    const opts: VideoCameraOptions =
      typeof options === 'string' ? { facingMode: options } : options;
    if (opts.facingMode) {
      this.#facingMode = opts.facingMode;
    }

    let stream: MediaStreamLike;
    let ownsStream = false;

    if (opts.stream) {
      stream = opts.stream;
    } else {
      const getUserMedia =
        this.#config.getUserMedia ??
        (typeof navigator !== 'undefined' &&
        navigator.mediaDevices &&
        typeof navigator.mediaDevices.getUserMedia === 'function'
          ? (constraints: {
              audio?: boolean | MediaTrackConstraints;
              video?: boolean | MediaTrackConstraints;
            }) =>
              navigator.mediaDevices.getUserMedia(
                constraints
              ) as unknown as Promise<MediaStreamLike>
          : null);
      if (!getUserMedia) {
        throw new Error('Camera access is unavailable in this browser');
      }
      stream = await getUserMedia({
        audio: false,
        video: opts.videoConstraints ?? {
          facingMode: this.#facingMode,
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 },
        },
      });
      ownsStream = true;
    }

    if (this.#destroyed) {
      if (ownsStream) this.#stopStreamTracks(stream);
      return;
    }

    this.#activateOutboundShare('camera', stream, ownsStream);
  }

  async flipCamera(): Promise<void> {
    if (!this.isSharing('camera') || this.#destroyed) return;
    const nextFacing: CameraFacingMode =
      this.#facingMode === 'user' ? 'environment' : 'user';
    this.stopShare('camera');
    await this.startCamera({ facingMode: nextFacing });
  }

  async startScreenShare(
    options: VideoScreenOptions | boolean = {}
  ): Promise<void> {
    if (this.#destroyed) {
      throw new Error('VideoChat has been destroyed');
    }
    const opts: VideoScreenOptions =
      typeof options === 'boolean' ? { audio: options } : options;

    let stream: MediaStreamLike;
    let ownsStream = false;

    if (opts.stream) {
      stream = opts.stream;
    } else {
      const getDisplayMedia =
        this.#config.getDisplayMedia ??
        (typeof navigator !== 'undefined' &&
        navigator.mediaDevices &&
        typeof navigator.mediaDevices.getDisplayMedia === 'function'
          ? (constraints: {
              audio?: boolean | MediaTrackConstraints;
              video?: boolean | MediaTrackConstraints;
            }) =>
              navigator.mediaDevices.getDisplayMedia(
                constraints
              ) as unknown as Promise<MediaStreamLike>
          : null);
      if (!getDisplayMedia) {
        throw new Error('Screen sharing is not supported in this browser');
      }

      const wantAudio = opts.audio ?? true;
      const videoConstraints = opts.videoConstraints ?? {
        frameRate: { ideal: 30 },
      };

      try {
        stream = await getDisplayMedia({
          video: videoConstraints,
          audio: wantAudio,
        });
      } catch (err) {
        if (
          wantAudio &&
          err instanceof Error &&
          err.name !== 'NotAllowedError' &&
          err.name !== 'AbortError'
        ) {
          stream = await getDisplayMedia({
            video: videoConstraints,
            audio: false,
          });
        } else {
          throw err;
        }
      }
      ownsStream = true;
    }

    if (this.#destroyed) {
      if (ownsStream) this.#stopStreamTracks(stream);
      return;
    }

    this.#activateOutboundShare('screen', stream, ownsStream);
  }

  stopShare(kind: VideoSourceKind): void {
    const share = this.#outbound.get(kind);
    if (!share) return;
    this.#outbound.delete(kind);

    for (const cleanup of share.endedCleanup) {
      cleanup();
    }
    for (const [targetClientId, rec] of share.pcs.entries()) {
      this.#clearOutboundTimers(rec);
      if (rec.relayedBy && !this.#destroyed) {
        this.#config.mesh.sendTo(rec.relayedBy, 'ordered', {
          __lobbyVideo: 'relay-stop',
          originClientId: this.#config.localClientId,
          targetClientId,
          kind,
          streamId: share.streamId,
        } satisfies VideoWireMessage);
      }
      if (rec.pc) {
        try {
          rec.pc.close();
        } catch {
          // Ignore close errors.
        }
      }
    }
    share.pcs.clear();

    if (share.ownsStream) {
      this.#stopStreamTracks(share.stream);
    }

    if (!this.#destroyed) {
      this.#config.mesh.broadcast('ordered', {
        __lobbyVideo: 'stop',
        kind,
        streamId: share.streamId,
      } satisfies VideoWireMessage);
      this.#emit();
    }
  }

  stopAll(): void {
    for (const kind of Array.from(this.#outbound.keys())) {
      this.stopShare(kind);
    }
  }

  async waitForStreams(
    predicate: (streams: ActiveVideoStream[]) => boolean
  ): Promise<ActiveVideoStream[]> {
    const current = this.getStreams();
    if (predicate(current) || this.#destroyed) {
      return current;
    }
    return new Promise<ActiveVideoStream[]>((resolve) => {
      const check = (streams: ActiveVideoStream[]) => {
        if (predicate(streams) || this.#destroyed) {
          unsub();
          resolve(streams);
        }
      };
      const unsub = this.on('streams', check);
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
   * Collects and resets the delta of outbound video/screen media bytes sent
   * (`outbound-rtp` `bytesSent`) across all active outbound and relayed video PCs,
   * split between direct P2P media and server-TURN-relayed media.
   */
  async consumeMediaBytesSentBreakdown(): Promise<{
    directBytes: number;
    turnRelayBytes: number;
  }> {
    if (
      this.#destroyed ||
      (this.#outbound.size === 0 && this.#relayOutbound.size === 0)
    ) {
      return { directBytes: 0, turnRelayBytes: 0 };
    }
    let directBytes = 0;
    let turnRelayBytes = 0;
    const collect = async (
      pc: RTCPeerConnectionInterface,
      isCurrent: () => boolean,
      getLast: () => number,
      setLast: (b: number) => void
    ) => {
      if (typeof pc.getStats !== 'function') {
        return;
      }
      try {
        const report = await pc.getStats();
        if (!isCurrent()) return;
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
        // Ignore getStats() errors on closing connections.
      }
    };

    for (const share of this.#outbound.values()) {
      for (const rec of share.pcs.values()) {
        const pc = rec.pc;
        if (!pc) continue;
        await collect(
          pc,
          () => rec.pc === pc,
          () => rec.lastMediaBytesSent,
          (b) => {
            rec.lastMediaBytesSent = b;
          }
        );
      }
    }

    for (const relay of this.#relayOutbound.values()) {
      const pc = relay.pc;
      await collect(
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
   * Collects and resets the total delta of outbound video/screen media bytes sent
   * (`outbound-rtp` `bytesSent`) across all active outbound and relayed video PCs.
   */
  async consumeMediaBytesSentDelta(): Promise<number> {
    const { directBytes, turnRelayBytes } =
      await this.consumeMediaBytesSentBreakdown();
    return directBytes + turnRelayBytes;
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;

    this.stopAll();
    for (const key of Array.from(this.#relayOutbound.keys())) {
      this.#closeRelayOutbound(key, false);
    }
    for (const inbound of this.#inbound.values()) {
      try {
        inbound.pc.close();
      } catch {
        // Ignore close errors.
      }
    }
    this.#inbound.clear();

    for (const unsub of this.#unsubMesh) {
      unsub();
    }
    this.#unsubMesh = [];
    this.#listeners.streams.clear();
    this.#listeners.statechange.clear();
  }

  // ---------------- Internals ----------------

  #clearOutboundTimers(rec: OutboundPeerRecord): void {
    if (rec.connectTimerId !== null) {
      this.#clock.clearTimeout(rec.connectTimerId);
      rec.connectTimerId = null;
    }
    if (rec.retryTimerId !== null) {
      this.#clock.clearTimeout(rec.retryTimerId);
      rec.retryTimerId = null;
    }
  }

  #activateOutboundShare(
    kind: VideoSourceKind,
    stream: MediaStreamLike,
    ownsStream: boolean
  ): void {
    if (this.#outbound.has(kind)) {
      this.stopShare(kind);
    }

    const streamId = `${this.#config.localClientId}-${kind}-${++this.#streamCounter}`;
    const share: OutboundShare = {
      kind,
      streamId,
      stream,
      ownsStream,
      pcs: new Map(),
      endedCleanup: [],
    };

    for (const track of getStreamVideoTracks(stream)) {
      const onEnded = () => {
        if (this.#outbound.get(kind)?.streamId === streamId) {
          this.stopShare(kind);
        }
      };
      if (typeof track.addEventListener === 'function') {
        track.addEventListener('ended', onEnded);
        share.endedCleanup.push(() => {
          track.removeEventListener?.('ended', onEnded);
        });
      }
    }

    this.#outbound.set(kind, share);
    this.#logger.info('started video share', { kind, streamId });
    this.#emit();

    for (const peerId of this.#config.mesh.getReadyPeerIds()) {
      if (peerId !== this.#config.localClientId) {
        void this.#offerShareToPeer(share, peerId, true);
      }
    }
  }

  async #offerShareToPeer(
    share: OutboundShare,
    targetClientId: string,
    resetRetries: boolean
  ): Promise<void> {
    if (this.#destroyed || this.#outbound.get(share.kind) !== share) return;

    let rec = share.pcs.get(targetClientId);
    if (rec) {
      this.#clearOutboundTimers(rec);
      if (rec.pc) {
        try {
          rec.pc.close();
        } catch {
          // Ignore.
        }
        rec.pc = null;
      }
      rec.pendingIce = [];
      rec.connected = false;
      rec.lastMediaBytesSent = 0;
      if (resetRetries) {
        rec.directAttempts = 0;
        rec.failedRelays.clear();
        if (rec.relayedBy) {
          this.#config.mesh.sendTo(rec.relayedBy, 'ordered', {
            __lobbyVideo: 'relay-stop',
            originClientId: this.#config.localClientId,
            targetClientId,
            kind: share.kind,
            streamId: share.streamId,
          } satisfies VideoWireMessage);
          rec.relayedBy = null;
        }
      }
    } else {
      rec = {
        pc: null,
        pendingIce: [],
        lastMediaBytesSent: 0,
        connected: false,
        directAttempts: 0,
        connectTimerId: null,
        retryTimerId: null,
        relayedBy: null,
        failedRelays: new Set(),
      };
      share.pcs.set(targetClientId, rec);
    }

    const pc = new this.#config.RTCPeerConnection(this.#config.rtcConfiguration);
    rec.pc = pc;

    if (pc.addTrack) {
      for (const track of share.stream.getTracks()) {
        pc.addTrack(track, share.stream);
      }
    }

    pc.addEventListener('icecandidate', (event) => {
      if (
        event.candidate &&
        !this.#destroyed &&
        share.pcs.get(targetClientId)?.pc === pc
      ) {
        this.#config.mesh.sendTo(targetClientId, 'ordered', {
          __lobbyVideo: 'ice',
          kind: share.kind,
          streamId: share.streamId,
          direction: 'to-viewer',
          candidate: event.candidate.toJSON(),
        } satisfies VideoWireMessage);
      }
    });

    const onStateChange = () => {
      if (
        this.#destroyed ||
        this.#outbound.get(share.kind) !== share ||
        share.pcs.get(targetClientId)?.pc !== pc
      ) {
        return;
      }
      const st = pc.connectionState;
      const iceSt = pc.iceConnectionState;
      if (
        st === 'connected' ||
        iceSt === 'connected' ||
        iceSt === 'completed'
      ) {
        this.#clearOutboundTimers(rec!);
        rec!.connected = true;
        rec!.directAttempts = 0;
        rec!.failedRelays.clear();
        if (rec!.relayedBy) {
          this.#config.mesh.sendTo(rec!.relayedBy, 'ordered', {
            __lobbyVideo: 'relay-stop',
            originClientId: this.#config.localClientId,
            targetClientId,
            kind: share.kind,
            streamId: share.streamId,
          } satisfies VideoWireMessage);
          rec!.relayedBy = null;
        }
        // Now that this viewer is directly connected, check if any viewer whose
        // direct attempts failed can be relayed through this peer.
        this.#maybeRetryUnconnectedViewersViaRelay(share);
      } else if (
        st === 'failed' ||
        st === 'disconnected' ||
        iceSt === 'failed' ||
        iceSt === 'disconnected'
      ) {
        rec!.connected = false;
        this.#clearOutboundTimers(rec!);
        this.#scheduleOutboundRetryOrRelay(share, targetClientId, rec!);
      }
    };
    pc.addEventListener('connectionstatechange', onStateChange);
    pc.addEventListener('iceconnectionstatechange', onStateChange);

    try {
      const offer = await pc.createOffer();
      if (this.#destroyed || share.pcs.get(targetClientId)?.pc !== pc) return;
      await pc.setLocalDescription(offer);
      if (this.#destroyed || share.pcs.get(targetClientId)?.pc !== pc) return;

      this.#config.mesh.sendTo(targetClientId, 'ordered', {
        __lobbyVideo: 'offer',
        kind: share.kind,
        streamId: share.streamId,
        sdp: offer,
      } satisfies VideoWireMessage);

      if (this.#connectTimeoutMs > 0) {
        rec.connectTimerId = this.#clock.setTimeout(() => {
          rec!.connectTimerId = null;
          if (
            this.#destroyed ||
            this.#outbound.get(share.kind) !== share ||
            share.pcs.get(targetClientId)?.pc !== pc ||
            rec!.connected
          ) {
            return;
          }
          this.#logger.warn('outbound video PC stalled; retrying', {
            targetClientId,
            kind: share.kind,
            attempts: rec!.directAttempts,
          });
          this.#scheduleOutboundRetryOrRelay(share, targetClientId, rec!);
        }, this.#connectTimeoutMs);
      }
    } catch {
      if (share.pcs.get(targetClientId)?.pc === pc) {
        pc.close();
        rec.pc = null;
        this.#scheduleOutboundRetryOrRelay(share, targetClientId, rec);
      }
    }
  }

  #scheduleOutboundRetryOrRelay(
    share: OutboundShare,
    targetClientId: string,
    rec: OutboundPeerRecord
  ): void {
    if (
      this.#destroyed ||
      this.#outbound.get(share.kind) !== share ||
      rec.connected ||
      rec.relayedBy !== null ||
      rec.retryTimerId !== null
    ) {
      return;
    }

    rec.directAttempts += 1;
    if (rec.directAttempts <= this.#maxDirectRetries) {
      const delayMs = this.#retryBaseDelayMs * rec.directAttempts;
      this.#logger.info('scheduling video direct retry over PeerMesh', {
        targetClientId,
        kind: share.kind,
        attempt: rec.directAttempts,
        maxDirectRetries: this.#maxDirectRetries,
        delayMs,
      });
      rec.retryTimerId = this.#clock.setTimeout(() => {
        rec.retryTimerId = null;
        if (
          this.#destroyed ||
          this.#outbound.get(share.kind) !== share ||
          rec.connected ||
          rec.relayedBy !== null
        ) {
          return;
        }
        void this.#offerShareToPeer(share, targetClientId, false);
      }, delayMs);
      return;
    }

    // Direct retries exhausted — close direct PC and try P2P track relay through a connected viewer.
    if (rec.pc) {
      const oldPc = rec.pc;
      rec.pc = null;
      try {
        oldPc.close();
      } catch {
        // Ignore.
      }
    }
    this.#tryFallbackRelayForViewer(share, targetClientId, rec);
  }

  #tryFallbackRelayForViewer(
    share: OutboundShare,
    targetClientId: string,
    rec: OutboundPeerRecord
  ): void {
    if (
      this.#destroyed ||
      this.#outbound.get(share.kind) !== share ||
      rec.connected
    ) {
      return;
    }

    const eligibleRelays: string[] = [];
    for (const [peerId, peerRec] of share.pcs.entries()) {
      if (peerId !== targetClientId && peerRec.connected) {
        eligibleRelays.push(peerId);
      }
    }

    let relayId: string | null = null;
    if (this.#config.selectRelayPeer) {
      relayId = this.#config.selectRelayPeer(
        this.#config.localClientId,
        targetClientId,
        eligibleRelays,
        rec.failedRelays
      );
    } else {
      relayId = eligibleRelays.find((id) => !rec.failedRelays.has(id)) ?? null;
    }

    if (!relayId) {
      this.#logger.warn('no eligible P2P video relay peer available', {
        targetClientId,
        kind: share.kind,
        eligibleCount: eligibleRelays.length,
      });
      rec.relayedBy = null;
      return;
    }

    rec.relayedBy = relayId;
    this.#logger.info('requesting P2P video track relay', {
      originClientId: this.#config.localClientId,
      targetClientId,
      relayClientId: relayId,
      kind: share.kind,
    });
    this.#config.mesh.sendTo(relayId, 'ordered', {
      __lobbyVideo: 'relay-request',
      originClientId: this.#config.localClientId,
      targetClientId,
      kind: share.kind,
      streamId: share.streamId,
    } satisfies VideoWireMessage);
  }

  #maybeRetryUnconnectedViewersViaRelay(share: OutboundShare): void {
    for (const [peerId, rec] of share.pcs.entries()) {
      if (
        !rec.connected &&
        rec.relayedBy === null &&
        rec.retryTimerId === null &&
        rec.connectTimerId === null &&
        rec.directAttempts > this.#maxDirectRetries
      ) {
        this.#tryFallbackRelayForViewer(share, peerId, rec);
      }
    }
  }

  async #handleMessage(
    fromClientId: string,
    msg: VideoWireMessage
  ): Promise<void> {
    if (fromClientId === this.#config.localClientId) return;

    switch (msg.__lobbyVideo) {
      case 'offer': {
        await this.#acceptOffer(
          fromClientId,
          fromClientId,
          null,
          msg.kind,
          msg.streamId,
          msg.sdp
        );
        return;
      }
      case 'answer': {
        const share = this.#outbound.get(msg.kind);
        if (!share || share.streamId !== msg.streamId) return;
        const rec = share.pcs.get(fromClientId);
        if (!rec || !rec.pc) return;
        try {
          await rec.pc.setRemoteDescription(msg.sdp);
          await this.#flushIce(rec.pc, rec.pendingIce);
        } catch {
          // Ignore stale answer errors.
        }
        return;
      }
      case 'ice': {
        if (msg.direction === 'to-sender') {
          const share = this.#outbound.get(msg.kind);
          if (!share || share.streamId !== msg.streamId) return;
          const rec = share.pcs.get(fromClientId);
          if (!rec || !rec.pc) return;
          if (rec.pc.remoteDescription) {
            try {
              await rec.pc.addIceCandidate(msg.candidate);
            } catch {
              // Ignore stale ICE.
            }
          } else {
            rec.pendingIce.push(msg.candidate);
          }
        } else {
          const key = `${fromClientId}:${msg.kind}`;
          const inbound = this.#inbound.get(key);
          if (
            !inbound ||
            inbound.streamId !== msg.streamId ||
            inbound.relayedBy !== null
          ) {
            return;
          }
          if (inbound.pc.remoteDescription) {
            try {
              await inbound.pc.addIceCandidate(msg.candidate);
            } catch {
              // Ignore stale ICE.
            }
          } else {
            inbound.pendingIce.push(msg.candidate);
          }
        }
        return;
      }
      case 'stop': {
        const key = `${fromClientId}:${msg.kind}`;
        const inbound = this.#inbound.get(key);
        if (inbound && inbound.streamId === msg.streamId) {
          this.#closeInbound(key);
          this.#closeRelayOutboundsForOrigin(fromClientId, msg.kind, true);
          this.#emit();
        }
        return;
      }
      case 'retry-request': {
        const share = this.#outbound.get(msg.kind);
        if (!share || share.streamId !== msg.streamId) return;
        const rec = share.pcs.get(fromClientId);
        if (rec && !rec.connected && rec.relayedBy === null) {
          rec.directAttempts = 0;
          rec.failedRelays.clear();
          void this.#offerShareToPeer(share, fromClientId, false);
        }
        return;
      }
      case 'sync-request': {
        this.retryFailedPeers(fromClientId, false);
        return;
      }
      case 'relay-request': {
        await this.#handleRelayRequest(fromClientId, msg);
        return;
      }
      case 'relay-reject': {
        const share = this.#outbound.get(msg.kind);
        if (!share || share.streamId !== msg.streamId) return;
        const rec = share.pcs.get(msg.targetClientId);
        if (!rec || rec.relayedBy !== fromClientId) return;
        rec.failedRelays.add(fromClientId);
        rec.relayedBy = null;
        this.#tryFallbackRelayForViewer(share, msg.targetClientId, rec);
        return;
      }
      case 'relay-offer': {
        await this.#acceptOffer(
          msg.originClientId,
          fromClientId,
          fromClientId,
          msg.kind,
          msg.streamId,
          msg.sdp
        );
        return;
      }
      case 'relay-answer': {
        const relayKey = `${msg.originClientId}:${msg.kind}->${fromClientId}`;
        const relay = this.#relayOutbound.get(relayKey);
        if (!relay || relay.streamId !== msg.streamId) return;
        try {
          await relay.pc.setRemoteDescription(msg.sdp);
          await this.#flushIce(relay.pc, relay.pendingIce);
        } catch {
          // Ignore stale relay answer.
        }
        return;
      }
      case 'relay-ice': {
        if (msg.direction === 'to-relay') {
          const relayKey = `${msg.originClientId}:${msg.kind}->${fromClientId}`;
          const relay = this.#relayOutbound.get(relayKey);
          if (!relay || relay.streamId !== msg.streamId) return;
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
          const key = `${msg.originClientId}:${msg.kind}`;
          const inbound = this.#inbound.get(key);
          if (
            !inbound ||
            inbound.streamId !== msg.streamId ||
            inbound.relayedBy !== fromClientId
          ) {
            return;
          }
          if (inbound.pc.remoteDescription) {
            try {
              await inbound.pc.addIceCandidate(msg.candidate);
            } catch {
              // Ignore stale ICE.
            }
          } else {
            inbound.pendingIce.push(msg.candidate);
          }
        }
        return;
      }
      case 'relay-stop': {
        if (msg.targetClientId) {
          const relayKey = `${msg.originClientId}:${msg.kind}->${msg.targetClientId}`;
          this.#closeRelayOutbound(relayKey, false);
          return;
        }
        const key = `${msg.originClientId}:${msg.kind}`;
        const inbound = this.#inbound.get(key);
        if (
          inbound &&
          inbound.streamId === msg.streamId &&
          inbound.relayedBy === fromClientId
        ) {
          this.#closeInbound(key);
          this.#emit();
        }
        return;
      }
    }
  }

  async #handleRelayRequest(
    requesterId: string,
    msg: Extract<VideoWireMessage, { __lobbyVideo: 'relay-request' }>
  ): Promise<void> {
    const key = `${msg.originClientId}:${msg.kind}`;
    const inbound = this.#inbound.get(key);
    if (
      !inbound ||
      inbound.streamId !== msg.streamId ||
      !inbound.stream ||
      inbound.relayedBy !== null ||
      msg.targetClientId === this.#config.localClientId
    ) {
      this.#config.mesh.sendTo(requesterId, 'ordered', {
        __lobbyVideo: 'relay-reject',
        originClientId: msg.originClientId,
        targetClientId: msg.targetClientId,
        kind: msg.kind,
        streamId: msg.streamId,
        reason: 'no-direct-stream',
      } satisfies VideoWireMessage);
      return;
    }

    const relayKey = `${msg.originClientId}:${msg.kind}->${msg.targetClientId}`;
    this.#closeRelayOutbound(relayKey, false);

    const pc = new this.#config.RTCPeerConnection(this.#config.rtcConfiguration);
    const relay: VideoRelayOutboundRecord = {
      key: relayKey,
      originClientId: msg.originClientId,
      targetClientId: msg.targetClientId,
      kind: msg.kind,
      streamId: msg.streamId,
      pc,
      pendingIce: [],
      lastMediaBytesSent: 0,
    };
    this.#relayOutbound.set(relayKey, relay);

    if (pc.addTrack) {
      for (const track of inbound.stream.getTracks()) {
        pc.addTrack(track, inbound.stream);
      }
    }

    pc.addEventListener('icecandidate', (event) => {
      if (
        event.candidate &&
        !this.#destroyed &&
        this.#relayOutbound.get(relayKey) === relay
      ) {
        this.#config.mesh.sendTo(msg.targetClientId, 'ordered', {
          __lobbyVideo: 'relay-ice',
          originClientId: msg.originClientId,
          kind: msg.kind,
          streamId: msg.streamId,
          direction: 'to-viewer',
          candidate: event.candidate.toJSON(),
        } satisfies VideoWireMessage);
      }
    });

    const onState = () => {
      if (this.#relayOutbound.get(relayKey) !== relay) return;
      const st = pc.connectionState;
      const iceSt = pc.iceConnectionState;
      if (st === 'failed' || st === 'closed' || iceSt === 'failed') {
        this.#closeRelayOutbound(relayKey, true);
        if (!this.#destroyed) {
          this.#config.mesh.sendTo(requesterId, 'ordered', {
            __lobbyVideo: 'relay-reject',
            originClientId: msg.originClientId,
            targetClientId: msg.targetClientId,
            kind: msg.kind,
            streamId: msg.streamId,
            reason: 'relay-pc-failed',
          } satisfies VideoWireMessage);
        }
      }
    };
    pc.addEventListener('connectionstatechange', onState);
    pc.addEventListener('iceconnectionstatechange', onState);

    try {
      const offer = await pc.createOffer();
      if (this.#destroyed || this.#relayOutbound.get(relayKey) !== relay) {
        return;
      }
      await pc.setLocalDescription(offer);
      if (this.#destroyed || this.#relayOutbound.get(relayKey) !== relay) {
        return;
      }
      this.#logger.info('forwarding video stream over P2P relay', {
        originClientId: msg.originClientId,
        targetClientId: msg.targetClientId,
        kind: msg.kind,
        streamId: msg.streamId,
      });
      this.#config.mesh.sendTo(msg.targetClientId, 'ordered', {
        __lobbyVideo: 'relay-offer',
        originClientId: msg.originClientId,
        kind: msg.kind,
        streamId: msg.streamId,
        sdp: offer,
      } satisfies VideoWireMessage);
    } catch {
      if (this.#relayOutbound.get(relayKey) === relay) {
        this.#closeRelayOutbound(relayKey, true);
      }
    }
  }

  async #acceptOffer(
    ownerClientId: string,
    fromClientId: string,
    relayedBy: string | null,
    kind: VideoSourceKind,
    streamId: string,
    offer: RTCSessionDescriptionInit
  ): Promise<void> {
    const key = `${ownerClientId}:${kind}`;
    this.#closeInbound(key);

    const pc = new this.#config.RTCPeerConnection(this.#config.rtcConfiguration);
    const inbound: InboundShare = {
      ownerClientId,
      fromClientId,
      relayedBy,
      kind,
      streamId,
      pc,
      pendingIce: [],
      stream: null,
    };
    this.#inbound.set(key, inbound);

    pc.addEventListener('icecandidate', (event) => {
      if (
        event.candidate &&
        !this.#destroyed &&
        this.#inbound.get(key) === inbound
      ) {
        if (relayedBy) {
          this.#config.mesh.sendTo(fromClientId, 'ordered', {
            __lobbyVideo: 'relay-ice',
            originClientId: ownerClientId,
            kind,
            streamId,
            direction: 'to-relay',
            candidate: event.candidate.toJSON(),
          } satisfies VideoWireMessage);
        } else {
          this.#config.mesh.sendTo(fromClientId, 'ordered', {
            __lobbyVideo: 'ice',
            kind,
            streamId,
            direction: 'to-sender',
            candidate: event.candidate.toJSON(),
          } satisfies VideoWireMessage);
        }
      }
    });

    pc.addEventListener('track', (event) => {
      if (this.#destroyed || this.#inbound.get(key) !== inbound) return;
      if (event.streams && event.streams.length > 0) {
        inbound.stream = event.streams[0];
      } else if (
        inbound.stream &&
        typeof inbound.stream.addTrack === 'function'
      ) {
        inbound.stream.addTrack(event.track);
      } else if (this.#config.createMediaStream) {
        inbound.stream = this.#config.createMediaStream([event.track]);
      } else if (
        typeof MediaStream !== 'undefined' &&
        typeof MediaStreamTrack !== 'undefined' &&
        event.track instanceof MediaStreamTrack
      ) {
        inbound.stream = new MediaStream([
          event.track,
        ]) as unknown as MediaStreamLike;
      } else {
        const tracks = [event.track];
        inbound.stream = {
          id: streamId,
          getTracks: () => tracks,
          getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
          getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
          addTrack: (t) => tracks.push(t),
        };
      }
      this.#logger.info('remote video track received', {
        peerId: ownerClientId,
        relayedBy,
        kind,
        streamId,
      });
      this.#emit();
    });

    const onStateChange = () => {
      if (this.#inbound.get(key) !== inbound) return;
      const st = pc.connectionState;
      const iceSt = pc.iceConnectionState;
      if (st === 'failed' || st === 'closed' || iceSt === 'failed') {
        this.#closeInbound(key);
        this.#emit();
      }
    };
    pc.addEventListener('connectionstatechange', onStateChange);
    pc.addEventListener('iceconnectionstatechange', onStateChange);

    try {
      await pc.setRemoteDescription(offer);
      if (this.#destroyed || this.#inbound.get(key) !== inbound) return;
      await this.#flushIce(pc, inbound.pendingIce);
      const answer = await pc.createAnswer();
      if (this.#destroyed || this.#inbound.get(key) !== inbound) return;
      await pc.setLocalDescription(answer);
      if (relayedBy) {
        this.#config.mesh.sendTo(fromClientId, 'ordered', {
          __lobbyVideo: 'relay-answer',
          originClientId: ownerClientId,
          kind,
          streamId,
          sdp: answer,
        } satisfies VideoWireMessage);
      } else {
        this.#config.mesh.sendTo(fromClientId, 'ordered', {
          __lobbyVideo: 'answer',
          kind,
          streamId,
          sdp: answer,
        } satisfies VideoWireMessage);
      }
    } catch {
      if (this.#inbound.get(key) === inbound) {
        this.#closeInbound(key);
        this.#emit();
      }
    }
  }

  async #flushIce(
    pc: RTCPeerConnectionInterface,
    queue: RTCIceCandidateInit[]
  ): Promise<void> {
    const items = queue.splice(0);
    for (const candidate of items) {
      try {
        await pc.addIceCandidate(candidate);
      } catch {
        // Ignore stale ICE candidates.
      }
    }
  }

  #closeInbound(key: string): void {
    const inbound = this.#inbound.get(key);
    if (!inbound) return;
    this.#inbound.delete(key);
    try {
      inbound.pc.close();
    } catch {
      // Ignore close errors.
    }
  }

  #closeRelayOutbound(relayKey: string, notifyViewer: boolean): void {
    const relay = this.#relayOutbound.get(relayKey);
    if (!relay) return;
    this.#relayOutbound.delete(relayKey);
    try {
      relay.pc.close();
    } catch {
      // Ignore close errors.
    }
    if (notifyViewer && !this.#destroyed) {
      this.#config.mesh.sendTo(relay.targetClientId, 'ordered', {
        __lobbyVideo: 'relay-stop',
        originClientId: relay.originClientId,
        kind: relay.kind,
        streamId: relay.streamId,
      } satisfies VideoWireMessage);
    }
  }

  #closeRelayOutboundsForOrigin(
    originClientId: string,
    kind: VideoSourceKind | null,
    notifyViewers: boolean
  ): void {
    for (const [relayKey, relay] of Array.from(this.#relayOutbound.entries())) {
      if (
        relay.originClientId === originClientId &&
        (kind === null || relay.kind === kind)
      ) {
        this.#closeRelayOutbound(relayKey, notifyViewers);
      }
    }
  }

  #handlePeerLeft(clientId: string): void {
    let changed = false;
    for (const share of this.#outbound.values()) {
      const rec = share.pcs.get(clientId);
      if (rec) {
        this.#clearOutboundTimers(rec);
        share.pcs.delete(clientId);
        if (rec.pc) {
          try {
            rec.pc.close();
          } catch {
            // Ignore.
          }
        }
      }
      // Fail over any viewers whose video was being relayed through the departed peer.
      for (const [viewerId, viewerRec] of share.pcs.entries()) {
        viewerRec.failedRelays.delete(clientId);
        if (viewerRec.relayedBy === clientId) {
          viewerRec.relayedBy = null;
          this.#tryFallbackRelayForViewer(share, viewerId, viewerRec);
        }
      }
    }

    // Close any outbound relays originating from or targeting the departed peer.
    for (const [relayKey, relay] of Array.from(this.#relayOutbound.entries())) {
      if (relay.originClientId === clientId) {
        this.#closeRelayOutbound(relayKey, true);
      } else if (relay.targetClientId === clientId) {
        this.#closeRelayOutbound(relayKey, false);
      }
    }

    // Close any inbound streams owned by or relayed through the departed peer.
    for (const [key, inbound] of Array.from(this.#inbound.entries())) {
      if (
        inbound.ownerClientId === clientId ||
        inbound.relayedBy === clientId
      ) {
        this.#closeInbound(key);
        changed = true;
      }
    }

    if (changed) {
      this.#emit();
    }
  }

  #stopStreamTracks(stream: MediaStreamLike): void {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignore.
      }
    }
  }

  #emit(): void {
    const snapshot = this.getStreams();
    for (const listener of this.#listeners.statechange) {
      listener();
    }
    for (const listener of this.#listeners.streams) {
      listener(snapshot);
    }
  }
}
