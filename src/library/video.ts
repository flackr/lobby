import type {
  MediaStreamLike,
  MediaStreamTrackLike,
  RTCPeerConnectionConstructor,
  RTCPeerConnectionInterface,
} from '../common/interfaces.ts';
import { NOOP_LOGGER, type LoggerInterface } from '../common/logger.ts';
import type { PeerMesh } from './mesh.ts';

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
}

export interface VideoChatConfig {
  localClientId: string;
  mesh: PeerMesh;
  RTCPeerConnection: RTCPeerConnectionConstructor;
  rtcConfiguration?: RTCConfiguration;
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
    };

interface OutboundPeerRecord {
  pc: RTCPeerConnectionInterface;
  pendingIce: RTCIceCandidateInit[];
  lastMediaBytesSent: number;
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
  fromClientId: string;
  kind: VideoSourceKind;
  streamId: string;
  pc: RTCPeerConnectionInterface;
  pendingIce: RTCIceCandidateInit[];
  stream: MediaStreamLike | null;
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
 * - Outbound video/screen bytes are reported to Lobby's P2P media bandwidth telemetry.
 */
export class VideoChat {
  #config: VideoChatConfig;
  #logger: LoggerInterface;
  #outbound: Map<VideoSourceKind, OutboundShare> = new Map();
  #inbound: Map<string, InboundShare> = new Map(); // key: `${fromClientId}:${kind}`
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
    this.#logger = config.logger ?? NOOP_LOGGER;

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
          void this.#offerShareToPeer(share, entry.clientId);
        }
      }),
      config.mesh.onPeerLeft((clientId) => {
        if (this.#destroyed) return;
        this.#handlePeerLeft(clientId);
      }),
    ];
  }

  get facingMode(): CameraFacingMode {
    return this.#facingMode;
  }

  get hasActiveOutbound(): boolean {
    return this.#outbound.size > 0;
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
      });
    }
    for (const [key, inbound] of this.#inbound.entries()) {
      if (!inbound.stream) continue;
      const entry = this.#config.mesh.getPeerEntry(inbound.fromClientId);
      result.push({
        key,
        ownerClientId: inbound.fromClientId,
        userId: entry?.userId,
        username: entry?.username,
        alias: entry?.alias,
        isLocal: false,
        kind: inbound.kind,
        streamId: inbound.streamId,
        stream: inbound.stream,
        hasAudio: getStreamAudioTracks(inbound.stream).length > 0,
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
    for (const rec of share.pcs.values()) {
      try {
        rec.pc.close();
      } catch {
        // Ignore close errors.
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

  /**
   * Collects and resets the delta of outbound P2P video/screen media bytes sent
   * (`outbound-rtp` `bytesSent`) across all active outbound video peer connections.
   */
  async consumeMediaBytesSentDelta(): Promise<number> {
    if (this.#destroyed || this.#outbound.size === 0) {
      return 0;
    }
    let totalDelta = 0;
    for (const share of this.#outbound.values()) {
      for (const rec of share.pcs.values()) {
        const pc = rec.pc;
        if (typeof pc.getStats !== 'function') {
          continue;
        }
        try {
          const report = await pc.getStats();
          if (rec.pc !== pc) continue;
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
          // Ignore getStats() errors on closing connections.
        }
      }
    }
    return totalDelta;
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;

    this.stopAll();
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
        void this.#offerShareToPeer(share, peerId);
      }
    }
  }

  async #offerShareToPeer(
    share: OutboundShare,
    targetClientId: string
  ): Promise<void> {
    if (this.#destroyed || this.#outbound.get(share.kind) !== share) return;

    const existing = share.pcs.get(targetClientId);
    if (existing) {
      try {
        existing.pc.close();
      } catch {
        // Ignore.
      }
      share.pcs.delete(targetClientId);
    }

    const pc = new this.#config.RTCPeerConnection(this.#config.rtcConfiguration);
    const rec: OutboundPeerRecord = {
      pc,
      pendingIce: [],
      lastMediaBytesSent: 0,
    };
    share.pcs.set(targetClientId, rec);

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
    } catch {
      if (share.pcs.get(targetClientId)?.pc === pc) {
        pc.close();
        share.pcs.delete(targetClientId);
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
        await this.#acceptOffer(fromClientId, msg.kind, msg.streamId, msg.sdp);
        return;
      }
      case 'answer': {
        const share = this.#outbound.get(msg.kind);
        if (!share || share.streamId !== msg.streamId) return;
        const rec = share.pcs.get(fromClientId);
        if (!rec) return;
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
          if (!rec) return;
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
          if (!inbound || inbound.streamId !== msg.streamId) return;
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
          this.#emit();
        }
        return;
      }
    }
  }

  async #acceptOffer(
    fromClientId: string,
    kind: VideoSourceKind,
    streamId: string,
    offer: RTCSessionDescriptionInit
  ): Promise<void> {
    const key = `${fromClientId}:${kind}`;
    this.#closeInbound(key);

    const pc = new this.#config.RTCPeerConnection(this.#config.rtcConfiguration);
    const inbound: InboundShare = {
      fromClientId,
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
        this.#config.mesh.sendTo(fromClientId, 'ordered', {
          __lobbyVideo: 'ice',
          kind,
          streamId,
          direction: 'to-sender',
          candidate: event.candidate.toJSON(),
        } satisfies VideoWireMessage);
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
        peerId: fromClientId,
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
      this.#config.mesh.sendTo(fromClientId, 'ordered', {
        __lobbyVideo: 'answer',
        kind,
        streamId,
        sdp: answer,
      } satisfies VideoWireMessage);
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

  #handlePeerLeft(clientId: string): void {
    let changed = false;
    for (const share of this.#outbound.values()) {
      const rec = share.pcs.get(clientId);
      if (rec) {
        share.pcs.delete(clientId);
        try {
          rec.pc.close();
        } catch {
          // Ignore.
        }
      }
    }
    for (const kind of ['camera', 'screen'] as const) {
      const key = `${clientId}:${kind}`;
      if (this.#inbound.has(key)) {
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
