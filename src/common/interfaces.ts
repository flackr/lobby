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
export type RTCPeerConnectionEvents = {
  datachannel: RTCDataChannelEvent;
  icecandidate: RTCPeerConnectionIceEvent;
  connectionstatechange: Event;
}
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
  get connectionState(): 'new' | 'connecting' | 'connected' | 'disconnected' | 'failed' | 'closed';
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
