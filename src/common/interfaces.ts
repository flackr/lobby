export type EventListenerOptions = undefined | boolean | { capture?: boolean, once?: boolean };
export type WebSocketCloseEvent = Event & {
  code?: number;
  reason?: string;
  wasClean?: boolean;
};
export type WebSocketEvents = {
  open: Event;
  message: MessageEvent;
  close: WebSocketCloseEvent;
};
export type WebSocketInterface = {
  addEventListener<K extends keyof WebSocketEvents>(type: K, callback: (event: WebSocketEvents[K]) => void | null, options?: boolean | EventListenerOptions | undefined): void;
  removeEventListener<K extends keyof WebSocketEvents>(type: K, callback: (event: WebSocketEvents[K]) => void | null): void;
  send(data: string | Buffer) : void;
  close(code?: number, reason?: string) : void;
  get readyState(): 0 | 1 | 2 | 3;
};
export interface MediaStreamTrackLike {
  readonly id: string;
  readonly kind: string;
  enabled: boolean;
  stop(): void;
  clone?(): MediaStreamTrackLike;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

export interface MediaStreamLike {
  readonly id: string;
  getTracks(): MediaStreamTrackLike[];
  getAudioTracks(): MediaStreamTrackLike[];
  getVideoTracks?(): MediaStreamTrackLike[];
  addTrack?(track: MediaStreamTrackLike): void;
}

export interface RTCRtpSenderLike {
  readonly track: MediaStreamTrackLike | null;
}

export interface RTCTrackEventLike {
  readonly track: MediaStreamTrackLike;
  readonly streams: readonly MediaStreamLike[];
}

export interface AudioParamLike {
  value: number;
}

export interface AudioNodeLike {
  connect(destination: AudioNodeLike): AudioNodeLike | void;
  disconnect?(): void;
}

export interface GainNodeLike extends AudioNodeLike {
  readonly gain: AudioParamLike;
}

export interface StereoPannerNodeLike extends AudioNodeLike {
  readonly pan: AudioParamLike;
}

export interface BiquadFilterNodeLike extends AudioNodeLike {
  type: string;
  readonly frequency: AudioParamLike;
  readonly Q: AudioParamLike;
}

export interface AnalyserNodeLike extends AudioNodeLike {
  fftSize: number;
  getFloatTimeDomainData(array: Float32Array<ArrayBuffer>): void;
}

export interface AudioContextLike {
  readonly state?: string;
  readonly destination: AudioNodeLike;
  resume?(): Promise<void>;
  close?(): Promise<void>;
  setSinkId?(sinkId: string): Promise<void>;
  createMediaStreamSource(stream: MediaStreamLike): AudioNodeLike;
  createMediaStreamDestination?(): AudioNodeLike & { stream: MediaStreamLike };
  createGain(): GainNodeLike;
  createStereoPanner(): StereoPannerNodeLike;
  createBiquadFilter?(): BiquadFilterNodeLike;
  createAnalyser(): AnalyserNodeLike;
}

export interface RTCStatsReportEntry {
  type: string;
  bytesSent?: number;
  kind?: string;
  mediaType?: string;
  selectedCandidatePairId?: string;
  state?: string;
  nominated?: boolean;
  localCandidateId?: string;
  remoteCandidateId?: string;
  candidateType?: string;
  url?: string;
}

export type RTCPeerConnectionEvents = {
  datachannel: RTCDataChannelEvent;
  icecandidate: RTCPeerConnectionIceEvent;
  connectionstatechange: Event;
  iceconnectionstatechange: Event;
  track: RTCTrackEventLike;
};
export type RTCPeerConnectionConstructor = new (
  configuration?: RTCConfiguration
) => RTCPeerConnectionInterface;
export type RTCPeerConnectionInterface = {
  get remoteDescription(): RTCSessionDescriptionInit | null;
  get localDescription(): RTCSessionDescriptionInit | null;
  addEventListener<K extends keyof RTCPeerConnectionEvents>(type: K, callback: (event: RTCPeerConnectionEvents[K]) => void | null, options?: boolean | EventListenerOptions | undefined): void;
  removeEventListener<K extends keyof RTCPeerConnectionEvents>(type: K, callback: (event: RTCPeerConnectionEvents[K]) => void | null): void;
  setLocalDescription(description: RTCSessionDescriptionInit | null) : Promise<void>;
  setRemoteDescription(description: RTCSessionDescriptionInit | null) : Promise<void>;
  createOffer() : Promise<RTCSessionDescriptionInit>;
  createAnswer() : Promise<RTCSessionDescriptionInit>;
  createDataChannel(label: string, dataChannelDict?: RTCDataChannelInit) : RTCDataChannelInterface;
  addIceCandidate(candidate: RTCIceCandidateInit) : Promise<void>;
  addTrack?(track: MediaStreamTrackLike, ...streams: MediaStreamLike[]): RTCRtpSenderLike;
  removeTrack?(sender: RTCRtpSenderLike): void;
  getSenders?(): RTCRtpSenderLike[];
  getConfiguration?(): RTCConfiguration;
  getStats?(): Promise<Iterable<[string, RTCStatsReportEntry]>>;
  get connectionState(): 'new' | 'connecting' | 'connected' | 'disconnected' | 'failed' | 'closed';
  readonly iceConnectionState?: 'new' | 'checking' | 'connected' | 'completed' | 'failed' | 'disconnected' | 'closed';
  readonly signalingState?: RTCSignalingState;
  close(): void;
};
export type RTCDataChannelInterface = {
  addEventListener<K extends keyof WebSocketEvents>(type: K, callback: (event: WebSocketEvents[K]) => void | null, options?: boolean | EventListenerOptions | undefined): void;
  removeEventListener<K extends keyof WebSocketEvents>(type: K, callback: (event: WebSocketEvents[K]) => void | null): void;
  get id(): number;
  get label(): string;
  get readyState(): 'connecting' | 'open' | 'closing' | 'closed';
  send(data: string | Buffer) : void;
  close() : void;
};
export type ClockAPI = {
  performance: {
    now(): number;
  };
  setTimeout(callback: () => void, delay: number): number;
  clearTimeout(id: number): void;
  setInterval(callback: () => void, interval: number): number;
  clearInterval(id: number): void;
  requestAnimationFrame(callback: (time: number) => void): number;
  cancelAnimationFrame(id: number): void;
};

export const defaultClockAPI: ClockAPI = {
  performance: {
    now: () => globalThis.performance.now(),
  },
  setTimeout: (callback: () => void, delay: number) =>
    globalThis.setTimeout(callback, delay) as unknown as number,
  clearTimeout: (id: number) =>
    globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
  setInterval: (callback: () => void, interval: number) =>
    globalThis.setInterval(callback, interval) as unknown as number,
  clearInterval: (id: number) =>
    globalThis.clearInterval(id as unknown as ReturnType<typeof setInterval>),
  requestAnimationFrame: (callback: (time: number) => void) =>
    typeof globalThis.requestAnimationFrame === 'function'
      ? globalThis.requestAnimationFrame(callback)
      : (globalThis.setTimeout(
          () => callback(globalThis.performance.now()),
          16
        ) as unknown as number),
  cancelAnimationFrame: (id: number) =>
    typeof globalThis.cancelAnimationFrame === 'function'
      ? globalThis.cancelAnimationFrame(id)
      : globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
};

export interface WakeLockSentinelLike {
  readonly released?: boolean;
  release(): Promise<void>;
  addEventListener?(type: 'release', listener: () => void): void;
}

export interface WakeLockLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}
