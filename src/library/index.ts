import {
  bytesToBase64Url,
  importPrivateKey,
} from '../common/crypto.ts';
import {
  compareHlc,
  HybridLogicalClock,
  ServerTimeSync,
  type HlcTimestamp,
} from '../common/hlc.ts';
import {
  defaultClockAPI,
  type ClockAPI,
  type RTCPeerConnectionInterface,
  type WebSocketInterface,
} from '../common/interfaces.ts';
import {
  PROTOCOL_VERSION,
  type BroadcasterAssignedPayload,
  type CommittedEventItem,
  type ErrorPayload,
  type EventsCommittedPayload,
  type PeerDirectoryEntry,
  type PeerLeftPayload,
  type PongPayload,
  type RelayPayload,
  type RoomJoinedPayload,
  type SignalPayload,
  type SnapshotCommittedPayload,
  type WelcomePayload,
  type WireMessage,
} from '../common/protocol.ts';
import type {
  AuthScope,
  AuthTokenResponse,
  PersistenceMode,
  RoomSummary,
  RoomVisibility,
  UserPublicKey,
} from '../common/types.ts';
import { computePartialMeshNeighbors, PeerMesh } from './mesh.ts';
import {
  SharedState,
  State,
  type SerializedSharedState,
  type StateSchema,
} from './sync.ts';

export {
  State,
  SharedState,
  ServerTimeSync,
  HybridLogicalClock,
  compareHlc,
  PeerMesh,
  computePartialMeshNeighbors,
};
export type {
  HlcTimestamp,
  StateSchema,
  SerializedSharedState,
  AuthTokenResponse,
  RoomSummary,
  RoomVisibility,
  PersistenceMode,
};

export interface LobbyClientConfig {
  serverUrl: string;
  fetch?: typeof fetch;
  WebSocket?: new (
    url: string,
    protocols?: string | string[]
  ) => WebSocketInterface;
  RTCPeerConnection?: new () => RTCPeerConnectionInterface;
  clock?: ClockAPI;
  crypto?: Crypto;
  snapshotIntervalMs?: number;
  snapshotEventThreshold?: number;
  autoSnapshotTimer?: boolean;
  broadcasterOnlyWs?: boolean;
  partialMeshThreshold?: number;
  partialMeshDegree?: number;
}

export interface CreateRoomOptions {
  name: string;
  description?: string;
  visibility?: RoomVisibility;
  persistenceMode?: PersistenceMode;
  url?: string;
  code?: string;
}

export interface JoinRoomOptions {
  roomId?: number;
  code?: string;
}

export interface AuthorizeUrlOptions {
  redirectUri: string;
  scopes: AuthScope[];
  baseUrl?: string;
  state?: string;
  mode?: 'redirect' | 'popup';
}

export class LobbyRoom {
  #room: RoomSummary;
  #ws: WebSocketInterface | null;
  #wsBaseUrl: string;
  #token: string;
  #roomCode?: string;
  #WebSocketCtor: new (
    url: string,
    protocols?: string | string[]
  ) => WebSocketInterface;
  #clientId: string;
  #userId: number;
  #kid: string;
  #privateKey: CryptoKey;
  #localPublicKeys: UserPublicKey[];
  #clock: ClockAPI;
  #crypto: Crypto;
  #timeSync: ServerTimeSync;
  #hlc: HybridLogicalClock;
  #mesh: PeerMesh;

  #broadcasterClientId: string | null;
  #epoch: number;
  #initialSnapshot: RoomJoinedPayload['snapshot'];
  #initialEvents: RoomJoinedPayload['events'];
  #snapshotIntervalMs: number;
  #snapshotEventThreshold: number;
  #autoSnapshotTimer: boolean;
  #broadcasterOnlyWs: boolean;
  #detached: boolean = false;
  #reconnecting: boolean = false;

  #reqCounter: number = 0;
  #pendingRequests: Map<
    string,
    { resolve: (msg: WireMessage) => void; reject: (err: Error) => void }
  > = new Map();
  #state: SharedState<StateSchema> | null = null;
  #broadcasterListeners: Set<
    (broadcasterClientId: string | null, epoch: number) => void
  > = new Set();
  #left: boolean = false;

  constructor(params: {
    ws: WebSocketInterface;
    wsBaseUrl: string;
    token: string;
    roomCode?: string;
    WebSocket: new (
      url: string,
      protocols?: string | string[]
    ) => WebSocketInterface;
    welcome: WelcomePayload;
    joined: RoomJoinedPayload;
    kid: string;
    privateKey: CryptoKey;
    clock: ClockAPI;
    crypto: Crypto;
    timeSync: ServerTimeSync;
    RTCPeerConnection: new () => RTCPeerConnectionInterface;
    snapshotIntervalMs: number;
    snapshotEventThreshold: number;
    autoSnapshotTimer: boolean;
    broadcasterOnlyWs: boolean;
    partialMeshThreshold?: number;
    partialMeshDegree?: number;
  }) {
    this.#ws = params.ws;
    this.#wsBaseUrl = params.wsBaseUrl;
    this.#token = params.token;
    this.#roomCode = params.roomCode;
    this.#WebSocketCtor = params.WebSocket;
    this.#room = params.joined.room;
    this.#clientId = params.welcome.clientId;
    this.#userId = params.welcome.userId;
    this.#kid = params.kid;
    this.#privateKey = params.privateKey;
    this.#clock = params.clock;
    this.#crypto = params.crypto;
    this.#timeSync = params.timeSync;
    this.#hlc = new HybridLogicalClock(this.#clientId, this.#timeSync);
    this.#broadcasterClientId = params.joined.broadcasterClientId;
    this.#epoch = params.joined.epoch;
    this.#initialSnapshot = params.joined.snapshot;
    this.#initialEvents = params.joined.events;
    this.#snapshotIntervalMs = params.snapshotIntervalMs;
    this.#snapshotEventThreshold = params.snapshotEventThreshold;
    this.#autoSnapshotTimer = params.autoSnapshotTimer;
    this.#broadcasterOnlyWs = params.broadcasterOnlyWs;

    const selfEntry = params.joined.peers.find(
      (p) => p.clientId === this.#clientId
    );
    this.#localPublicKeys = selfEntry?.publicKeys ?? [];

    this.#mesh = new PeerMesh({
      roomId: this.#room.id,
      localClientId: this.#clientId,
      localUserId: this.#userId,
      localKid: this.#kid,
      localPrivateKey: this.#privateKey,
      RTCPeerConnection: params.RTCPeerConnection,
      crypto: this.#crypto,
      partialMeshThreshold: params.partialMeshThreshold,
      partialMeshDegree: params.partialMeshDegree,
      sendSignal: (type, targetClientId, data) => {
        this.#sendWs<SignalPayload>({
          v: PROTOCOL_VERSION,
          type,
          roomId: this.#room.id,
          payload: { targetClientId, data },
        });
      },
      sendRelay: (targetClientId, channel, data) => {
        this.#sendWs<RelayPayload>({
          v: PROTOCOL_VERSION,
          type: 'signal.relay',
          roomId: this.#room.id,
          payload: { targetClientId, channel, data },
        });
      },
    });

    this.#attachWsListeners(this.#ws);

    this.#mesh.onPeerDisconnected((disconnectedClientId) => {
      if (
        !this.#left &&
        this.#detached &&
        disconnectedClientId === this.#broadcasterClientId
      ) {
        void this.#reconnectForFailover();
      }
    });

    for (const peer of params.joined.peers) {
      this.#mesh.addPeer(peer);
    }
  }

  #attachWsListeners(ws: WebSocketInterface): void {
    ws.addEventListener('message', (event) => {
      this.#handleWsMessage(event.data as string);
    });
  }

  get room(): RoomSummary {
    return this.#room;
  }

  get clientId(): string {
    return this.#clientId;
  }

  get userId(): number {
    return this.#userId;
  }

  get broadcasterClientId(): string | null {
    return this.#broadcasterClientId;
  }

  get isBroadcaster(): boolean {
    return this.#broadcasterClientId === this.#clientId;
  }

  get isServerWsConnected(): boolean {
    return Boolean(this.#ws && this.#ws.readyState === 1);
  }

  get epoch(): number {
    return this.#epoch;
  }

  get mesh(): PeerMesh {
    return this.#mesh;
  }

  get timeSync(): ServerTimeSync {
    return this.#timeSync;
  }

  onBroadcasterChange(
    listener: (broadcasterClientId: string | null, epoch: number) => void
  ): () => void {
    this.#broadcasterListeners.add(listener);
    return () => this.#broadcasterListeners.delete(listener);
  }

  /**
   * Detaches this non-broadcaster peer's WebSocket connection to the lobby server
   * while remaining active in the peer-to-peer WebRTC mesh. Automatically reconnects
   * if the current broadcaster disconnects.
   */
  detachServerWs(): void {
    if (this.#left || this.isBroadcaster || !this.#ws || this.#detached) {
      return;
    }
    this.#detached = true;
    const ws = this.#ws;
    this.#ws = null;
    if (ws.readyState === 1) {
      ws.send(
        JSON.stringify({
          v: PROTOCOL_VERSION,
          type: 'room.detach',
          roomId: this.#room.id,
        })
      );
      ws.close(1000, 'Detached to P2P mesh');
    }
  }

  async #reconnectForFailover(): Promise<void> {
    if (this.#left || this.#reconnecting || !this.#detached) {
      return;
    }
    this.#reconnecting = true;
    try {
      const wsUrl = `${this.#wsBaseUrl}/ws?v=${PROTOCOL_VERSION}&token=${encodeURIComponent(this.#token)}&clientId=${encodeURIComponent(this.#clientId)}`;
      const ws = new this.#WebSocketCtor(wsUrl);

      await new Promise<WelcomePayload>((resolve, reject) => {
        const onMessage = (event: MessageEvent) => {
          const msg = JSON.parse(event.data as string) as WireMessage;
          if (msg.type === 'welcome') {
            ws.removeEventListener('message', onMessage);
            ws.removeEventListener('close', onClose);
            resolve(msg.payload as WelcomePayload);
          }
        };
        const onClose = (event: { code?: number; reason?: string }) => {
          ws.removeEventListener('message', onMessage);
          reject(
            new Error(
              `Reconnect failed (code=${event.code}, reason=${event.reason})`
            )
          );
        };
        ws.addEventListener('message', onMessage);
        ws.addEventListener('close', onClose, { once: true });
      });

      const joined = await new Promise<RoomJoinedPayload>((resolve, reject) => {
        const onMessage = (event: MessageEvent) => {
          const msg = JSON.parse(event.data as string) as WireMessage;
          if (msg.id !== 'failover-join') return;
          ws.removeEventListener('message', onMessage);
          ws.removeEventListener('close', onClose);
          if (msg.type === 'error') {
            const err = msg.payload as ErrorPayload;
            reject(
              new Error(`Failover rejoin failed (${err.code}): ${err.message}`)
            );
            return;
          }
          resolve(msg.payload as RoomJoinedPayload);
        };
        const onClose = () => {
          ws.removeEventListener('message', onMessage);
          reject(new Error('WebSocket closed during failover rejoin'));
        };
        ws.addEventListener('message', onMessage);
        ws.addEventListener('close', onClose, { once: true });
        ws.send(
          JSON.stringify({
            v: PROTOCOL_VERSION,
            type: 'room.join',
            id: 'failover-join',
            roomId: this.#room.id,
            payload: this.#roomCode ? { code: this.#roomCode } : {},
          })
        );
      });

      if (this.#left) {
        ws.close(1000, 'Left room');
        return;
      }

      this.#ws = ws;
      this.#detached = false;
      this.#attachWsListeners(ws);

      this.#broadcasterClientId = joined.broadcasterClientId;
      this.#epoch = joined.epoch;
      for (const peer of joined.peers) {
        this.#mesh.addPeer(peer);
      }
      if (this.#state) {
        this.#state.onBroadcasterChanged(this.#broadcasterClientId);
      }
      for (const listener of this.#broadcasterListeners) {
        listener(this.#broadcasterClientId, this.#epoch);
      }
    } finally {
      this.#reconnecting = false;
    }
  }

  defineState<S extends StateSchema>(schema: S): SharedState<S> {
    if (this.#state) {
      this.#state.destroy();
    }
    const state = new SharedState<S>(
      schema,
      {
        roomId: this.#room.id,
        persistenceMode: this.#room.persistence_mode,
        localClientId: this.#clientId,
        localUserId: this.#userId,
        localKid: this.#kid,
        localPrivateKey: this.#privateKey,
        localPublicKeys: this.#localPublicKeys,
        clock: this.#clock,
        crypto: this.#crypto,
        hlc: this.#hlc,
        mesh: this.#mesh,
        getBroadcasterClientId: () => this.#broadcasterClientId,
        getEpoch: () => this.#epoch,
        commitEventsToServer: (epoch, events) =>
          this.#commitEventsToServer(epoch, events),
        commitSnapshotToServer: (epoch, lastSeq, serialized, watermark) =>
          this.#commitSnapshotToServer(epoch, lastSeq, serialized, watermark),
        snapshotIntervalMs: this.#snapshotIntervalMs,
        snapshotEventThreshold: this.#snapshotEventThreshold,
        autoSnapshotTimer: this.#autoSnapshotTimer,
      },
      {
        snapshot: this.#initialSnapshot,
        events: this.#initialEvents,
      }
    );
    this.#state = state as unknown as SharedState<StateSchema>;
    return state;
  }

  async waitForMesh(targetClientIds?: string[]): Promise<void> {
    await this.#mesh.waitForPeers(targetClientIds);
    if (this.#broadcasterOnlyWs && !this.isBroadcaster) {
      if (this.#state) {
        await this.#state.ready;
      }
      this.detachServerWs();
    }
  }

  async syncTime(): Promise<{ rttMs: number; offsetMs: number }> {
    const sendTime = this.#clock.performance.now();
    const reply = await this.#sendWsRequest({
      v: PROTOCOL_VERSION,
      type: 'ping',
      payload: { clientSendTime: sendTime },
    });
    const pong = reply.payload as PongPayload;
    const receiveTime = this.#clock.performance.now();
    return this.#timeSync.applySample(
      pong.clientSendTime,
      pong.serverTime,
      receiveTime
    );
  }

  async commitSnapshot(): Promise<void> {
    if (this.#state) {
      await this.#state.commitSnapshot();
    }
  }

  async leave(): Promise<void> {
    if (this.#left) {
      return;
    }
    this.#left = true;
    if (this.#state) {
      this.#state.destroy();
      this.#state = null;
    }
    this.#mesh.close();
    if (this.#ws && this.#ws.readyState === 1) {
      this.#sendWs({
        v: PROTOCOL_VERSION,
        type: 'room.leave',
        roomId: this.#room.id,
      });
      this.#ws.close(1000, 'Left room');
    }
    this.#ws = null;
    for (const pending of this.#pendingRequests.values()) {
      pending.reject(new Error('Left room'));
    }
    this.#pendingRequests.clear();
  }

  #sendWs<T>(msg: WireMessage<T>): void {
    if (!this.#ws || this.#ws.readyState !== 1) {
      return;
    }
    this.#ws.send(JSON.stringify(msg));
  }

  #sendWsRequest<T>(msg: WireMessage<T>): Promise<WireMessage> {
    const id = `r-${++this.#reqCounter}`;
    return new Promise<WireMessage>((resolve, reject) => {
      if (!this.#ws || this.#ws.readyState !== 1) {
        reject(new Error('Server WebSocket is not connected'));
        return;
      }
      this.#pendingRequests.set(id, { resolve, reject });
      this.#sendWs({ ...msg, id });
    });
  }

  async #commitEventsToServer(
    epoch: number,
    events: CommittedEventItem[]
  ): Promise<{ epoch: number; lastSeq: number }> {
    const reply = await this.#sendWsRequest({
      v: PROTOCOL_VERSION,
      type: 'events.commit',
      roomId: this.#room.id,
      payload: { epoch, events },
    });
    const payload = reply.payload as EventsCommittedPayload;
    return { epoch: payload.epoch, lastSeq: payload.lastSeq };
  }

  async #commitSnapshotToServer(
    epoch: number,
    lastSeq: number,
    state: SerializedSharedState,
    hlcWatermark: HlcTimestamp
  ): Promise<{ epoch: number; lastSeq: number }> {
    const reply = await this.#sendWsRequest({
      v: PROTOCOL_VERSION,
      type: 'snapshot.commit',
      roomId: this.#room.id,
      payload: { epoch, lastSeq, state, hlcWatermark },
    });
    const payload = reply.payload as SnapshotCommittedPayload;
    return { epoch: payload.epoch, lastSeq: payload.lastSeq };
  }

  #handleWsMessage(raw: string): void {
    let msg: WireMessage;
    try {
      msg = JSON.parse(raw) as WireMessage;
    } catch {
      return;
    }

    if (msg.id && this.#pendingRequests.has(msg.id)) {
      const pending = this.#pendingRequests.get(msg.id)!;
      this.#pendingRequests.delete(msg.id);
      if (msg.type === 'error') {
        const err = msg.payload as ErrorPayload;
        pending.reject(new Error(`Server error ${err.code}: ${err.message}`));
      } else {
        pending.resolve(msg);
      }
      return;
    }

    if (msg.roomId !== undefined && msg.roomId !== this.#room.id) {
      return;
    }

    switch (msg.type) {
      case 'room.peer_joined': {
        this.#mesh.addPeer(msg.payload as PeerDirectoryEntry);
        return;
      }
      case 'room.peer_left': {
        const left = msg.payload as PeerLeftPayload;
        this.#mesh.removePeer(left.clientId);
        return;
      }
      case 'signal.offer':
      case 'signal.answer':
      case 'signal.ice': {
        const sig = msg.payload as SignalPayload;
        if (sig.fromClientId) {
          void this.#mesh.handleSignal(msg.type, sig.fromClientId, sig.data);
        }
        return;
      }
      case 'signal.relay': {
        const relay = msg.payload as RelayPayload;
        if (relay.fromClientId) {
          this.#mesh.handleRelayMessage(
            relay.fromClientId,
            relay.channel,
            relay.data
          );
        }
        return;
      }
      case 'broadcaster.assigned': {
        const assigned = msg.payload as BroadcasterAssignedPayload;
        this.#broadcasterClientId = assigned.broadcasterClientId;
        this.#epoch = assigned.epoch;
        if (this.#state) {
          this.#state.onBroadcasterChanged(this.#broadcasterClientId);
        }
        for (const listener of this.#broadcasterListeners) {
          listener(this.#broadcasterClientId, this.#epoch);
        }
        return;
      }
    }
  }
}

export class LobbyClient {
  #serverUrl: string;
  #fetch: typeof fetch;
  #WebSocket: new (
    url: string,
    protocols?: string | string[]
  ) => WebSocketInterface;
  #RTCPeerConnection: new () => RTCPeerConnectionInterface;
  #clock: ClockAPI;
  #crypto: Crypto;
  #timeSync: ServerTimeSync;
  #snapshotIntervalMs: number;
  #snapshotEventThreshold: number;
  #autoSnapshotTimer: boolean;
  #broadcasterOnlyWs: boolean;
  #partialMeshThreshold?: number;
  #partialMeshDegree?: number;

  #session: AuthTokenResponse | null = null;
  #privateKey: CryptoKey | null = null;

  constructor(config: LobbyClientConfig) {
    this.#serverUrl = config.serverUrl.replace(/\/$/, '');
    this.#fetch = config.fetch || globalThis.fetch.bind(globalThis);
    this.#WebSocket =
      config.WebSocket ||
      (globalThis.WebSocket as unknown as new (
        url: string,
        protocols?: string | string[]
      ) => WebSocketInterface);
    this.#RTCPeerConnection =
      config.RTCPeerConnection ||
      (globalThis.RTCPeerConnection as unknown as new () => RTCPeerConnectionInterface);
    this.#clock = config.clock || defaultClockAPI;
    this.#crypto = config.crypto || globalThis.crypto;
    this.#timeSync = new ServerTimeSync(this.#clock);
    this.#snapshotIntervalMs = config.snapshotIntervalMs ?? 30_000;
    this.#snapshotEventThreshold = config.snapshotEventThreshold ?? 25;
    this.#autoSnapshotTimer = config.autoSnapshotTimer ?? false;
    this.#broadcasterOnlyWs = config.broadcasterOnlyWs ?? false;
    this.#partialMeshThreshold = config.partialMeshThreshold;
    this.#partialMeshDegree = config.partialMeshDegree;
  }

  get session(): AuthTokenResponse | null {
    return this.#session;
  }

  get timeSync(): ServerTimeSync {
    return this.#timeSync;
  }

  async buildAuthorizeUrl(
    options: AuthorizeUrlOptions
  ): Promise<{ url: string; codeVerifier: string; state: string }> {
    const verifierBytes = this.#crypto.getRandomValues(new Uint8Array(32));
    const codeVerifier = bytesToBase64Url(verifierBytes);
    const digest = await this.#crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(codeVerifier)
    );
    const codeChallenge = bytesToBase64Url(new Uint8Array(digest));
    const state =
      options.state ||
      bytesToBase64Url(this.#crypto.getRandomValues(new Uint8Array(16)));

    const params = new URLSearchParams({
      redirect_uri: options.redirectUri,
      scope: options.scopes.join(' '),
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      mode: options.mode || 'redirect',
    });
    if (options.baseUrl) {
      params.set('base_url', options.baseUrl);
    }

    return {
      url: `${this.#serverUrl}/#authorize?${params.toString()}`,
      codeVerifier,
      state,
    };
  }

  async setSession(auth: AuthTokenResponse): Promise<void> {
    this.#session = auth;
    this.#timeSync.seed(auth.serverTime);
    if (auth.key) {
      this.#privateKey = await importPrivateKey(
        auth.key.privateKeyJwk,
        this.#crypto.subtle
      );
    } else {
      this.#privateKey = null;
    }
  }

  async exchangeAuthCode(params: {
    code: string;
    redirectUri: string;
    codeVerifier?: string;
  }): Promise<AuthTokenResponse> {
    const response = await this.#fetch(`${this.#serverUrl}/api/auth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: params.code,
        redirect_uri: params.redirectUri,
        ...(params.codeVerifier ? { code_verifier: params.codeVerifier } : {}),
      }),
    });
    if (!response.ok) {
      const err = (await response.json().catch(() => ({}))) as {
        message?: string;
      };
      throw new Error(
        err.message || `Auth token exchange failed (${response.status})`
      );
    }
    const auth = (await response.json()) as AuthTokenResponse;
    await this.setSession(auth);
    return auth;
  }

  #requireAuth(): { session: AuthTokenResponse; privateKey: CryptoKey } {
    if (!this.#session || !this.#session.key || !this.#privateKey) {
      throw new Error('LobbyClient is not authenticated with a signing key');
    }
    return { session: this.#session, privateKey: this.#privateKey };
  }

  async listRooms(): Promise<RoomSummary[]> {
    const { session } = this.#requireAuth();
    const response = await this.#fetch(`${this.#serverUrl}/api/rooms`, {
      headers: { Authorization: `Bearer ${session.token}` },
    });
    if (!response.ok) {
      throw new Error(`Failed to list rooms (${response.status})`);
    }
    const body = (await response.json()) as { rooms: RoomSummary[] };
    return body.rooms;
  }

  async createRoom(options: CreateRoomOptions): Promise<RoomSummary> {
    const { session } = this.#requireAuth();
    const response = await this.#fetch(`${this.#serverUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: options.name,
        description: options.description,
        visibility: options.visibility,
        persistence_mode: options.persistenceMode,
        url: options.url,
        code: options.code,
      }),
    });
    if (!response.ok) {
      const err = (await response.json().catch(() => ({}))) as {
        message?: string;
      };
      throw new Error(err.message || `Failed to create room (${response.status})`);
    }
    const body = (await response.json()) as { room: RoomSummary };
    return body.room;
  }

  async joinRoom(options: JoinRoomOptions): Promise<LobbyRoom> {
    const { session, privateKey } = this.#requireAuth();

    let roomId = options.roomId;
    if (roomId === undefined && options.code) {
      const resp = await this.#fetch(
        `${this.#serverUrl}/api/rooms/join-by-code`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${session.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ code: options.code }),
        }
      );
      if (!resp.ok) {
        const err = (await resp.json().catch(() => ({}))) as {
          message?: string;
        };
        throw new Error(
          err.message || `Failed to join room by code (${resp.status})`
        );
      }
      const data = (await resp.json()) as { room: RoomSummary };
      roomId = data.room.id;
    }

    if (roomId === undefined) {
      throw new Error('joinRoom requires either roomId or code');
    }

    const wsUrl = `${this.#serverUrl.replace(/^http/, 'ws')}/ws?v=${PROTOCOL_VERSION}&token=${encodeURIComponent(session.token)}`;
    const ws = new this.#WebSocket(wsUrl);

    const welcome = await new Promise<WelcomePayload>((resolve, reject) => {
      const onMessage = (event: MessageEvent) => {
        const msg = JSON.parse(event.data as string) as WireMessage;
        if (msg.type === 'welcome') {
          ws.removeEventListener('message', onMessage);
          ws.removeEventListener('close', onClose);
          resolve(msg.payload as WelcomePayload);
        }
      };
      const onClose = (event: { code?: number; reason?: string }) => {
        ws.removeEventListener('message', onMessage);
        reject(
          new Error(
            `WebSocket closed before welcome (code=${event.code}, reason=${event.reason})`
          )
        );
      };
      ws.addEventListener('message', onMessage);
      ws.addEventListener('close', onClose, { once: true });
    });

    this.#timeSync.seed(welcome.serverTime);

    // Perform an initial RTT-compensated time sync before joining the room.
    const pingSendTime = this.#clock.performance.now();
    const pong = await new Promise<PongPayload>((resolve, reject) => {
      const onMessage = (event: MessageEvent) => {
        const msg = JSON.parse(event.data as string) as WireMessage;
        if (msg.type === 'pong' && msg.id === 'init-ping') {
          ws.removeEventListener('message', onMessage);
          ws.removeEventListener('close', onClose);
          resolve(msg.payload as PongPayload);
        }
      };
      const onClose = () => {
        ws.removeEventListener('message', onMessage);
        reject(new Error('WebSocket closed during time sync'));
      };
      ws.addEventListener('message', onMessage);
      ws.addEventListener('close', onClose, { once: true });
      ws.send(
        JSON.stringify({
          v: PROTOCOL_VERSION,
          type: 'ping',
          id: 'init-ping',
          payload: { clientSendTime: pingSendTime },
        })
      );
    });
    this.#timeSync.applySample(
      pong.clientSendTime,
      pong.serverTime,
      this.#clock.performance.now()
    );

    // Join the room over signaling WebSocket.
    const joined = await new Promise<RoomJoinedPayload>((resolve, reject) => {
      const onMessage = (event: MessageEvent) => {
        const msg = JSON.parse(event.data as string) as WireMessage;
        if (msg.id !== 'init-join') return;
        ws.removeEventListener('message', onMessage);
        ws.removeEventListener('close', onClose);
        if (msg.type === 'error') {
          const err = msg.payload as ErrorPayload;
          reject(new Error(`Failed to join room (${err.code}): ${err.message}`));
          return;
        }
        resolve(msg.payload as RoomJoinedPayload);
      };
      const onClose = () => {
        ws.removeEventListener('message', onMessage);
        reject(new Error('WebSocket closed while joining room'));
      };
      ws.addEventListener('message', onMessage);
      ws.addEventListener('close', onClose, { once: true });
      ws.send(
        JSON.stringify({
          v: PROTOCOL_VERSION,
          type: 'room.join',
          id: 'init-join',
          roomId,
          payload: options.code ? { code: options.code } : {},
        })
      );
    });

    return new LobbyRoom({
      ws,
      wsBaseUrl: this.#serverUrl.replace(/^http/, 'ws'),
      token: session.token,
      roomCode: options.code,
      WebSocket: this.#WebSocket,
      welcome,
      joined,
      kid: session.key.kid,
      privateKey,
      clock: this.#clock,
      crypto: this.#crypto,
      timeSync: this.#timeSync,
      RTCPeerConnection: this.#RTCPeerConnection,
      snapshotIntervalMs: this.#snapshotIntervalMs,
      snapshotEventThreshold: this.#snapshotEventThreshold,
      autoSnapshotTimer: this.#autoSnapshotTimer,
      broadcasterOnlyWs: this.#broadcasterOnlyWs,
      partialMeshThreshold: this.#partialMeshThreshold,
      partialMeshDegree: this.#partialMeshDegree,
    });
  }
}
