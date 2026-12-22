import { MockClock } from './clock';
import { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import type {
  EventListenerOptions,
  MediaStreamLike,
  MediaStreamTrackLike,
  RTCDataChannelInterface,
  RTCPeerConnectionEvents,
  RTCPeerConnectionInterface,
  RTCRtpSenderLike,
  RTCStatsReportEntry,
  WebSocketEvents,
  WebSocketInterface,
} from '../../src/common/interfaces.ts';
import type { ServerCallback, ServerInterface, ServerResponseInterface, WebSocketServerInterface } from '../../src/server/server.ts';

// Given a non-zero id, generate a pseudo-random internal IP address.
function generateIp(id: number): string {
  let minVal = 0;
  const maxVal = 254;
  const iprange = () => maxVal - minVal + 1;
  const parts = [];
  parts.push((id % iprange()) + minVal);
  id = Math.floor(id / iprange());
  parts.push((id % iprange()) + minVal);
  id = Math.floor(id / iprange());
  parts.push((id % iprange()) + minVal);
  id = Math.floor(id / iprange());
  // Start with internal network range 10.x.x.x
  minVal = 10;
  parts.push((id % iprange()) + minVal);
  return parts.reverse().join('.');
}

/**
 * Simulates a set of clients which can be browsers or servers
 * which can communicate with each other.
 **/
export class MockEnvironment {
  #clock: MockClock;
  #clients: Map<string, MockClient> = new Map();
  #nextClientId: number = 1;
  #blockedWebRtcPairs: Map<string, Set<'all' | 'data' | 'media'>> = new Map();

  constructor(clock: MockClock = new MockClock({autoAdvance: true})) {
    this.#clock = clock;
  }

  get clock(): MockClock {
    return this.#clock;
  }

  getClient(host: string): MockClient | undefined {
    return this.#clients.get(host);
  }

  #pairKey(a: MockClient, b: MockClient): string {
    return a.ip < b.ip ? `${a.ip}|${b.ip}` : `${b.ip}|${a.ip}`;
  }

  blockWebRTC(
    a: MockClient,
    b: MockClient,
    blocked = true,
    kind: 'all' | 'data' | 'media' = 'all'
  ): void {
    const key = this.#pairKey(a, b);
    if (blocked) {
      let kinds = this.#blockedWebRtcPairs.get(key);
      if (!kinds) {
        kinds = new Set();
        this.#blockedWebRtcPairs.set(key, kinds);
      }
      kinds.add(kind);
    } else {
      if (kind === 'all') {
        this.#blockedWebRtcPairs.delete(key);
      } else {
        const kinds = this.#blockedWebRtcPairs.get(key);
        if (kinds) {
          kinds.delete(kind);
          if (kinds.size === 0) {
            this.#blockedWebRtcPairs.delete(key);
          }
        }
      }
    }
  }

  isWebRtcBlocked(
    a: MockClient,
    b: MockClient,
    kind: 'all' | 'data' | 'media' = 'all'
  ): boolean {
    const kinds = this.#blockedWebRtcPairs.get(this.#pairKey(a, b));
    if (!kinds) return false;
    if (kinds.has('all')) return true;
    return kinds.has(kind);
  }

  /**
   * Simulates a mid-session WebRTC failure or disconnect on active peer
   * connections between `a` and `b`. `kind` can filter to `'data'` (mesh data
   * channels), `'media'` (voice/media tracks only), or `'all'`.
   */
  dropWebRTC(
    a: MockClient,
    b: MockClient,
    state: 'failed' | 'disconnected' = 'failed',
    kind: 'all' | 'data' | 'media' = 'all'
  ): number {
    return a._dropWebRTCConnectionsTo(b, state, kind);
  }

  createClient(options: Partial<ClientOptions> = {}): MockClient {
    options.ip = options.ip || generateIp(this.#nextClientId);
    options.address = options.address || `client-${this.#nextClientId++}`;
    const client = new MockClient(this, options);
    this.#clients.set(options.address, client)
    return client;
  }
}

type ClientOptions = {
  ip: string;
  address: string;

  // Time taken anytime data is sent to or from this client.
  // Times between particular clients can be overridden by
  // setting the per-client latency, this is just an easy
  // way to set up reasonable values.
  latency: number;
};

type MockWebSocketServerInterface = WebSocketServerInterface & {
  _connect(
    req: MockWebSocketInterface,
    otherClient: MockClient,
    upgradeReq: IncomingMessage
  ): void;
};

type MockWebSocketInterface = WebSocketInterface & {
  _setOther(ws: MockWebSocketInterface, otherClient: MockClient): void;
  _receiveClose(code: number, reason: string): void;
};

class MockCloseEvent extends Event {
  code: number;
  reason: string;
  wasClean: boolean;

  constructor(code = 1000, reason = '', wasClean = true) {
    super('close');
    this.code = code;
    this.reason = reason;
    this.wasClean = wasClean;
  }
}

class MockResponse implements ServerResponseInterface {
  statusCode: number = 200;
  headers: { [key: string]: string | number } = {};
  bodyChunks: Buffer<ArrayBuffer>[] = [];
  resolve: (response: Response) => void;
  #ended: boolean = false;

  constructor(resolve: (response: Response) => void) {
    this.resolve = resolve;
  }
  writeHead(statusCode: number, headers: { [key: string]: string | number }) {
    if (this.#ended) {
      throw new Error('Cannot call writeHead after response has ended');
    }
    this.statusCode = statusCode;
    this.headers = headers;
  }
  write(
    chunk: string | Uint8Array,
    encoding?: BufferEncoding,
    callback?: (error?: Error | null | undefined) => void
  ) {
    if (this.#ended) {
      throw new Error('Cannot write after response has ended');
    }
    this.bodyChunks.push(
      typeof chunk === 'string'
        ? Buffer.from(chunk, encoding)
        : Buffer.from(chunk)
    );
    if (callback) {
      callback();
    }
    return true;
  }
  end(
    chunk?: string | Uint8Array,
    encoding?: BufferEncoding,
    callback?: () => void
  ) {
    if (this.#ended) {
      return;
    }
    if (chunk) {
      this.write(chunk, encoding);
    }
    this.#ended = true;
    if (callback) {
      callback();
    }

    // Convert to fetch Response
    const responseBodyBuffer = Buffer.concat(this.bodyChunks);

    const fetchResponse = new Response(
      this.statusCode === 204 || this.statusCode === 304
        ? null
        : responseBodyBuffer,
      {
        status: this.statusCode,
        headers: this.headers as HeadersInit,
        statusText: '',
      }
    );

    this.resolve(fetchResponse);
  }
}

class EventSource<T> {
  constructor() {}
  dispatchInternal<K extends keyof T>(type: K, event: T[K]): void {
    const listeners = this.#listeners[type];
    if (!listeners) return;
    const snapshot = [...listeners];
    for (const listener of snapshot) {
      if (typeof listener.options !== 'boolean' && listener.options?.once) {
        const current = this.#listeners[type];
        if (current) {
          const idx = current.indexOf(listener);
          if (idx !== -1) {
            current.splice(idx, 1);
          }
          if (current.length === 0) {
            delete this.#listeners[type];
          }
        }
      }
      listener.callback.apply(this, [event]);
    }
  }
  addEventListener<K extends keyof T>(type: K, callback: (event: T[K]) => void | null, options?: boolean | EventListenerOptions | undefined): void {
    if (!this.#listeners[type]) {
      this.#listeners[type] = [];
    }
    this.#listeners[type].push({callback, options});
  }
  removeEventListener<K extends keyof T>(type: K, callback: (event: T[K]) => void | null): void {
    const listeners = this.#listeners[type];
    if (!listeners) return;
    const index = listeners.findIndex(listener => listener.callback == callback);
    if (index !== -1) {
      listeners.splice(index, 1);
    }
    if (listeners.length === 0) {
      delete this.#listeners[type];
    }
  }
  #listeners: { [K in keyof T]?: ({callback: (event: T[K]) => void; options: EventListenerOptions}[]) } = {};
}

class MockRTCPeerConnectionIceEvent extends Event {
  candidate: RTCIceCandidate | null;
  constructor(type: string, eventInitDict: {candidate: RTCIceCandidate | null}) {
    super(type);
    this.candidate = eventInitDict.candidate;
  }
}

class MockRTCDataChannelEvent extends Event {
  channel: RTCDataChannel;
  constructor(type: string, eventInitDict: {channel: RTCDataChannel}) {
    super(type);
    this.channel = eventInitDict.channel;
  }
}

class MockICECandidate implements RTCIceCandidate {
  candidate: string;
  sdpMid: string | null = null;
  sdpMLineIndex: number | null = null;
  foundation: string | null = null;
  component: RTCIceComponent | null = null;
  priority: number | null = null;
  protocol: RTCIceProtocol | null = null;
  address: string;
  port: number = 0;
  type: RTCIceCandidateType | null = null;
  relatedAddress: string | null = null;
  relatedPort: number | null = null;
  tcpType: RTCIceTcpCandidateType | null = null;
  usernameFragment: string | null = null;

  constructor(address: string) {
    this.address = address;
    this.candidate = address;
  }

  toJSON(): RTCIceCandidateInit {
    return {
      candidate: this.candidate,
      sdpMid: this.sdpMid,
      sdpMLineIndex: this.sdpMLineIndex,
    };
  }
}

export class MockClient {
  #environment: MockEnvironment;
  #options: ClientOptions = {
    ip: '',
    address: '',
    latency: 0,
  };
  #latency: Map<MockClient, number> = new Map();
  #listeners: Map<number, MockServer> = new Map();
  #listeningWebRTCConnections: Map<string, RTCPeerConnectionInterface> = new Map();
  #activeWebRTCConnections: Set<{
    remoteClient: () => MockClient | null;
    isMediaOnly: () => boolean;
    drop: (state: 'failed' | 'disconnected') => void;
    addMediaBytesSent: (bytes: number) => void;
  }> = new Set();
  #cookies: {[key: string]: {[key: string]: string}} = {};

  get ip(): string {
    return this.#options.ip;
  }

  get latency(): number {
    return this.#options.latency;
  }

  set latency(value: number) {
    this.#options.latency = value;
  }

  constructor(environment: MockEnvironment, options: Partial<ClientOptions>) {
    this.#environment = environment;
    this.#options = { ...this.#options, ...options };

    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const client = this;
    class MockWebSocket
      extends EventSource<WebSocketEvents>
      implements MockWebSocketInterface
    {
      #other: MockWebSocketInterface | null = null;
      #otherClient: MockClient | null = null;
      #readyState: 0 | 1 | 2 | 3 = WebSocket.CONNECTING;

      constructor(input?: string | URL, protocols?: string | string[]) {
        super();
        let url: URL | null = null;
        if (typeof input == 'string') {
          url = new URL(input);
        } else if (input instanceof URL) {
          url = input;
        } else {
          // Internal connected construction configured by setOther.
          return;
        }

        const serverClient = client.#environment.getClient(url.hostname);
        if (!serverClient) {
          throw new Error('No server for hostname ' + url.hostname);
        }
        const mockServer = serverClient.connect(parseInt(url.port || '80'));
        if (!mockServer) {
          throw new Error(
            `No server for hostname ${url.hostname}, port ${url.port}.`
          );
        }
        const upgradeReq = new Readable() as IncomingMessage;
        upgradeReq.method = 'GET';
        upgradeReq.url = url.pathname + url.search;
        upgradeReq.headers = { 'x-real-ip': client.#options.ip };
        if (client.#cookies[url.hostname]) {
          upgradeReq.headers['cookie'] = Object.entries(
            client.#cookies[url.hostname]
          )
            .map(([name, value]) => `${name}=${value}`)
            .join('; ');
        }
        if (protocols) {
          upgradeReq.headers['sec-websocket-protocol'] = Array.isArray(
            protocols
          )
            ? protocols.join(', ')
            : protocols;
        }
        mockServer.connectSocket(
          this as MockWebSocketInterface,
          client,
          upgradeReq
        );
      }

      _setOther(ws: MockWebSocketInterface, otherClient: MockClient): void {
        if (this.#readyState === WebSocket.CLOSED) {
          return;
        }
        this.#readyState = WebSocket.OPEN;
        this.#other = ws;
        this.#otherClient = otherClient;
      }

      get readyState(): 0 | 1 | 2 | 3 {
        return this.#readyState;
      }

      send(data: string | Buffer): void {
        if (
          !this.#other ||
          !this.#otherClient ||
          this.#readyState !== WebSocket.OPEN
        ) {
          throw new Error('WebSocket not connected');
        }
        const other = this.#other;
        client.#environment.clock.api().setTimeout(() => {
          if (other.readyState !== WebSocket.OPEN) return;
          (other as MockWebSocket).dispatchInternal(
            'message',
            new MessageEvent('message', { data })
          );
        }, client.latencyTo(this.#otherClient));
      }

      _receiveClose(code: number, reason: string): void {
        if (this.#readyState === WebSocket.CLOSED) {
          return;
        }
        const other = this.#other;
        const otherClient = this.#otherClient;
        this.#other = null;
        this.#otherClient = null;
        this.#readyState = WebSocket.CLOSED;
        this.dispatchInternal('close', new MockCloseEvent(code, reason, true));
        if (other && otherClient && other.readyState !== WebSocket.CLOSED) {
          client.#environment.clock.api().setTimeout(() => {
            other._receiveClose(code, reason);
          }, client.latencyTo(otherClient));
        }
      }

      close(code = 1000, reason = ''): void {
        if (this.#readyState === WebSocket.CLOSED) {
          return;
        }
        const other = this.#other;
        const otherClient = this.#otherClient;
        if (!other || !otherClient) {
          this.#readyState = WebSocket.CLOSED;
          this.dispatchInternal(
            'close',
            new MockCloseEvent(code, reason, true)
          );
          return;
        }
        if (
          other.readyState == WebSocket.CONNECTING ||
          other.readyState == WebSocket.OPEN
        ) {
          // Notify the peer; if peer is still CONNECTING (server rejected handshake), close immediately on our side.
          if (other.readyState == WebSocket.CONNECTING) {
            this.#other = null;
            this.#otherClient = null;
            this.#readyState = WebSocket.CLOSED;
            this.dispatchInternal(
              'close',
              new MockCloseEvent(code, reason, true)
            );
          } else {
            this.#readyState = WebSocket.CLOSING;
          }
          client.#environment.clock.api().setTimeout(() => {
            other._receiveClose(code, reason);
          }, client.latencyTo(otherClient));
        } else {
          this.#other = null;
          this.#otherClient = null;
          this.#readyState = WebSocket.CLOSED;
          this.dispatchInternal(
            'close',
            new MockCloseEvent(code, reason, true)
          );
        }
      }
    }
    class MockWebSocketServer implements MockWebSocketServerInterface {
      #listeners: {
        connection: ((
          websocket: WebSocketInterface,
          req: IncomingMessage
        ) => void)[];
        error: ((...args: unknown[]) => void)[];
        close: (() => void)[];
      } = { connection: [], error: [], close: [] };
      #sockets: Set<MockWebSocket> = new Set();

      constructor(wssOptions: { server: MockServer }) {
        wssOptions.server.setWebSocketServer(this);
      }

      on(event, listener): void {
        this.#listeners[event].push(listener);
      }

      close(callback?: (err?: Error) => void): void {
        for (const socket of Array.from(this.#sockets)) {
          socket.close(1001, 'Server shutting down');
        }
        this.#sockets.clear();
        for (const listener of this.#listeners.close) {
          listener();
        }
        if (callback) {
          callback();
        }
      }

      _connect(
        req: MockWebSocketInterface,
        otherClient: MockClient,
        upgradeReq: IncomingMessage
      ) {
        client.#environment.clock.api().setTimeout(() => {
          const socket = new MockWebSocket();
          socket._setOther(req, otherClient);
          this.#sockets.add(socket);
          socket.addEventListener('close', () => {
            this.#sockets.delete(socket);
          });
          // Schedule client-side handshake completion before invoking server
          // connection listeners so any synchronous socket.send() inside a
          // connection listener is delivered after the client transitions to OPEN.
          client.#environment.clock.api().setTimeout(() => {
            if (
              socket.readyState !== WebSocket.OPEN ||
              req.readyState !== WebSocket.CONNECTING
            ) {
              return;
            }
            req._setOther(socket, client);
            (req as MockWebSocket).dispatchInternal('open', new Event('open'));
          }, client.latencyTo(otherClient));
          for (const listener of this.#listeners.connection) {
            listener(socket, upgradeReq);
          }
          if (socket.readyState !== WebSocket.OPEN) {
            return;
          }
          socket.dispatchInternal('open', new Event('open'));
        }, otherClient.latencyTo(client));
      }
    }
    let offerId = 0;
    class MockRTCPeerConnection
      extends EventSource<RTCPeerConnectionEvents>
      implements RTCPeerConnectionInterface
    {
      #connectionState:
        | 'new'
        | 'connecting'
        | 'connected'
        | 'disconnected'
        | 'failed'
        | 'closed' = 'new';
      #localDescription: RTCSessionDescriptionInit | null = null;
      #remoteDescription: RTCSessionDescriptionInit | null = null;
      #remoteIceCandidates: RTCIceCandidateInit[] = [];
      #remoteConnection: MockRTCPeerConnection | null = null;
      #remoteClient: MockClient | null = null;
      #dataChannels: MockRTCDataChannel[] = [];
      #nextDataChannelId: number = 0;
      #senders: {
        sender: { track: MediaStreamTrackLike | null };
        streams: MediaStreamLike[];
        delivered: boolean;
      }[] = [];
      #configuration: RTCConfiguration;
      #mediaBytesSent: number = 0;
      #usedTurnRelay: boolean = false;
      #remoteUsedTurnRelay: boolean = false;
      #turnRelayUrl: string | null = null;
      #registryEntry: {
        remoteClient: () => MockClient | null;
        isMediaOnly: () => boolean;
        drop: (state: 'failed' | 'disconnected') => void;
        addMediaBytesSent: (bytes: number) => void;
      };

      constructor(configuration?: RTCConfiguration) {
        super();
        this.#configuration = configuration ? { ...configuration } : {};
        this.#registryEntry = {
          remoteClient: () => this.#remoteClient,
          isMediaOnly: () => this.#dataChannels.length === 0,
          drop: (state) => this._dropInternal(state),
          addMediaBytesSent: (bytes) => {
            if (bytes > 0) this.#mediaBytesSent += Math.floor(bytes);
          },
        };
        client.#activeWebRTCConnections.add(this.#registryEntry);
      }
      getConfiguration(): RTCConfiguration {
        return { ...this.#configuration };
      }
      get iceConnectionState():
        | 'new'
        | 'checking'
        | 'connected'
        | 'completed'
        | 'failed'
        | 'disconnected'
        | 'closed' {
        return this.#connectionState === 'connecting'
          ? 'checking'
          : this.#connectionState;
      }
      get localDescription() {
        return this.#localDescription;
      }
      get remoteDescription() {
        return this.#remoteDescription;
      }
      setLocalDescription(
        description: RTCSessionDescriptionInit | null
      ): Promise<void> {
        if (this.#localDescription && this.#localDescription.sdp) {
          client.#listeningWebRTCConnections.delete(this.#localDescription.sdp);
        }
        this.#localDescription = description;
        if (description && description.sdp) {
          client.#listeningWebRTCConnections.set(description.sdp, this);
        }
        this.#maybeConnect();
        // Generate ice candidates
        this.dispatchInternal(
          'icecandidate',
          new MockRTCPeerConnectionIceEvent('icecandidate', {
            candidate: new MockICECandidate(client.#options.address),
          })
        );
        this.dispatchInternal(
          'icecandidate',
          new MockRTCPeerConnectionIceEvent('icecandidate', { candidate: null })
        );
        return Promise.resolve();
      }
      setRemoteDescription(
        description: RTCSessionDescriptionInit | null
      ): Promise<void> {
        this.#remoteDescription = description;
        this.#maybeConnect();
        return Promise.resolve();
      }
      createOffer(): Promise<RTCSessionDescriptionInit> {
        return Promise.resolve({
          type: 'offer',
          sdp: `${client.#options.address}-offer-${offerId++}`,
        });
      }
      createAnswer(): Promise<RTCSessionDescriptionInit> {
        if (!this.#remoteDescription) {
          throw new Error('No remote description set');
        }
        this.#nextDataChannelId = 1;
        return Promise.resolve({
          type: 'answer',
          sdp: this.#remoteDescription.sdp,
        });
      }
      createDataChannel(
        label: string,
        dataChannelDict?: RTCDataChannelInit
      ): RTCDataChannelInterface {
        const dataChannelId = this.#nextDataChannelId;
        this.#nextDataChannelId += 2; // Even for one side, odd for the other.
        const dataChannel = new MockRTCDataChannel(
          dataChannelId,
          label,
          dataChannelDict
        );
        this.#dataChannels[dataChannelId] = dataChannel;
        if (
          this.#connectionState === 'connected' &&
          this.#remoteConnection &&
          this.#remoteClient
        ) {
          const remote = this.#remoteConnection;
          client.#environment.clock.api().setTimeout(() => {
            if (this.#connectionState === 'connected') {
              remote._connectRemoteDataChannelInternal(dataChannel);
            }
          }, client.latencyTo(this.#remoteClient));
        }
        return dataChannel;
      }
      addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
        this.#remoteIceCandidates.push(candidate);
        this.#maybeConnect();
        return Promise.resolve();
      }
      addTrack(
        track: MediaStreamTrackLike,
        ...streams: MediaStreamLike[]
      ): RTCRtpSenderLike {
        const sender = { track: track as MediaStreamTrackLike | null };
        const entry = { sender, streams, delivered: false };
        this.#senders.push(entry);
        if (
          this.#connectionState === 'connected' &&
          this.#remoteConnection &&
          this.#remoteClient
        ) {
          const remote = this.#remoteConnection;
          entry.delivered = true;
          client.#environment.clock.api().setTimeout(() => {
            if (this.#connectionState === 'connected' && entry.sender.track) {
              remote._deliverRemoteTrackInternal(
                entry.sender.track,
                entry.streams
              );
            }
          }, client.latencyTo(this.#remoteClient));
        }
        return sender;
      }
      removeTrack(sender: RTCRtpSenderLike): void {
        const idx = this.#senders.findIndex((s) => s.sender === sender);
        if (idx !== -1) {
          this.#senders[idx].sender.track = null;
          this.#senders.splice(idx, 1);
        }
      }
      getSenders(): RTCRtpSenderLike[] {
        return this.#senders.map((s) => s.sender);
      }
      getStats(): Promise<Map<string, RTCStatsReportEntry>> {
        const stats = new Map<string, RTCStatsReportEntry>();
        if (this.#connectionState === 'connected') {
          stats.set('transport-0', {
            type: 'transport',
            selectedCandidatePairId: 'pair-0',
          });
          stats.set('pair-0', {
            type: 'candidate-pair',
            state: 'succeeded',
            nominated: true,
            localCandidateId: 'local-cand-0',
            remoteCandidateId: 'remote-cand-0',
          });
          stats.set('local-cand-0', {
            type: 'local-candidate',
            candidateType: this.#usedTurnRelay ? 'relay' : 'host',
            ...(this.#turnRelayUrl ? { url: this.#turnRelayUrl } : {}),
          });
          stats.set('remote-cand-0', {
            type: 'remote-candidate',
            candidateType: this.#remoteUsedTurnRelay ? 'relay' : 'host',
          });
        }
        if (this.#senders.length > 0 || this.#mediaBytesSent > 0) {
          stats.set('outbound-rtp-0', {
            type: 'outbound-rtp',
            kind: this.#senders[0]?.sender.track?.kind ?? 'audio',
            bytesSent: this.#mediaBytesSent,
          });
        }
        return Promise.resolve(stats);
      }
      _getConfiguredTurnUrlInternal(): string | null {
        const servers = this.#configuration.iceServers;
        if (!Array.isArray(servers)) return null;
        for (const srv of servers) {
          if (!srv || !srv.username || !srv.credential) continue;
          const urls = Array.isArray(srv.urls) ? srv.urls : [srv.urls];
          for (const raw of urls) {
            if (typeof raw === 'string' && /^turns?:/i.test(raw.trim())) {
              return raw.trim();
            }
          }
        }
        return null;
      }
      get connectionState():
        | 'new'
        | 'connecting'
        | 'connected'
        | 'disconnected'
        | 'failed'
        | 'closed' {
        return this.#connectionState;
      }
      _hasDataChannelsInternal(): boolean {
        return this.#dataChannels.length > 0;
      }
      _setConnectingInternal() {
        this.#connectionState = 'connecting';
      }
      _setFailedInternal() {
        this.#connectionState = 'failed';
        this.dispatchInternal(
          'connectionstatechange',
          new Event('connectionstatechange')
        );
        this.dispatchInternal(
          'iceconnectionstatechange',
          new Event('iceconnectionstatechange')
        );
      }
      _dropInternal(state: 'failed' | 'disconnected'): void {
        if (
          this.#connectionState === 'closed' ||
          this.#connectionState === 'failed'
        ) {
          return;
        }
        const remote = this.#remoteConnection;
        const remoteClient = this.#remoteClient;
        this.#remoteConnection = null;
        this.#remoteClient = null;
        client.#activeWebRTCConnections.delete(this.#registryEntry);
        this.#connectionState = state;
        for (const dc of this.#dataChannels) {
          if (dc && dc.readyState !== 'closed') {
            dc.close();
          }
        }
        this.dispatchInternal(
          'connectionstatechange',
          new Event('connectionstatechange')
        );
        this.dispatchInternal(
          'iceconnectionstatechange',
          new Event('iceconnectionstatechange')
        );
        if (
          remote &&
          remoteClient &&
          remote.connectionState !== 'closed' &&
          remote.connectionState !== 'failed'
        ) {
          client.#environment.clock.api().setTimeout(() => {
            remote._dropInternal(state);
          }, client.latencyTo(remoteClient));
        }
      }
      connectInternal(
        remote: MockRTCPeerConnection,
        remoteClient: MockClient,
        turnInfo?: {
          usedTurn?: boolean;
          turnUrl?: string | null;
          remoteUsedTurn?: boolean;
        }
      ) {
        this.#remoteConnection = remote;
        this.#remoteClient = remoteClient;
        this.#usedTurnRelay = Boolean(turnInfo?.usedTurn);
        this.#turnRelayUrl = turnInfo?.turnUrl ?? null;
        this.#remoteUsedTurnRelay = Boolean(turnInfo?.remoteUsedTurn);
        this.#connectionState = 'connected';
      }
      close(): void {
        if (this.#connectionState === 'closed') {
          return;
        }
        client.#activeWebRTCConnections.delete(this.#registryEntry);
        const remote = this.#remoteConnection;
        const remoteClient = this.#remoteClient;
        this.#remoteConnection = null;
        this.#remoteClient = null;
        this.#connectionState = 'closed';
        this.dispatchInternal(
          'connectionstatechange',
          new Event('connectionstatechange')
        );
        if (remote && remoteClient && remote.connectionState !== 'closed') {
          client.#environment.clock.api().setTimeout(() => {
            remote.close();
          }, client.latencyTo(remoteClient));
        }
      }
      _connectAllTracks(): void {
        if (!this.#remoteConnection) {
          return;
        }
        for (const entry of this.#senders) {
          if (entry.delivered || !entry.sender.track) {
            continue;
          }
          entry.delivered = true;
          this.#remoteConnection._deliverRemoteTrackInternal(
            entry.sender.track,
            entry.streams
          );
        }
      }
      _deliverRemoteTrackInternal(
        track: MediaStreamTrackLike,
        streams: MediaStreamLike[]
      ): void {
        const deliveredStreams: readonly MediaStreamLike[] =
          streams.length > 0
            ? streams
            : [
                {
                  id: `remote-stream-${track.id}`,
                  getTracks: () => [track],
                  getAudioTracks: () => (track.kind === 'audio' ? [track] : []),
                },
              ];
        this.dispatchInternal('track', {
          track,
          streams: deliveredStreams,
        });
      }
      _connectAllDataChannels(): void {
        if (!this.#remoteConnection) {
          return;
        }
        for (const dataChannel of this.#dataChannels) {
          if (!dataChannel || dataChannel.readyState === 'open') {
            continue;
          }
          this.#remoteConnection._connectRemoteDataChannelInternal(dataChannel);
        }
      }
      _connectRemoteDataChannelInternal(
        remote: MockRTCDataChannel
      ): MockRTCDataChannel {
        const dataChannel = new MockRTCDataChannel(remote.id, remote.label);
        this.#dataChannels[remote.id] = dataChannel;
        dataChannel._setRemoteInternal(remote);
        remote._setRemoteInternal(dataChannel);
        remote.dispatchInternal('open', new Event('open'));
        this.dispatchInternal(
          'datachannel',
          new MockRTCDataChannelEvent('datachannel', { channel: dataChannel })
        );
        return dataChannel;
      }
      // WebRTC connects once both sides have set their descriptions and exchanged ice candidates.
      #maybeConnect() {
        if (
          this.#remoteConnection ||
          this.#connectionState === 'connecting' ||
          this.#connectionState === 'closed'
        ) {
          return;
        }
        if (
          !this.#localDescription ||
          !this.#localDescription.sdp ||
          !this.#remoteDescription ||
          !this.#remoteDescription.sdp
        ) {
          return;
        }
        // Check for a reachable client based on ice candidates.
        for (const candidate of this.#remoteIceCandidates) {
          if (candidate.candidate) {
            const remoteClient = client.#environment.getClient(
              candidate.candidate
            );
            if (!remoteClient) continue;
            const remoteConnection = remoteClient.#listeningWebRTCConnections.get(
              this.#localDescription.sdp
            ) as MockRTCPeerConnection | undefined;
            if (!remoteConnection) continue;
            if (
              remoteConnection.connectionState === 'connecting' ||
              remoteConnection.connectionState === 'connected' ||
              remoteConnection.connectionState === 'closed'
            ) {
              continue;
            }
            // Check that the offers and answers match.
            if (
              JSON.stringify(remoteConnection.remoteDescription) ==
              JSON.stringify(this.localDescription)
            ) {
              this._setConnectingInternal();
              remoteConnection._setConnectingInternal();
              client.#environment.clock.api().setTimeout(() => {
                if (
                  this.#connectionState !== 'connecting' ||
                  remoteConnection.connectionState !== 'connecting'
                ) {
                  return;
                }
                const isMediaOnly =
                  !this._hasDataChannelsInternal() &&
                  !remoteConnection._hasDataChannelsInternal();
                const pcKind = isMediaOnly ? 'media' : 'data';
                if (
                  client.#environment.isWebRtcBlocked(
                    client,
                    remoteClient,
                    pcKind
                  )
                ) {
                  const localTurnUrl = this._getConfiguredTurnUrlInternal();
                  const remoteTurnUrl =
                    remoteConnection._getConfiguredTurnUrlInternal();
                  if (!localTurnUrl && !remoteTurnUrl) {
                    this._setFailedInternal();
                    remoteConnection._setFailedInternal();
                    return;
                  }
                  this.connectInternal(remoteConnection, remoteClient, {
                    usedTurn: Boolean(localTurnUrl),
                    turnUrl: localTurnUrl,
                    remoteUsedTurn: Boolean(remoteTurnUrl),
                  });
                  remoteConnection.connectInternal(this, client, {
                    usedTurn: Boolean(remoteTurnUrl),
                    turnUrl: remoteTurnUrl,
                    remoteUsedTurn: Boolean(localTurnUrl),
                  });
                  this.dispatchInternal(
                    'connectionstatechange',
                    new Event('connectionstatechange')
                  );
                  remoteConnection.dispatchInternal(
                    'connectionstatechange',
                    new Event('connectionstatechange')
                  );
                  this._connectAllDataChannels();
                  remoteConnection._connectAllDataChannels();
                  this._connectAllTracks();
                  remoteConnection._connectAllTracks();
                  return;
                }
                this.connectInternal(remoteConnection, remoteClient);
                remoteConnection.connectInternal(this, client);
                this.dispatchInternal(
                  'connectionstatechange',
                  new Event('connectionstatechange')
                );
                remoteConnection.dispatchInternal(
                  'connectionstatechange',
                  new Event('connectionstatechange')
                );
                this._connectAllDataChannels();
                remoteConnection._connectAllDataChannels();
                this._connectAllTracks();
                remoteConnection._connectAllTracks();
              }, client.latencyTo(remoteClient));
              return;
            }
          }
        }
      }
    }
    class MockRTCDataChannel extends EventSource<WebSocketEvents> implements RTCDataChannelInterface {
      #id: number;
      #label: string;
      #readyState: 'connecting' | 'open' | 'closing' | 'closed' = 'connecting';
      #options: RTCDataChannelInit = {};
      #remote: MockRTCDataChannel | null = null;

      constructor(id: number, label: string, options: RTCDataChannelInit = {}) {
        super();
        this.#id = id;
        this.#label = label;
        this.#options = {...this.#options, ...options};
      }

      get id(): number {
        return this.#id;
      }

      get label(): string {
        return this.#label;
      }

      get readyState(): 'connecting' | 'open' | 'closing' | 'closed' {
        return this.#readyState;
      }

      send(data: string | Buffer) : void {
        if (!this.#remote) {
          throw new Error('DataChannel not connected');
        }
        const remote = this.#remote;
        client.#environment.clock.api().setTimeout(() => {
          if (remote.readyState !== 'open')
            return;
          remote.dispatchInternal('message', new MessageEvent('message', {data}));
        }, client.latencyTo(remote._clientInternal));
      }

      close(): void {
        if (!this.#remote)
          return;
        const remote = this.#remote;
        const remoteClient = remote._clientInternal;
        if (remote.readyState == 'connecting' || remote.readyState == 'open') {
          // If the other side is not yet closing, we need to notify and wait.
          this.#readyState = 'closing';
        } else {
          // If the other side is already closing or closed, we can just close immediately.
          this.#remote = null;
          this.#readyState = 'closed';
          this.dispatchInternal('close', new Event('close'));
        }

        // Notify the other side after latency.
        if (remote.readyState != 'closed') {
          client.#environment.clock.api().setTimeout(() => {
            if (remote.readyState == 'closed')
              return;
            remote.close();
          }, client.latencyTo(remoteClient));
        }
      }

      get _clientInternal() {
        return client;
      }

      _setRemoteInternal(remote: MockRTCDataChannel): void {
        this.#readyState = 'open';
        this.#remote = remote;
      }
    };

    this.WebSocketServer = MockWebSocketServer;
    this.WebSocket = MockWebSocket as new (address: string) => WebSocketInterface;
    this.RTCPeerConnection = MockRTCPeerConnection;
  }

  listen(port: number, server: MockServer) {
    this.#listeners.set(port, server);
  }
  _dropWebRTCConnectionsTo(
    other: MockClient,
    state: 'failed' | 'disconnected',
    kind: 'all' | 'data' | 'media'
  ): number {
    let count = 0;
    for (const entry of Array.from(this.#activeWebRTCConnections)) {
      if (entry.remoteClient() !== other) continue;
      if (kind === 'data' && entry.isMediaOnly()) continue;
      if (kind === 'media' && !entry.isMediaOnly()) continue;
      entry.drop(state);
      count++;
    }
    return count;
  }

  addMockMediaBytesSent(bytes: number, target?: MockClient): number {
    let count = 0;
    for (const entry of this.#activeWebRTCConnections) {
      if (!entry.isMediaOnly()) continue;
      if (target && entry.remoteClient() !== target) continue;
      entry.addMediaBytesSent(bytes);
      count++;
    }
    return count;
  }

  unlisten(port: number, server: MockServer) {
    if (this.#listeners.get(port) == server)
      this.#listeners.delete(port);
  }

  connect(port: number): MockServer {
    const server = this.#listeners.get(port);
    if (!server)
      throw new Error(`No server listening on port ${port} for client ${this.#options.address}`);
    return server;
  }

  createServer = (callback: ServerCallback) => {
    return new MockServer(this, callback);
  }

  WebSocketServer: new (options: { server: MockServer }) => WebSocketServerInterface;
  WebSocket: new (
    address: string | URL,
    protocols?: string | string[]
  ) => WebSocketInterface;
  RTCPeerConnection: new (
    configuration?: RTCConfiguration
  ) => RTCPeerConnectionInterface;

  setLatencyTo(client: MockClient, latencyMs: number): void {
    this.#latency.set(client, latencyMs);
  }

  latencyTo(client: MockClient): number {
    return this.#latency.get(client) ??
        // Each direction assumes half of the client's latency to the internet,
        // and half to the other client.
        (this.#options.latency * 0.5 + client.#options.latency * 0.5);
  }

  async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    let url: URL;
    let method = 'GET';
    const headers: Headers = new Headers();
    let body: BodyInit | null = null;

    if (input instanceof URL || typeof input === 'string') {
        url = new URL(input.toString());
    } else if (input instanceof Request) {
        url = new URL(input.url);
        method = input.method;
        input.headers.forEach((value, key) => {
            headers.set(key, value);
        });
        body = await input.blob(); // Or input.text(), input.arrayBuffer() depending on needs
    } else {
        throw new TypeError('Invalid input type for fetch');
    }

    if (init) {
        if (init.method) {
            method = init.method;
        }
        if (init.headers) {
            const initHeaders = new Headers(init.headers);
            initHeaders.forEach((value, key) => {
                headers.set(key, value);
            });
        }
        if (init.body) {
            body = init.body;
        }
    }

    const mockReq = new Readable() as IncomingMessage;
    mockReq.method = method;
    mockReq.url = url.pathname + url.search; // Just path and query, not full URL
    mockReq.headers = {'x-real-ip': this.#options.ip};
    if (this.#cookies[url.hostname]) {
      const cookieHeader = Object.entries(this.#cookies[url.hostname]).map(([name, value]) => `${name}=${value}`).join('; ');
      mockReq.headers['cookie'] = cookieHeader;
    }
    headers.forEach((value, key) => {
        mockReq.headers[key] = value;
    });

    // Simulate request body if present
    if (body !== null) {
      if (typeof body === 'string') {
          mockReq.push(body);
      } else if (body instanceof Buffer) {
          mockReq.push(body);
      } else if (body instanceof ArrayBuffer) {
          mockReq.push(Buffer.from(body));
      } else if (body instanceof Blob) {
          const arrayBuffer = await body.arrayBuffer();
          mockReq.push(Buffer.from(arrayBuffer));
      } else if (body instanceof ReadableStream) {
          const reader = body.getReader();
          while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              mockReq.push(value);
          }
      } else if (body instanceof FormData) {
       const response = new Response(body);
       const formData = await response.text();
       mockReq.headers['content-type'] = response.headers.get('Content-Type') || '';
       mockReq.headers['content-length'] = formData.length.toString();
       mockReq.push(formData);
      }
    }
    mockReq.push(null);
    const serverClient = this.#environment.getClient(url.hostname);
    if (!serverClient) {
      throw new Error('No server for hostname ' + url.hostname);
    }
    const mockServer = serverClient.connect(parseInt(url.port || '80'));
    if (!mockServer) {
      throw new Error(`No server for hostname ${url.hostname}, port ${url.port}.`);
    }
    // Calling the requestHandler should invoke mockRes.end which will resolve the promise.
    return new Promise((resolve) => {
      const mockRes = new MockResponse((response) => {
        this.#environment.clock.api().setTimeout(() => {
          const setCookies = response.headers.getSetCookie();
          for (const cookie of setCookies) {
            const [cookiePair] = cookie.split(';').map((part) => part.trim());
            const [cookieName, cookieValue] = cookiePair.split('=');
            if (!this.#cookies[url.hostname]) {
              this.#cookies[url.hostname] = {};
            }
            this.#cookies[url.hostname][cookieName] = cookieValue;
          }
          resolve(response);
        }, serverClient.latencyTo(this));
      });
      this.#environment.clock.api().setTimeout(() => {
        mockServer.requestHandler(mockReq, mockRes);
      }, this.latencyTo(serverClient));
    });
  }
};

class MockServer implements ServerInterface {
  #client: MockClient;
  #port: number | null = null;
  #callback: ServerCallback;
  #wss: MockWebSocketServerInterface | null = null;

  constructor(client: MockClient, callback: ServerCallback) {
    this.#client = client;
    this.#callback = callback;
  }

  setWebSocketServer(wss: MockWebSocketServerInterface) {
    this.#wss = wss;
  }

  close(callback: (value?: Error) => void) {
    if (this.#port !== null)
      this.#client.unlisten(this.#port, this);
    this.#port = null;
    callback(undefined);
  }

  listen(port: number, _hostname: string, _backlog: number, callback: (value?: unknown) => void) {
    this.#port = port;
    this.#client.listen(this.#port, this);
    callback();
  }

  requestHandler(req: IncomingMessage, res: ServerResponseInterface) {
    this.#callback(req, res);
  }

  connectSocket(
    req: MockWebSocketInterface,
    client: MockClient,
    upgradeReq: IncomingMessage
  ) {
    if (!this.#wss) {
      throw new Error(`Server ${this} has no WebSocketServer associated`);
    }
    this.#wss._connect(req, client, upgradeReq);
  }
};
