import { randomBytes } from 'crypto';
import type http from 'node:http';
import {
  defaultClockAPI,
  type ClockAPI,
  type WebSocketInterface,
} from '../common/interfaces.ts';
import type {
  AdminOriginRoomsResponse,
  AdminRoomPeerEntry,
  AdminRoomStatsEntry,
  BaseUrlStatsEntry,
  BroadcasterAssignedPayload,
  BroadcasterTransferPayload,
  BroadcasterUnresponsivePayload,
  CommittedEventItem,
  ErrorPayload,
  EventsCommittedPayload,
  EventsCommitPayload,
  HealthPingPayload,
  HealthPongPayload,
  LiveStatsPoint,
  LiveStatsSnapshot,
  PeerDirectoryEntry,
  PeerLeftPayload,
  PingPayload,
  PongPayload,
  RelayPayload,
  RoomJoinedPayload,
  RoomJoinPayload,
  RoomUpdatedPayload,
  RoomUpdatePayload,
  ServerStatsPoint,
  ServerStatsSnapshot,
  SignalPayload,
  SnapshotCommittedPayload,
  SnapshotCommitPayload,
  StatsReportPayload,
  TurnCredentialsPayload,
  WelcomePayload,
  WireMessage,
} from '../common/protocol.ts';
import {
  PROTOCOL_VERSION,
  WS_CLOSE_FORBIDDEN,
  WS_CLOSE_ROOM_CLOSED,
  WS_CLOSE_UNAUTHORIZED,
  WS_CLOSE_UNSUPPORTED_VERSION,
} from '../common/protocol.ts';
import type { AvatarConfig } from '../common/avatar.ts';
import type {
  AdminOnlineRoomEntry,
  KeyAlgorithm,
  PersistenceMode,
  RoomEventType,
  RoomSummary,
  Session,
  SigningMode,
  UserPublicKey,
} from '../common/types.ts';
import { importPublicKey, verifyEnvelope } from '../common/crypto.ts';
import type { PGInterface } from './types.ts';
import type { WebSocketServerInterface } from './server.ts';
import { hasScope, type AuthenticationHandler } from './user.ts';
import type { RoomsHandler } from './rooms.ts';
import {
  recordDeletedRoomStatistics,
  type DeletedRoomStatsInfo,
} from './maintenance.ts';
import {
  generateTurnCredentials,
  hasTurnConfigured,
  type ServerTurnConfig,
} from './turn.ts';

export interface SignalingHandlerConfig {
  db: PGInterface;
  crypto: Crypto;
  authHandler: AuthenticationHandler;
  roomsHandler: RoomsHandler;
  clock?: ClockAPI;
  iceServers?: RTCIceServer[];
  turnConfig?: ServerTurnConfig;
  /** When true (and relayAllowed is true for the room's base_url), instruct clients to relay over WS immediately and upgrade to P2P once WebRTC connects. */
  relayBeforeP2p?: boolean;
  statsStreamIntervalMs?: number;
  statsRateWindowMs?: number;
  wsHeartbeatIntervalMs?: number;
  /** Minimum cooldown (ms) between non-manual broadcaster transfers (default 60000). */
  broadcasterSwitchCooldownMs?: number;
  /**
   * Grace period (ms) since server startup to wait for a room's previous
   * broadcaster to reconnect before electing another peer (default 20000).
   * Should be at least as long as the client's `reconnectMaxDelayMs` (15000).
   * Set to 0 to immediately elect the first reconnecting peer.
   */
  broadcasterReconnectGraceMs?: number;
  /**
   * Application-level idle timeout (ms) before probing a silent client with
   * JSON `health.ping` (which frozen browser tabs cannot answer). 0 disables
   * periodic idle sweeps and join-time pre-probes (default 0; production sets 90000).
   */
  appLivenessIdleMs?: number;
  /**
   * Timeout (ms) waiting for `health.pong` before evicting an unresponsive client
   * (default 5000).
   */
  appLivenessProbeTimeoutMs?: number;
  /**
   * On peer join (when `appLivenessIdleMs > 0`), proactively probe the current
   * broadcaster if it has had no application-level message for at least this
   * many milliseconds (default 5000).
   */
  appLivenessRecentThresholdMs?: number;
  /**
   * Delay (ms) after the last peer leaves a non-persisted (`p2p_only`) room
   * before automatically deleting it from PostgreSQL (default 300000 = 5 min;
   * 0 disables automatic empty cleanup).
   */
  emptyP2pRoomCleanupMs?: number;
}

interface TrafficSample {
  timeMs: number;
  messages: number;
  bytes: number;
}

interface ConnectedClient {
  clientId: string;
  socket: WebSocketInterface;
  session: Session;
  userId: number;
  username: string;
  alias: string;
  preferredColor: string | null;
  avatar: AvatarConfig | null;
  publicKeys: UserPublicKey[];
  rooms: Set<number>;
  detachedRooms: Set<number>;
  closed: boolean;
  isAlive: boolean;
  lastAppActivityAtMs: number;
  lastDbActivityTouchAtMs: number;
  pendingHealthProbe: { probeId: string; timerId: number } | null;
}

const WS_ACTIVITY_TOUCH_INTERVAL_MS = 15 * 60 * 1000;

interface HeartbeatCapableSocket extends WebSocketInterface {
  ping?: () => void;
  terminate?: () => void;
  on?: (event: string, listener: () => void) => void;
}

interface BaseUrlTrafficState {
  baseUrl: string;
  serverMessagesTotal: number;
  serverBytesTotal: number;
  serverTrafficWindow: TrafficSample[];
  relayMessagesTotal: number;
  relayBytesTotal: number;
  relayTrafficWindow: TrafficSample[];
  relayMediaBytesTotal: number;
  relayMediaTrafficWindow: TrafficSample[];
  p2pMessagesTotal: number;
  p2pBytesTotal: number;
  p2pTrafficWindow: TrafficSample[];
  mediaBytesTotal: number;
  mediaTrafficWindow: TrafficSample[];
}

interface RoomRuntimeState {
  roomId: number;
  baseUrl: string;
  persistenceMode: PersistenceMode;
  signingMode: SigningMode;
  persistenceAllowed: boolean;
  relayAllowed: boolean;
  peers: Map<string, ConnectedClient>;
  broadcasterClientId: string | null;
  expectedBroadcasterClientId: string | null;
  broadcasterGraceTimerId: number | null;
  epoch: number;
  lastSeq: number;
  reportedPeerCount: number;
  accumulatedPlayTimeMs: number;
  activeClockStartMs: number | null;
  lastBroadcasterChangeAtMs: number;
  rankedPeers: string[];
}

function requestIpFromUpgrade(req: http.IncomingMessage): string {
  return (
    (req.headers['x-real-ip'] as string) ||
    req.socket?.remoteAddress ||
    '127.0.0.1'
  );
}

function extractWsToken(req: http.IncomingMessage, url: URL): string | undefined {
  const queryToken = url.searchParams.get('token');
  if (queryToken) {
    return queryToken;
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(\S+)$/i);
    if (match) {
      return match[1];
    }
  }
  const protocols = req.headers['sec-websocket-protocol'];
  if (typeof protocols === 'string') {
    for (const part of protocols.split(',')) {
      const trimmed = part.trim();
      if (trimmed.startsWith('auth.')) {
        return trimmed.slice('auth.'.length);
      }
    }
  }
  const rawCookie = req.headers.cookie || '';
  const cookies = Object.fromEntries(
    rawCookie
      .split(';')
      .filter((c) => c.includes('='))
      .map((c) => {
        const idx = c.indexOf('=');
        return [c.slice(0, idx).trim(), c.slice(idx + 1).trim()];
      })
  );
  return cookies.sessionid;
}

const VALID_EVENT_TYPES: readonly RoomEventType[] = [
  'joined',
  'left',
  'snapshot',
  'action',
  'message',
];

export class SignalingHandler {
  #config: SignalingHandlerConfig;
  #clock: ClockAPI;
  #startedAtMs: number;
  #serverClockEpochOffsetMs: number | null = null;
  #statsStreamIntervalMs: number;
  #statsRateWindowMs: number;
  #wsHeartbeatIntervalMs: number;
  #broadcasterSwitchCooldownMs: number;
  #broadcasterReconnectGraceMs: number;
  #appLivenessIdleMs: number;
  #appLivenessProbeTimeoutMs: number;
  #appLivenessRecentThresholdMs: number;
  #emptyP2pRoomCleanupMs: number;
  #livenessTimerId: number | null = null;
  #healthProbeCounter: number = 0;
  #shuttingDown: boolean = false;
  #clients: Map<string, ConnectedClient> = new Map();
  #rooms: Map<number, RoomRuntimeState> = new Map();
  #emptyP2pRoomTimers: Map<number, number> = new Map();
  #lastKnownPlayTimeMs: Map<number, number> = new Map();
  #statsSubscribers: Set<WebSocketInterface> = new Set();
  #serverStatsSubscribers: Set<WebSocketInterface> = new Set();
  #statsTimerId: number | null = null;
  #heartbeatTimerId: number | null = null;

  #serverMessagesTotal: number = 0;
  #serverBytesTotal: number = 0;
  #serverTrafficWindow: TrafficSample[] = [];
  #relayMessagesTotal: number = 0;
  #relayBytesTotal: number = 0;
  #relayTrafficWindow: TrafficSample[] = [];
  #relayMediaBytesTotal: number = 0;
  #relayMediaTrafficWindow: TrafficSample[] = [];
  #p2pMessagesTotal: number = 0;
  #p2pBytesTotal: number = 0;
  #p2pTrafficWindow: TrafficSample[] = [];
  #mediaBytesTotal: number = 0;
  #mediaTrafficWindow: TrafficSample[] = [];
  #baseUrlStats: Map<string, BaseUrlTrafficState> = new Map();
  #roomTrafficStats: Map<number, BaseUrlTrafficState> = new Map();
  #liveHistoryBucketMs: number = 30_000;
  #liveHistoryMaxPoints: number = 60;
  #liveHistory: ServerStatsPoint[] = [];

  constructor(config: SignalingHandlerConfig) {
    this.#config = config;
    this.#clock = config.clock ?? defaultClockAPI;
    this.#startedAtMs = this.#clock.performance.now();
    this.#statsStreamIntervalMs = config.statsStreamIntervalMs ?? 5_000;
    this.#statsRateWindowMs = config.statsRateWindowMs ?? 50_000;
    this.#wsHeartbeatIntervalMs = config.wsHeartbeatIntervalMs ?? 0;
    this.#broadcasterSwitchCooldownMs =
      config.broadcasterSwitchCooldownMs ?? 60_000;
    this.#broadcasterReconnectGraceMs =
      config.broadcasterReconnectGraceMs ?? 20_000;
    this.#appLivenessIdleMs = config.appLivenessIdleMs ?? 0;
    this.#appLivenessProbeTimeoutMs = config.appLivenessProbeTimeoutMs ?? 3_000;
    this.#appLivenessRecentThresholdMs =
      config.appLivenessRecentThresholdMs ?? 5_000;
    this.#emptyP2pRoomCleanupMs = config.emptyP2pRoomCleanupMs ?? 0;
  }

  attach(wss: WebSocketServerInterface): void {
    wss.on('connection', (socket: WebSocketInterface, req?: http.IncomingMessage) => {
      void this.#handleConnection(socket, req);
    });
    if (this.#wsHeartbeatIntervalMs > 0 && this.#heartbeatTimerId === null) {
      this.#heartbeatTimerId = this.#clock.setInterval(() => {
        this.#sweepDeadSockets();
      }, this.#wsHeartbeatIntervalMs);
    }
    if (this.#appLivenessIdleMs > 0 && this.#livenessTimerId === null) {
      const sweepIntervalMs = Math.max(
        1_000,
        Math.floor(this.#appLivenessIdleMs / 3)
      );
      this.#livenessTimerId = this.#clock.setInterval(() => {
        this.#sweepIdleClients();
      }, sweepIntervalMs);
    }
  }

  #sweepIdleClients(): void {
    if (this.#shuttingDown || this.#appLivenessIdleMs <= 0) {
      return;
    }
    const now = this.#clock.performance.now();
    for (const client of Array.from(this.#clients.values())) {
      if (client.closed || client.pendingHealthProbe !== null) {
        continue;
      }
      if (now - client.lastAppActivityAtMs >= this.#appLivenessIdleMs) {
        this.#probeClientLiveness(client, 'idle-sweep');
      }
    }
  }

  #probeClientLiveness(client: ConnectedClient, reason: string): void {
    if (
      client.closed ||
      this.#shuttingDown ||
      client.pendingHealthProbe !== null ||
      this.#appLivenessProbeTimeoutMs <= 0
    ) {
      return;
    }
    const probeId = `hp-${++this.#healthProbeCounter}`;
    const timerId = this.#clock.setTimeout(() => {
      void this.#evictUnresponsiveClient(client, reason);
    }, this.#appLivenessProbeTimeoutMs);
    client.pendingHealthProbe = { probeId, timerId };
    this.#send<HealthPingPayload>(client.socket, {
      v: PROTOCOL_VERSION,
      type: 'health.ping',
      payload: { probeId },
    });
  }

  #clearPendingHealthProbe(client: ConnectedClient): void {
    if (client.pendingHealthProbe !== null) {
      this.#clock.clearTimeout(client.pendingHealthProbe.timerId);
      client.pendingHealthProbe = null;
    }
  }

  async #evictUnresponsiveClient(
    client: ConnectedClient,
    reason: string
  ): Promise<void> {
    client.pendingHealthProbe = null;
    if (client.closed || this.#shuttingDown) {
      return;
    }
    try {
      const sock = client.socket as HeartbeatCapableSocket;
      if (typeof sock.terminate === 'function') {
        sock.terminate();
      } else if (client.socket.readyState === 0 || client.socket.readyState === 1) {
        client.socket.close(4009, `Unresponsive client (${reason})`);
      }
    } catch {
      // Ignore socket close errors; proceed with immediate room eviction.
    }
    await this.#handleDisconnect(client);
  }

  #sweepDeadSockets(): void {
    for (const client of Array.from(this.#clients.values())) {
      const sock = client.socket as HeartbeatCapableSocket;
      if (typeof sock.ping !== 'function') {
        continue;
      }
      if (!client.isAlive) {
        if (typeof sock.terminate === 'function') {
          sock.terminate();
        } else {
          sock.close(4008, 'Heartbeat timeout');
        }
        continue;
      }
      client.isAlive = false;
      try {
        sock.ping();
      } catch {
        // Ignore ping errors; socket will be terminated on next sweep or close event.
      }
    }
  }

  async stop(): Promise<void> {
    this.#shuttingDown = true;
    this.#stopStatsStreamTimer();
    if (this.#heartbeatTimerId !== null) {
      this.#clock.clearInterval(this.#heartbeatTimerId);
      this.#heartbeatTimerId = null;
    }
    if (this.#livenessTimerId !== null) {
      this.#clock.clearInterval(this.#livenessTimerId);
      this.#livenessTimerId = null;
    }
    for (const timerId of this.#emptyP2pRoomTimers.values()) {
      this.#clock.clearTimeout(timerId);
    }
    this.#emptyP2pRoomTimers.clear();
    for (const client of this.#clients.values()) {
      this.#clearPendingHealthProbe(client);
    }
    const playTimeUpdates: Promise<unknown>[] = [];
    for (const roomState of this.#rooms.values()) {
      if (roomState.broadcasterGraceTimerId !== null) {
        this.#clock.clearTimeout(roomState.broadcasterGraceTimerId);
        roomState.broadcasterGraceTimerId = null;
      }
      const frozenPlayTimeMs = this.#getRoomPlayTime(roomState);
      roomState.accumulatedPlayTimeMs = frozenPlayTimeMs;
      roomState.activeClockStartMs = null;
      if (frozenPlayTimeMs > 0) {
        playTimeUpdates.push(
          this.#config.db
            .query(
              `UPDATE rooms SET play_time_ms = GREATEST(play_time_ms, $1) WHERE id = $2;`,
              [frozenPlayTimeMs, roomState.roomId]
            )
            .catch(() => {
              // Ignore DB errors during shutdown.
            })
        );
      }
    }
    for (const sub of Array.from(this.#statsSubscribers)) {
      if (sub.readyState === 1) {
        sub.close(1001, 'Server shutting down');
      }
    }
    this.#statsSubscribers.clear();
    for (const sub of Array.from(this.#serverStatsSubscribers)) {
      if (sub.readyState === 1) {
        sub.close(1001, 'Server shutting down');
      }
    }
    this.#serverStatsSubscribers.clear();
    if (playTimeUpdates.length > 0) {
      await Promise.all(playTimeUpdates);
    }
  }

  getActivePlayerCount(roomId: number): number {
    const room = this.#rooms.get(roomId);
    if (!room) {
      return 0;
    }
    return Math.max(room.peers.size, room.reportedPeerCount);
  }

  #getRoomPlayTime(roomState: RoomRuntimeState): number {
    if (roomState.activeClockStartMs !== null) {
      const elapsed = Math.max(
        0,
        this.#clock.performance.now() - roomState.activeClockStartMs
      );
      return Math.floor(roomState.accumulatedPlayTimeMs + elapsed);
    }
    return Math.floor(roomState.accumulatedPlayTimeMs);
  }

  getRoomPlayTimeMs(roomId: number): number | null {
    const room = this.#rooms.get(roomId);
    if (!room) {
      return null;
    }
    return this.#getRoomPlayTime(room);
  }

  async #issueTurnCredentialsForRoom(
    baseUrl: string | null | undefined,
    userId: number
  ): Promise<TurnCredentialsPayload | null> {
    if (!hasTurnConfigured(this.#config.turnConfig)) {
      return null;
    }
    const normalizedBaseUrl =
      baseUrl && baseUrl !== '(direct)' ? baseUrl : null;
    const approval = normalizedBaseUrl
      ? await this.#config.roomsHandler.getEffectiveApprovalLevel(
          normalizedBaseUrl
        )
      : this.#config.roomsHandler.defaultApprovalLevel;
    if (approval === 'denied') {
      return null;
    }
    const { policy: turnPolicy } = normalizedBaseUrl
      ? await this.#config.roomsHandler.getEffectiveTurnPolicy(
          normalizedBaseUrl
        )
      : { policy: this.#config.roomsHandler.defaultTurnPolicy };
    const nowMs = await this.#getServerTime();
    return generateTurnCredentials(
      this.#config.turnConfig,
      turnPolicy,
      `u${userId}`,
      nowMs
    );
  }

  /**
   * Re-evaluates `relayAllowed`, `persistenceAllowed`, and server TURN policies
   * for all currently active rooms after a `base_url_policies` change and pushes
   * updated TURN credentials and admin server stats.
   */
  async refreshRoomPolicies(): Promise<void> {
    const turnConfigured = hasTurnConfigured(this.#config.turnConfig);
    for (const roomState of this.#rooms.values()) {
      const approval =
        roomState.baseUrl && roomState.baseUrl !== '(direct)'
          ? await this.#config.roomsHandler.getEffectiveApprovalLevel(
              roomState.baseUrl
            )
          : this.#config.roomsHandler.defaultApprovalLevel;
      roomState.relayAllowed =
        approval === 'relayed' || approval === 'persisted';
      roomState.persistenceAllowed = approval === 'persisted';
      if (turnConfigured) {
        for (const peer of roomState.peers.values()) {
          if (peer.closed) continue;
          const turn = await this.#issueTurnCredentialsForRoom(
            roomState.baseUrl,
            peer.userId
          );
          this.#send<TurnCredentialsPayload>(
            peer.socket,
            {
              v: PROTOCOL_VERSION,
              type: 'turn.credentials',
              roomId: roomState.roomId,
              payload: turn ?? {
                iceServers: [],
                expiresAt: null,
                scope: { data: false, audio: false, video: false },
              },
            },
            roomState.baseUrl
          );
        }
      }
    }
    if (this.#serverStatsSubscribers.size > 0) {
      await this.#broadcastServerStatsUpdate();
    }
  }

  /**
   * Returns admin-only room-level details (live peers, broadcaster, traffic,
   * play time, and persisted storage) for all rooms belonging to `baseUrl`.
   */
  async getRoomsForBaseUrl(
    baseUrl: string,
    options?: { includeClosed?: boolean }
  ): Promise<AdminOriginRoomsResponse> {
    const includeClosed = Boolean(options?.includeClosed);
    const normalizedBaseUrl = baseUrl.trim() || '(direct)';
    const res = await this.#config.db.query<{
      id: number;
      code: string | null;
      name: string;
      description: string | null;
      url: string | null;
      base_url: string | null;
      creator_user_id: number;
      creator_alias: string | null;
      creator_username: string | null;
      visibility: string;
      persistence_mode: string;
      broadcaster_epoch: number;
      broadcaster_client_id: string | null;
      play_time_ms: string | number | null;
      stored_events: string | number | null;
      stored_bytes: string | number | null;
      created_at: Date | string;
      updated_at: Date | string;
      closed_at: Date | string | null;
    }>(
      `SELECT r.id, r.code, r.name, r.description, r.url, r.base_url,
              r.creator_user_id, u.alias AS creator_alias, u.username AS creator_username,
              r.visibility, r.persistence_mode, r.broadcaster_epoch, r.broadcaster_client_id,
              r.play_time_ms, r.stored_events, r.stored_bytes,
              r.created_at, r.updated_at, r.closed_at
       FROM rooms r
       LEFT JOIN users u ON u.id = r.creator_user_id
       WHERE COALESCE(NULLIF(r.base_url, ''), '(direct)') = $1
         AND ($2::boolean OR r.closed_at IS NULL)
       ORDER BY r.updated_at DESC, r.id DESC
       LIMIT 500;`,
      [normalizedBaseUrl, includeClosed]
    );

    const now = this.#clock.performance.now();
    const windowSec = Math.max(0.001, this.#statsRateWindowMs / 1000);

    const sumWindowBytes = (samples: TrafficSample[]): number => {
      this.#pruneWindow(samples, now);
      let bytes = 0;
      for (const s of samples) {
        bytes += s.bytes;
      }
      return bytes;
    };

    const rooms: AdminRoomStatsEntry[] = res.rows.map((row) => {
      const runtime = this.#rooms.get(row.id);
      const traffic = this.#roomTrafficStats.get(row.id);
      const peers: AdminRoomPeerEntry[] = runtime
        ? Array.from(runtime.peers.values()).map((p) => ({
            clientId: p.clientId,
            userId: p.userId,
            username: p.username,
            alias: p.alias,
            isBroadcaster: runtime.broadcasterClientId === p.clientId,
          }))
        : [];
      const activePlayers = runtime
        ? Math.max(runtime.peers.size, runtime.reportedPeerCount)
        : 0;
      const playTimeMs = runtime
        ? this.#getRoomPlayTime(runtime)
        : Number(row.play_time_ms ?? 0);

      return {
        id: row.id,
        code: row.code,
        name: row.name,
        description: row.description,
        url: row.url,
        baseUrl: row.base_url || '(direct)',
        creatorUserId: row.creator_user_id,
        creatorAlias:
          row.creator_alias || row.creator_username || `user-${row.creator_user_id}`,
        visibility: row.visibility,
        persistenceMode: row.persistence_mode,
        epoch: runtime ? runtime.epoch : row.broadcaster_epoch,
        broadcasterClientId: runtime
          ? runtime.broadcasterClientId
          : row.broadcaster_client_id,
        playTimeMs,
        activePlayers,
        connectedPeers: peers.length,
        peers,
        storedEvents: Number(row.stored_events ?? 0),
        storedBytes: Number(row.stored_bytes ?? 0),
        serverMessagesTotal: traffic?.serverMessagesTotal ?? 0,
        serverBytesTotal: traffic?.serverBytesTotal ?? 0,
        serverBytesPerSec: traffic
          ? sumWindowBytes(traffic.serverTrafficWindow) / windowSec
          : 0,
        relayMessagesTotal: traffic?.relayMessagesTotal ?? 0,
        relayBytesTotal: traffic?.relayBytesTotal ?? 0,
        relayBytesPerSec: traffic
          ? sumWindowBytes(traffic.relayTrafficWindow) / windowSec
          : 0,
        relayMediaBytesTotal: traffic?.relayMediaBytesTotal ?? 0,
        relayMediaBytesPerSec: traffic
          ? sumWindowBytes(traffic.relayMediaTrafficWindow) / windowSec
          : 0,
        p2pMessagesTotal: traffic?.p2pMessagesTotal ?? 0,
        p2pBytesTotal: traffic?.p2pBytesTotal ?? 0,
        p2pBytesPerSec: traffic
          ? sumWindowBytes(traffic.p2pTrafficWindow) / windowSec
          : 0,
        mediaBytesTotal: traffic?.mediaBytesTotal ?? 0,
        mediaBytesPerSec: traffic
          ? sumWindowBytes(traffic.mediaTrafficWindow) / windowSec
          : 0,
        createdAt:
          row.created_at instanceof Date
            ? row.created_at.toISOString()
            : String(row.created_at),
        updatedAt:
          row.updated_at instanceof Date
            ? row.updated_at.toISOString()
            : String(row.updated_at),
        closedAt:
          row.closed_at === null
            ? null
            : row.closed_at instanceof Date
              ? row.closed_at.toISOString()
              : String(row.closed_at),
      };
    });

    return {
      baseUrl: normalizedBaseUrl,
      rooms,
    };
  }

  /**
   * Evicts all currently connected peers from a room (e.g. when an admin
   * closes or deletes the room) and clears its in-memory runtime state.
   */
  evictRoom(
    roomId: number,
    reason: string = 'Room closed by admin',
    options?: { clearTraffic?: boolean }
  ): void {
    this.#cancelEmptyP2pRoomCleanup(roomId);
    const roomState = this.#rooms.get(roomId);
    if (roomState) {
      if (roomState.broadcasterGraceTimerId !== null) {
        this.#clock.clearTimeout(roomState.broadcasterGraceTimerId);
        roomState.broadcasterGraceTimerId = null;
      }
      this.#rooms.delete(roomId);
      for (const peer of Array.from(roomState.peers.values())) {
        peer.rooms.delete(roomId);
        if (peer.socket.readyState === 0 || peer.socket.readyState === 1) {
          try {
            peer.socket.close(WS_CLOSE_ROOM_CLOSED, reason);
          } catch {
            // Ignore socket close errors.
          }
        }
      }
      roomState.peers.clear();
    }
    this.#lastKnownPlayTimeMs.delete(roomId);
    if (options?.clearTraffic) {
      this.#roomTrafficStats.delete(roomId);
    }
    this.#broadcastStatsUpdate();
  }

  /**
   * Returns room IDs that currently have at least one connected signaling peer.
   */
  getActiveRoomIds(): number[] {
    const active: number[] = [];
    for (const [roomId, roomState] of this.#rooms.entries()) {
      if (roomState.peers.size > 0) {
        active.push(roomId);
      }
    }
    return active;
  }

  #cancelEmptyP2pRoomCleanup(roomId: number): void {
    const timerId = this.#emptyP2pRoomTimers.get(roomId);
    if (timerId !== undefined) {
      this.#clock.clearTimeout(timerId);
      this.#emptyP2pRoomTimers.delete(roomId);
    }
  }

  #scheduleEmptyP2pRoomCleanup(roomId: number): void {
    if (this.#emptyP2pRoomCleanupMs <= 0 || this.#shuttingDown) {
      return;
    }
    this.#cancelEmptyP2pRoomCleanup(roomId);
    const timerId = this.#clock.setTimeout(() => {
      this.#emptyP2pRoomTimers.delete(roomId);
      return this.#cleanupEmptyP2pRoom(roomId);
    }, this.#emptyP2pRoomCleanupMs);
    this.#emptyP2pRoomTimers.set(roomId, timerId);
  }

  async #cleanupEmptyP2pRoom(roomId: number): Promise<void> {
    if (this.#shuttingDown) return;
    const current = this.#rooms.get(roomId);
    if (current && current.peers.size > 0) {
      return;
    }
    try {
      const deleted = await this.#config.db.query<
        { id: number } & DeletedRoomStatsInfo
      >(
        `DELETE FROM rooms
         WHERE id = $1 AND persistence_mode = 'p2p_only'
         RETURNING
           id,
           (created_at >= date_trunc('day', now())) AS created_today,
           (updated_at >= date_trunc('day', now())) AS active_today;`,
        [roomId]
      );
      if (deleted.rows.length > 0) {
        await recordDeletedRoomStatistics(this.#config.db, deleted.rows);
        this.#rooms.delete(roomId);
        this.#lastKnownPlayTimeMs.delete(roomId);
        this.#roomTrafficStats.delete(roomId);
        this.#broadcastStatsUpdate();
      }
    } catch {
      // Ignore transient cleanup errors (maintenance sweep will retry).
    }
  }

  /**
   * Returns a snapshot of currently connected signaling WebSocket users and
   * which rooms each user is actively participating in.
   */
  getOnlineUserPresence(): Map<
    number,
    { connections: number; rooms: AdminOnlineRoomEntry[] }
  > {
    const result = new Map<
      number,
      { connections: number; rooms: AdminOnlineRoomEntry[] }
    >();
    for (const client of this.#clients.values()) {
      if (client.closed) continue;
      let entry = result.get(client.userId);
      if (!entry) {
        entry = { connections: 0, rooms: [] };
        result.set(client.userId, entry);
      }
      entry.connections += 1;
      for (const roomId of client.rooms) {
        const roomState = this.#rooms.get(roomId);
        if (!roomState) continue;
        const alreadyListed = entry.rooms.some((r) => r.roomId === roomId);
        if (!alreadyListed) {
          entry.rooms.push({
            roomId,
            baseUrl: roomState.baseUrl,
            isBroadcaster: roomState.broadcasterClientId === client.clientId,
          });
        }
      }
    }
    return result;
  }

  /**
   * Force-disconnects all active signaling WebSockets belonging to `userId`.
   */
  disconnectUser(
    userId: number,
    reason: string = 'Disconnected by admin'
  ): number {
    let closedCount = 0;
    for (const client of Array.from(this.#clients.values())) {
      if (client.userId !== userId || client.closed) continue;
      closedCount += 1;
      if (client.socket.readyState === 0 || client.socket.readyState === 1) {
        try {
          client.socket.close(WS_CLOSE_FORBIDDEN, reason);
        } catch {
          // Ignore close errors on dead socket.
        }
      }
    }
    return closedCount;
  }

  /**
   * Force-disconnects any active signaling WebSockets authenticated with `sessionId`.
   */
  disconnectSession(
    sessionId: number,
    reason: string = 'Session revoked'
  ): number {
    let closedCount = 0;
    for (const client of Array.from(this.#clients.values())) {
      if (client.session.id !== sessionId || client.closed) continue;
      closedCount += 1;
      if (client.socket.readyState === 0 || client.socket.readyState === 1) {
        try {
          client.socket.close(WS_CLOSE_UNAUTHORIZED, reason);
        } catch {
          // Ignore close errors on dead socket.
        }
      }
    }
    return closedCount;
  }

  #getOrCreateRoomTrafficStats(
    roomId: number,
    baseUrl?: string | null
  ): BaseUrlTrafficState {
    let entry = this.#roomTrafficStats.get(roomId);
    if (!entry) {
      entry = {
        baseUrl: baseUrl || '(direct)',
        serverMessagesTotal: 0,
        serverBytesTotal: 0,
        serverTrafficWindow: [],
        relayMessagesTotal: 0,
        relayBytesTotal: 0,
        relayTrafficWindow: [],
        relayMediaBytesTotal: 0,
        relayMediaTrafficWindow: [],
        p2pMessagesTotal: 0,
        p2pBytesTotal: 0,
        p2pTrafficWindow: [],
        mediaBytesTotal: 0,
        mediaTrafficWindow: [],
      };
      this.#roomTrafficStats.set(roomId, entry);
    }
    return entry;
  }

  #getOrCreateBaseUrlStats(baseUrl: string): BaseUrlTrafficState {
    const key = baseUrl || '(direct)';
    let entry = this.#baseUrlStats.get(key);
    if (!entry) {
      entry = {
        baseUrl: key,
        serverMessagesTotal: 0,
        serverBytesTotal: 0,
        serverTrafficWindow: [],
        relayMessagesTotal: 0,
        relayBytesTotal: 0,
        relayTrafficWindow: [],
        relayMediaBytesTotal: 0,
        relayMediaTrafficWindow: [],
        p2pMessagesTotal: 0,
        p2pBytesTotal: 0,
        p2pTrafficWindow: [],
        mediaBytesTotal: 0,
        mediaTrafficWindow: [],
      };
      this.#baseUrlStats.set(key, entry);
    }
    return entry;
  }

  getLiveStats(options?: { includeHistory?: boolean }): LiveStatsSnapshot {
    const now = this.#clock.performance.now();
    this.#pruneWindow(this.#serverTrafficWindow, now);
    this.#pruneWindow(this.#relayTrafficWindow, now);
    this.#pruneWindow(this.#relayMediaTrafficWindow, now);
    this.#pruneWindow(this.#p2pTrafficWindow, now);
    this.#pruneWindow(this.#mediaTrafficWindow, now);

    const windowSec = Math.max(0.001, this.#statsRateWindowMs / 1000);
    let serverWindowMsgs = 0;
    let serverWindowBytes = 0;
    for (const s of this.#serverTrafficWindow) {
      serverWindowMsgs += s.messages;
      serverWindowBytes += s.bytes;
    }

    let relayWindowMsgs = 0;
    let relayWindowBytes = 0;
    for (const s of this.#relayTrafficWindow) {
      relayWindowMsgs += s.messages;
      relayWindowBytes += s.bytes;
    }
    let relayMediaWindowBytes = 0;
    for (const s of this.#relayMediaTrafficWindow) {
      relayMediaWindowBytes += s.bytes;
    }

    let p2pWindowMsgs = 0;
    let p2pWindowBytes = 0;
    for (const s of this.#p2pTrafficWindow) {
      p2pWindowMsgs += s.messages;
      p2pWindowBytes += s.bytes;
    }

    let mediaWindowBytes = 0;
    for (const s of this.#mediaTrafficWindow) {
      mediaWindowBytes += s.bytes;
    }

    let activeGames = 0;
    let activePlayers = 0;
    for (const room of this.#rooms.values()) {
      const count = Math.max(room.peers.size, room.reportedPeerCount);
      if (count > 0) {
        activeGames += 1;
        activePlayers += count;
      }
    }

    const serverMessagesPerSec = Number((serverWindowMsgs / windowSec).toFixed(2));
    const serverBytesPerSec = Number((serverWindowBytes / windowSec).toFixed(2));
    const relayMessagesPerSec = Number((relayWindowMsgs / windowSec).toFixed(2));
    const relayBytesPerSec = Number((relayWindowBytes / windowSec).toFixed(2));
    const relayMediaBytesPerSec = Number(
      (relayMediaWindowBytes / windowSec).toFixed(2)
    );
    const p2pMessagesPerSec = Number((p2pWindowMsgs / windowSec).toFixed(2));
    const p2pBytesPerSec = Number((p2pWindowBytes / windowSec).toFixed(2));
    const mediaBytesPerSec = Number((mediaWindowBytes / windowSec).toFixed(2));
    const timestamp = Math.round(now);

    this.#upsertLiveHistoryBucket({
      bucket: Math.floor(timestamp / this.#liveHistoryBucketMs),
      timestamp,
      serverMessagesPerSec,
      serverBytesPerSec,
      relayMessagesPerSec,
      relayBytesPerSec,
      relayMediaBytesPerSec,
      p2pMessagesPerSec,
      p2pBytesPerSec,
      mediaBytesPerSec,
    });

    const snapshot: LiveStatsSnapshot = {
      timestamp,
      uptimeMs: Math.max(0, Math.round(now - this.#startedAtMs)),
      activeGames,
      activePlayers,
      connectedClients: this.#clients.size,
      serverMessagesTotal: this.#serverMessagesTotal,
      serverBytesTotal: this.#serverBytesTotal,
      serverMessagesPerSec,
      serverBytesPerSec,
      p2pMessagesTotal: this.#p2pMessagesTotal,
      p2pBytesTotal: this.#p2pBytesTotal,
      p2pMessagesPerSec,
      p2pBytesPerSec,
      mediaBytesTotal: this.#mediaBytesTotal,
      mediaBytesPerSec,
      bucketIntervalMs: this.#liveHistoryBucketMs,
    };
    if (options?.includeHistory) {
      snapshot.history = this.#liveHistory.map((p): LiveStatsPoint => ({
        bucket: p.bucket,
        timestamp: p.timestamp,
        serverMessagesPerSec: p.serverMessagesPerSec,
        serverBytesPerSec: p.serverBytesPerSec,
        p2pMessagesPerSec: p.p2pMessagesPerSec,
        p2pBytesPerSec: p.p2pBytesPerSec,
        mediaBytesPerSec: p.mediaBytesPerSec,
      }));
    }
    return snapshot;
  }

  /**
   * Returns admin-only server-specific statistics including server-relayed
   * traffic totals/rates and per-`base_url` traffic, active rooms, players, and
   * effective approval policies.
   */
  async getServerStats(options?: {
    includeHistory?: boolean;
  }): Promise<ServerStatsSnapshot> {
    const base = this.getLiveStats({ includeHistory: false });
    const { history: _unusedHistory, ...baseFields } = base;
    void _unusedHistory;
    const now = this.#clock.performance.now();
    const windowSec = Math.max(0.001, this.#statsRateWindowMs / 1000);

    let relayWindowMsgs = 0;
    let relayWindowBytes = 0;
    for (const s of this.#relayTrafficWindow) {
      relayWindowMsgs += s.messages;
      relayWindowBytes += s.bytes;
    }
    let relayMediaWindowBytes = 0;
    for (const s of this.#relayMediaTrafficWindow) {
      relayMediaWindowBytes += s.bytes;
    }

    const activeByBaseUrl = new Map<
      string,
      { activeGames: number; activePlayers: number }
    >();
    const allBaseUrls = new Set<string>(this.#baseUrlStats.keys());
    for (const room of this.#rooms.values()) {
      const key = room.baseUrl || '(direct)';
      allBaseUrls.add(key);
      const count = Math.max(room.peers.size, room.reportedPeerCount);
      if (count > 0) {
        const cur = activeByBaseUrl.get(key) ?? {
          activeGames: 0,
          activePlayers: 0,
        };
        cur.activeGames += 1;
        cur.activePlayers += count;
        activeByBaseUrl.set(key, cur);
      }
    }

    const policies = await this.#config.roomsHandler.listBaseUrlPolicies();
    const explicitPolicyUrls = new Set<string>();
    for (const policy of policies) {
      explicitPolicyUrls.add(policy.base_url);
      allBaseUrls.add(policy.base_url);
    }

    const storageRes = await this.#config.db.query<{
      base_url: string;
      stored_rooms: string | number;
      stored_events: string | number;
      stored_bytes: string | number;
    }>(
      `SELECT COALESCE(base_url, '(direct)') AS base_url,
              COUNT(*)::INTEGER AS stored_rooms,
              COALESCE(SUM(stored_events), 0)::BIGINT AS stored_events,
              COALESCE(SUM(stored_bytes), 0)::BIGINT AS stored_bytes
       FROM rooms
       GROUP BY COALESCE(base_url, '(direct)');`
    );
    const storageByBaseUrl = new Map<
      string,
      { storedRooms: number; storedEvents: number; storedBytes: number }
    >();
    let storedRoomsTotal = 0;
    let storedEventsTotal = 0;
    let storedBytesTotal = 0;
    for (const row of storageRes.rows) {
      const storedRooms = Number(row.stored_rooms ?? 0);
      const storedEvents = Number(row.stored_events ?? 0);
      const storedBytes = Number(row.stored_bytes ?? 0);
      storageByBaseUrl.set(row.base_url, {
        storedRooms,
        storedEvents,
        storedBytes,
      });
      allBaseUrls.add(row.base_url);
      storedRoomsTotal += storedRooms;
      storedEventsTotal += storedEvents;
      storedBytesTotal += storedBytes;
    }

    const byBaseUrl: BaseUrlStatsEntry[] = [];
    for (const baseUrl of allBaseUrls) {
      const traffic = this.#baseUrlStats.get(baseUrl);
      if (traffic) {
        this.#pruneWindow(traffic.serverTrafficWindow, now);
        this.#pruneWindow(traffic.relayTrafficWindow, now);
        this.#pruneWindow(traffic.relayMediaTrafficWindow, now);
        this.#pruneWindow(traffic.p2pTrafficWindow, now);
        this.#pruneWindow(traffic.mediaTrafficWindow, now);
      }
      const sum = (samples: TrafficSample[] | undefined) => {
        let messages = 0;
        let bytes = 0;
        if (samples) {
          for (const s of samples) {
            messages += s.messages;
            bytes += s.bytes;
          }
        }
        return { messages, bytes };
      };
      const srv = sum(traffic?.serverTrafficWindow);
      const rel = sum(traffic?.relayTrafficWindow);
      const relMed = sum(traffic?.relayMediaTrafficWindow);
      const p2p = sum(traffic?.p2pTrafficWindow);
      const med = sum(traffic?.mediaTrafficWindow);
      const active = activeByBaseUrl.get(baseUrl) ?? {
        activeGames: 0,
        activePlayers: 0,
      };
      const storage = storageByBaseUrl.get(baseUrl) ?? {
        storedRooms: 0,
        storedEvents: 0,
        storedBytes: 0,
      };
      const approvalLevel =
        baseUrl === '(direct)'
          ? this.#config.roomsHandler.defaultApprovalLevel
          : await this.#config.roomsHandler.getEffectiveApprovalLevel(baseUrl);
      const effectiveTurn =
        baseUrl === '(direct)'
          ? {
              policy: this.#config.roomsHandler.defaultTurnPolicy,
              isDefault: true,
            }
          : await this.#config.roomsHandler.getEffectiveTurnPolicy(baseUrl);

      byBaseUrl.push({
        baseUrl,
        approvalLevel,
        isDefaultPolicy:
          baseUrl === '(direct)' || !explicitPolicyUrls.has(baseUrl),
        turnPolicy: effectiveTurn.policy,
        isDefaultTurnPolicy:
          baseUrl === '(direct)' || effectiveTurn.isDefault,
        activeGames: active.activeGames,
        activePlayers: active.activePlayers,
        serverMessagesTotal: traffic?.serverMessagesTotal ?? 0,
        serverBytesTotal: traffic?.serverBytesTotal ?? 0,
        serverMessagesPerSec: Number((srv.messages / windowSec).toFixed(2)),
        serverBytesPerSec: Number((srv.bytes / windowSec).toFixed(2)),
        relayMessagesTotal: traffic?.relayMessagesTotal ?? 0,
        relayBytesTotal: traffic?.relayBytesTotal ?? 0,
        relayMessagesPerSec: Number((rel.messages / windowSec).toFixed(2)),
        relayBytesPerSec: Number((rel.bytes / windowSec).toFixed(2)),
        relayMediaBytesTotal: traffic?.relayMediaBytesTotal ?? 0,
        relayMediaBytesPerSec: Number((relMed.bytes / windowSec).toFixed(2)),
        p2pMessagesTotal: traffic?.p2pMessagesTotal ?? 0,
        p2pBytesTotal: traffic?.p2pBytesTotal ?? 0,
        p2pMessagesPerSec: Number((p2p.messages / windowSec).toFixed(2)),
        p2pBytesPerSec: Number((p2p.bytes / windowSec).toFixed(2)),
        mediaBytesTotal: traffic?.mediaBytesTotal ?? 0,
        mediaBytesPerSec: Number((med.bytes / windowSec).toFixed(2)),
        storedRooms: storage.storedRooms,
        storedEvents: storage.storedEvents,
        storedBytes: storage.storedBytes,
      });
    }

    byBaseUrl.sort((a, b) => {
      if (b.relayBytesTotal !== a.relayBytesTotal) {
        return b.relayBytesTotal - a.relayBytesTotal;
      }
      if (b.activePlayers !== a.activePlayers) {
        return b.activePlayers - a.activePlayers;
      }
      if (b.storedBytes !== a.storedBytes) {
        return b.storedBytes - a.storedBytes;
      }
      if (b.serverBytesTotal !== a.serverBytesTotal) {
        return b.serverBytesTotal - a.serverBytesTotal;
      }
      return a.baseUrl.localeCompare(b.baseUrl);
    });

    const snapshot: ServerStatsSnapshot = {
      ...baseFields,
      defaultApprovalLevel: this.#config.roomsHandler.defaultApprovalLevel,
      defaultTurnPolicy: this.#config.roomsHandler.defaultTurnPolicy,
      turnConfigured: hasTurnConfigured(this.#config.turnConfig),
      relayMessagesTotal: this.#relayMessagesTotal,
      relayBytesTotal: this.#relayBytesTotal,
      relayMessagesPerSec: Number((relayWindowMsgs / windowSec).toFixed(2)),
      relayBytesPerSec: Number((relayWindowBytes / windowSec).toFixed(2)),
      relayMediaBytesTotal: this.#relayMediaBytesTotal,
      relayMediaBytesPerSec: Number(
        (relayMediaWindowBytes / windowSec).toFixed(2)
      ),
      storedRoomsTotal,
      storedEventsTotal,
      storedBytesTotal,
      byBaseUrl,
    };
    if (options?.includeHistory) {
      snapshot.history = this.#liveHistory.map((p) => ({ ...p }));
    }
    return snapshot;
  }

  #upsertLiveHistoryBucket(point: ServerStatsPoint): void {
    const last = this.#liveHistory[this.#liveHistory.length - 1];
    if (last && last.bucket === point.bucket) {
      this.#liveHistory[this.#liveHistory.length - 1] = point;
      return;
    }
    this.#liveHistory.push(point);
    while (this.#liveHistory.length > this.#liveHistoryMaxPoints) {
      this.#liveHistory.shift();
    }
  }

  #recordCurrentRatesBucket(now: number): void {
    const windowSec = Math.max(0.001, this.#statsRateWindowMs / 1000);
    let serverWindowMsgs = 0;
    let serverWindowBytes = 0;
    for (const s of this.#serverTrafficWindow) {
      serverWindowMsgs += s.messages;
      serverWindowBytes += s.bytes;
    }
    let relayWindowMsgs = 0;
    let relayWindowBytes = 0;
    for (const s of this.#relayTrafficWindow) {
      relayWindowMsgs += s.messages;
      relayWindowBytes += s.bytes;
    }
    let relayMediaWindowBytes = 0;
    for (const s of this.#relayMediaTrafficWindow) {
      relayMediaWindowBytes += s.bytes;
    }
    let p2pWindowMsgs = 0;
    let p2pWindowBytes = 0;
    for (const s of this.#p2pTrafficWindow) {
      p2pWindowMsgs += s.messages;
      p2pWindowBytes += s.bytes;
    }
    let mediaWindowBytes = 0;
    for (const s of this.#mediaTrafficWindow) {
      mediaWindowBytes += s.bytes;
    }
    const timestamp = Math.round(now);
    this.#upsertLiveHistoryBucket({
      bucket: Math.floor(timestamp / this.#liveHistoryBucketMs),
      timestamp,
      serverMessagesPerSec: Number((serverWindowMsgs / windowSec).toFixed(2)),
      serverBytesPerSec: Number((serverWindowBytes / windowSec).toFixed(2)),
      relayMessagesPerSec: Number((relayWindowMsgs / windowSec).toFixed(2)),
      relayBytesPerSec: Number((relayWindowBytes / windowSec).toFixed(2)),
      relayMediaBytesPerSec: Number(
        (relayMediaWindowBytes / windowSec).toFixed(2)
      ),
      p2pMessagesPerSec: Number((p2pWindowMsgs / windowSec).toFixed(2)),
      p2pBytesPerSec: Number((p2pWindowBytes / windowSec).toFixed(2)),
      mediaBytesPerSec: Number((mediaWindowBytes / windowSec).toFixed(2)),
    });
  }

  #pruneWindow(samples: TrafficSample[], now: number): void {
    const cutoff = now - this.#statsRateWindowMs;
    while (samples.length > 0 && samples[0].timeMs < cutoff) {
      samples.shift();
    }
  }

  #recordServerTraffic(
    bytes: number,
    baseUrl?: string | null,
    roomId?: number
  ): void {
    const now = this.#clock.performance.now();
    this.#serverMessagesTotal += 1;
    this.#serverBytesTotal += bytes;
    this.#serverTrafficWindow.push({ timeMs: now, messages: 1, bytes });
    this.#pruneWindow(this.#serverTrafficWindow, now);
    this.#pruneWindow(this.#relayTrafficWindow, now);
    this.#pruneWindow(this.#relayMediaTrafficWindow, now);
    this.#pruneWindow(this.#p2pTrafficWindow, now);
    this.#pruneWindow(this.#mediaTrafficWindow, now);
    if (baseUrl) {
      const entry = this.#getOrCreateBaseUrlStats(baseUrl);
      entry.serverMessagesTotal += 1;
      entry.serverBytesTotal += bytes;
      entry.serverTrafficWindow.push({ timeMs: now, messages: 1, bytes });
      this.#pruneWindow(entry.serverTrafficWindow, now);
    }
    if (roomId !== undefined) {
      const roomEntry = this.#getOrCreateRoomTrafficStats(roomId, baseUrl);
      roomEntry.serverMessagesTotal += 1;
      roomEntry.serverBytesTotal += bytes;
      roomEntry.serverTrafficWindow.push({ timeMs: now, messages: 1, bytes });
      this.#pruneWindow(roomEntry.serverTrafficWindow, now);
    }
    this.#recordCurrentRatesBucket(now);
  }

  #recordRelayTraffic(
    bytes: number,
    baseUrl?: string | null,
    roomId?: number,
    messages: number = 1
  ): void {
    if (messages <= 0 && bytes <= 0) {
      return;
    }
    const now = this.#clock.performance.now();
    this.#relayMessagesTotal += messages;
    this.#relayBytesTotal += bytes;
    this.#relayTrafficWindow.push({ timeMs: now, messages, bytes });
    this.#pruneWindow(this.#serverTrafficWindow, now);
    this.#pruneWindow(this.#relayTrafficWindow, now);
    this.#pruneWindow(this.#relayMediaTrafficWindow, now);
    this.#pruneWindow(this.#p2pTrafficWindow, now);
    this.#pruneWindow(this.#mediaTrafficWindow, now);
    if (baseUrl) {
      const entry = this.#getOrCreateBaseUrlStats(baseUrl);
      entry.relayMessagesTotal += messages;
      entry.relayBytesTotal += bytes;
      entry.relayTrafficWindow.push({ timeMs: now, messages, bytes });
      this.#pruneWindow(entry.relayTrafficWindow, now);
    }
    if (roomId !== undefined) {
      const roomEntry = this.#getOrCreateRoomTrafficStats(roomId, baseUrl);
      roomEntry.relayMessagesTotal += messages;
      roomEntry.relayBytesTotal += bytes;
      roomEntry.relayTrafficWindow.push({ timeMs: now, messages, bytes });
      this.#pruneWindow(roomEntry.relayTrafficWindow, now);
    }
    this.#recordCurrentRatesBucket(now);
  }

  #recordRelayMediaTraffic(
    bytes: number,
    baseUrl?: string | null,
    roomId?: number
  ): void {
    if (bytes <= 0) {
      return;
    }
    const now = this.#clock.performance.now();
    this.#relayMediaBytesTotal += bytes;
    this.#relayMediaTrafficWindow.push({ timeMs: now, messages: 0, bytes });
    this.#pruneWindow(this.#serverTrafficWindow, now);
    this.#pruneWindow(this.#relayTrafficWindow, now);
    this.#pruneWindow(this.#relayMediaTrafficWindow, now);
    this.#pruneWindow(this.#p2pTrafficWindow, now);
    this.#pruneWindow(this.#mediaTrafficWindow, now);
    if (baseUrl) {
      const entry = this.#getOrCreateBaseUrlStats(baseUrl);
      entry.relayMediaBytesTotal += bytes;
      entry.relayMediaTrafficWindow.push({ timeMs: now, messages: 0, bytes });
      this.#pruneWindow(entry.relayMediaTrafficWindow, now);
    }
    if (roomId !== undefined) {
      const roomEntry = this.#getOrCreateRoomTrafficStats(roomId, baseUrl);
      roomEntry.relayMediaBytesTotal += bytes;
      roomEntry.relayMediaTrafficWindow.push({
        timeMs: now,
        messages: 0,
        bytes,
      });
      this.#pruneWindow(roomEntry.relayMediaTrafficWindow, now);
    }
    this.#recordCurrentRatesBucket(now);
  }

  #recordP2pTraffic(
    messages: number,
    bytes: number,
    mediaBytes: number = 0,
    baseUrl?: string | null,
    roomId?: number
  ): void {
    if (messages <= 0 && bytes <= 0 && mediaBytes <= 0) {
      return;
    }
    const now = this.#clock.performance.now();
    if (messages > 0 || bytes > 0) {
      this.#p2pMessagesTotal += messages;
      this.#p2pBytesTotal += bytes;
      this.#p2pTrafficWindow.push({ timeMs: now, messages, bytes });
    }
    if (mediaBytes > 0) {
      this.#mediaBytesTotal += mediaBytes;
      this.#mediaTrafficWindow.push({ timeMs: now, messages: 0, bytes: mediaBytes });
    }
    if (baseUrl) {
      const entry = this.#getOrCreateBaseUrlStats(baseUrl);
      if (messages > 0 || bytes > 0) {
        entry.p2pMessagesTotal += messages;
        entry.p2pBytesTotal += bytes;
        entry.p2pTrafficWindow.push({ timeMs: now, messages, bytes });
        this.#pruneWindow(entry.p2pTrafficWindow, now);
      }
      if (mediaBytes > 0) {
        entry.mediaBytesTotal += mediaBytes;
        entry.mediaTrafficWindow.push({
          timeMs: now,
          messages: 0,
          bytes: mediaBytes,
        });
        this.#pruneWindow(entry.mediaTrafficWindow, now);
      }
    }
    if (roomId !== undefined) {
      const roomEntry = this.#getOrCreateRoomTrafficStats(roomId, baseUrl);
      if (messages > 0 || bytes > 0) {
        roomEntry.p2pMessagesTotal += messages;
        roomEntry.p2pBytesTotal += bytes;
        roomEntry.p2pTrafficWindow.push({ timeMs: now, messages, bytes });
        this.#pruneWindow(roomEntry.p2pTrafficWindow, now);
      }
      if (mediaBytes > 0) {
        roomEntry.mediaBytesTotal += mediaBytes;
        roomEntry.mediaTrafficWindow.push({
          timeMs: now,
          messages: 0,
          bytes: mediaBytes,
        });
        this.#pruneWindow(roomEntry.mediaTrafficWindow, now);
      }
    }
    this.#pruneWindow(this.#serverTrafficWindow, now);
    this.#pruneWindow(this.#relayTrafficWindow, now);
    this.#pruneWindow(this.#relayMediaTrafficWindow, now);
    this.#pruneWindow(this.#p2pTrafficWindow, now);
    this.#pruneWindow(this.#mediaTrafficWindow, now);
    this.#recordCurrentRatesBucket(now);
  }

  #handleStatsSubscriber(socket: WebSocketInterface): void {
    this.#statsSubscribers.add(socket);
    socket.addEventListener('close', () => {
      this.#statsSubscribers.delete(socket);
      if (
        this.#statsSubscribers.size === 0 &&
        this.#serverStatsSubscribers.size === 0
      ) {
        this.#stopStatsStreamTimer();
      }
    });
    this.#sendStatsSnapshotTo(socket, this.getLiveStats({ includeHistory: true }));
    this.#ensureStatsStreamTimer();
  }

  async #handleServerStatsSubscriber(
    socket: WebSocketInterface,
    req: http.IncomingMessage | undefined,
    parsedUrl: URL
  ): Promise<void> {
    let closedEarly = false;
    socket.addEventListener('close', () => {
      closedEarly = true;
      this.#serverStatsSubscribers.delete(socket);
      if (
        this.#statsSubscribers.size === 0 &&
        this.#serverStatsSubscribers.size === 0
      ) {
        this.#stopStatsStreamTimer();
      }
    });

    const token = req ? extractWsToken(req, parsedUrl) : undefined;
    const ip = req ? requestIpFromUpgrade(req) : '127.0.0.1';
    const session = await this.#config.authHandler.getSession(ip, token);
    if (!session) {
      if (!closedEarly) {
        socket.close(WS_CLOSE_UNAUTHORIZED, 'Unauthorized');
      }
      return;
    }
    const isAdmin = await this.#config.authHandler.isAdminSession(session);
    if (!isAdmin) {
      if (!closedEarly) {
        socket.close(WS_CLOSE_FORBIDDEN, 'Forbidden: Admin access required');
      }
      return;
    }
    if (closedEarly || socket.readyState !== 1) {
      return;
    }

    this.#serverStatsSubscribers.add(socket);
    const initial = await this.getServerStats({ includeHistory: true });
    if (socket.readyState === 1) {
      this.#sendServerStatsSnapshotTo(socket, initial);
      this.#ensureStatsStreamTimer();
    }
  }

  #sendStatsSnapshotTo(
    socket: WebSocketInterface,
    snapshot: LiveStatsSnapshot
  ): void {
    if (socket.readyState !== 1) {
      return;
    }
    socket.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: 'stats.update',
        payload: snapshot,
      })
    );
  }

  #sendServerStatsSnapshotTo(
    socket: WebSocketInterface,
    snapshot: ServerStatsSnapshot
  ): void {
    if (socket.readyState !== 1) {
      return;
    }
    socket.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: 'serverstats.update',
        payload: snapshot,
      })
    );
  }

  #broadcastStatsUpdate(): void {
    if (this.#statsSubscribers.size > 0) {
      const snapshot = this.getLiveStats();
      for (const sub of Array.from(this.#statsSubscribers)) {
        if (sub.readyState !== 1) {
          this.#statsSubscribers.delete(sub);
          continue;
        }
        this.#sendStatsSnapshotTo(sub, snapshot);
      }
    }
    if (this.#serverStatsSubscribers.size > 0) {
      void this.#broadcastServerStatsUpdate();
    }
    if (
      this.#statsSubscribers.size === 0 &&
      this.#serverStatsSubscribers.size === 0
    ) {
      this.#stopStatsStreamTimer();
    }
  }

  async #broadcastServerStatsUpdate(): Promise<void> {
    if (this.#serverStatsSubscribers.size === 0) {
      return;
    }
    const snapshot = await this.getServerStats();
    for (const sub of Array.from(this.#serverStatsSubscribers)) {
      if (sub.readyState !== 1) {
        this.#serverStatsSubscribers.delete(sub);
        continue;
      }
      this.#sendServerStatsSnapshotTo(sub, snapshot);
    }
    if (
      this.#statsSubscribers.size === 0 &&
      this.#serverStatsSubscribers.size === 0
    ) {
      this.#stopStatsStreamTimer();
    }
  }

  #ensureStatsStreamTimer(): void {
    if (
      this.#statsTimerId !== null ||
      this.#statsStreamIntervalMs <= 0 ||
      (this.#statsSubscribers.size === 0 &&
        this.#serverStatsSubscribers.size === 0)
    ) {
      return;
    }
    this.#statsTimerId = this.#clock.setInterval(() => {
      this.#broadcastStatsUpdate();
    }, this.#statsStreamIntervalMs);
  }

  #stopStatsStreamTimer(): void {
    if (this.#statsTimerId !== null) {
      this.#clock.clearInterval(this.#statsTimerId);
      this.#statsTimerId = null;
    }
  }

  #send<T>(
    socket: WebSocketInterface,
    message: WireMessage<T>,
    baseUrl?: string | null
  ): void {
    if (socket.readyState !== 1) {
      return;
    }
    const raw = JSON.stringify(message);
    const resolvedBaseUrl =
      baseUrl ??
      (message.roomId !== undefined
        ? this.#rooms.get(message.roomId)?.baseUrl
        : undefined);
    this.#recordServerTraffic(
      Buffer.byteLength(raw, 'utf8'),
      resolvedBaseUrl,
      message.roomId
    );
    socket.send(raw);
  }

  #sendError(
    socket: WebSocketInterface,
    code: number,
    message: string,
    id?: string,
    roomId?: number
  ): void {
    this.#send<ErrorPayload>(socket, {
      v: PROTOCOL_VERSION,
      type: 'error',
      ...(id ? { id } : {}),
      ...(roomId !== undefined ? { roomId } : {}),
      payload: { code, message },
    });
  }

  async #getServerTime(): Promise<number> {
    if (this.#serverClockEpochOffsetMs === null) {
      const res = await this.#config.db.query<{ server_time: string }>(
        `SELECT (EXTRACT(EPOCH FROM now()) * 1000)::BIGINT AS server_time;`
      );
      this.#serverClockEpochOffsetMs =
        Number(res.rows[0].server_time) - this.#clock.performance.now();
    }
    return Math.floor(
      this.#serverClockEpochOffsetMs + this.#clock.performance.now()
    );
  }

  async #handleConnection(
    socket: WebSocketInterface,
    req?: http.IncomingMessage
  ): Promise<void> {
    const rawUrl = req?.url || '/';
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl, 'http://localhost');
    } catch {
      socket.close(WS_CLOSE_UNSUPPORTED_VERSION, 'Invalid WebSocket URL');
      return;
    }

    if (
      parsedUrl.pathname === '/ws/stats' ||
      parsedUrl.searchParams.get('stream') === 'stats'
    ) {
      this.#handleStatsSubscriber(socket);
      return;
    }

    if (
      parsedUrl.pathname === '/ws/admin/stats' ||
      parsedUrl.searchParams.get('stream') === 'adminstats'
    ) {
      await this.#handleServerStatsSubscriber(socket, req, parsedUrl);
      return;
    }

    const versionParam = parsedUrl.searchParams.get('v');
    if (versionParam !== String(PROTOCOL_VERSION)) {
      socket.close(
        WS_CLOSE_UNSUPPORTED_VERSION,
        `Unsupported protocol version: expected ${PROTOCOL_VERSION}`
      );
      return;
    }

    // Buffer messages arriving while async auth/session lookup runs.
    const bufferedMessages: (string | Buffer)[] = [];
    let connectedClient: ConnectedClient | null = null;
    let closedBeforeReady = false;

    socket.addEventListener('message', (event) => {
      const data = event.data as string | Buffer;
      if (!connectedClient) {
        bufferedMessages.push(data);
        return;
      }
      void this.#handleMessage(connectedClient, data);
    });

    socket.addEventListener('close', () => {
      if (!connectedClient) {
        closedBeforeReady = true;
        return;
      }
      void this.#handleDisconnect(connectedClient);
    });

    const token = req ? extractWsToken(req, parsedUrl) : undefined;
    const ip = req ? requestIpFromUpgrade(req) : '127.0.0.1';
    const session = await this.#config.authHandler.getSession(ip, token);
    if (!session) {
      socket.close(WS_CLOSE_UNAUTHORIZED, 'Unauthorized: Invalid session token');
      return;
    }

    if (!hasScope(session, 'rooms:read') && !hasScope(session, 'rooms')) {
      socket.close(WS_CLOSE_FORBIDDEN, 'Forbidden: Missing rooms scope');
      return;
    }

    const userRes = await this.#config.db.query<{
      id: number;
      username: string;
      alias: string;
      preferred_color: string | null;
      avatar: AvatarConfig | null;
    }>(
      `SELECT id, username, alias, preferred_color, avatar FROM users WHERE id = $1;`,
      [session.user_id]
    );
    if (userRes.rows.length === 0) {
      socket.close(WS_CLOSE_UNAUTHORIZED, 'Unauthorized: User not found');
      return;
    }

    const [publicKeys, serverTime] = await Promise.all([
      this.#config.authHandler.getUserPublicKeys(session.user_id, {
        baseUrl: session.url ?? null,
        activeOnly: true,
      }),
      this.#getServerTime(),
    ]);

    if (closedBeforeReady || socket.readyState !== 1) {
      return;
    }

    const requestedClientId = parsedUrl.searchParams.get('clientId');
    let canReuseClientId =
      requestedClientId !== null && /^c-[a-f0-9]{16}$/.test(requestedClientId);
    if (canReuseClientId && requestedClientId) {
      const existing = this.#clients.get(requestedClientId);
      if (existing) {
        if (
          existing.userId === userRes.rows[0].id &&
          existing.session.id === session.id
        ) {
          // A reconnecting client with the same authenticated session is
          // replacing a half-open / zombie WebSocket (e.g. after mobile sleep
          // or Wi-Fi drop). Evict the stale socket first so the client keeps
          // its clientId and peers cleanly drop the dead connection before the
          // new socket joins.
          await this.#handleDisconnect(existing);
          try {
            existing.socket.close(4009, 'Superseded by reconnect');
          } catch {
            // ignore close errors on half-open sockets
          }
          if (closedBeforeReady || socket.readyState !== 1) {
            return;
          }
          canReuseClientId = !this.#clients.has(requestedClientId);
        } else {
          canReuseClientId = false;
        }
      }
    }
    const clientId =
      canReuseClientId && requestedClientId
        ? requestedClientId
        : `c-${randomBytes(8).toString('hex')}`;
    const connectedAtMs = this.#clock.performance.now();
    const client: ConnectedClient = {
      clientId,
      socket,
      session,
      userId: userRes.rows[0].id,
      username: userRes.rows[0].username,
      alias: userRes.rows[0].alias,
      preferredColor: userRes.rows[0].preferred_color ?? null,
      avatar: userRes.rows[0].avatar ?? null,
      publicKeys,
      rooms: new Set(),
      detachedRooms: new Set(),
      closed: false,
      isAlive: true,
      lastAppActivityAtMs: connectedAtMs,
      lastDbActivityTouchAtMs: connectedAtMs,
      pendingHealthProbe: null,
    };
    const rawSock = socket as HeartbeatCapableSocket;
    if (typeof rawSock.on === 'function') {
      rawSock.on('pong', () => {
        client.isAlive = true;
      });
    }
    connectedClient = client;
    this.#clients.set(clientId, client);

    this.#send<WelcomePayload>(socket, {
      v: PROTOCOL_VERSION,
      type: 'welcome',
      payload: {
        protocolVersion: PROTOCOL_VERSION,
        serverTime,
        clientId,
        userId: client.userId,
        username: client.username,
        alias: client.alias,
        preferredColor: client.preferredColor,
        avatar: client.avatar,
        baseUrl: session.url ?? null,
        ...(this.#config.iceServers && this.#config.iceServers.length > 0
          ? { iceServers: this.#config.iceServers }
          : {}),
      },
    });

    for (const raw of bufferedMessages) {
      await this.#handleMessage(client, raw);
    }
  }

  #toPeerDirectoryEntry(client: ConnectedClient): PeerDirectoryEntry {
    return {
      clientId: client.clientId,
      userId: client.userId,
      username: client.username,
      alias: client.alias,
      preferredColor: client.preferredColor,
      avatar: client.avatar,
      publicKeys: client.publicKeys,
    };
  }

  updateConnectedUserProfile(
    userId: number,
    profile: {
      alias?: string;
      preferredColor?: string | null;
      avatar?: AvatarConfig | null;
    }
  ): void {
    for (const client of this.#clients.values()) {
      if (client.userId !== userId) continue;
      if (profile.alias !== undefined) {
        client.alias = profile.alias;
      }
      if (profile.preferredColor !== undefined) {
        client.preferredColor = profile.preferredColor;
      }
      if (profile.avatar !== undefined) {
        client.avatar = profile.avatar;
      }
    }
  }

  async #loadRoomBootstrap(
    roomId: number,
    loadLastSeq: boolean
  ): Promise<{ lastSeq: number; previousBroadcasterClientId: string | null }> {
    const [lastSeq, bcRes] = await Promise.all([
      loadLastSeq ? this.#loadRoomLastSeq(roomId) : Promise.resolve(0),
      this.#config.db.query<{ broadcaster_client_id: string | null }>(
        `SELECT broadcaster_client_id FROM rooms WHERE id = $1;`,
        [roomId]
      ),
    ]);
    return {
      lastSeq,
      previousBroadcasterClientId:
        bcRes.rows[0]?.broadcaster_client_id ?? null,
    };
  }

  async #loadRoomLastSeq(roomId: number): Promise<number> {
    const res = await this.#config.db.query<{ max_seq: number | null }>(
      `SELECT MAX(
         COALESCE(
           NULLIF(event_data->>'seq', '')::INTEGER,
           NULLIF(event_data->>'lastSeq', '')::INTEGER,
           0
         )
       ) AS max_seq
       FROM room_events
       WHERE room_id = $1;`,
      [roomId]
    );
    return Number(res.rows[0]?.max_seq || 0);
  }

  async #handleMessage(
    client: ConnectedClient,
    raw: string | Buffer
  ): Promise<void> {
    if (client.closed) {
      return;
    }
    client.isAlive = true;
    const nowMs = this.#clock.performance.now();
    client.lastAppActivityAtMs = nowMs;
    if (nowMs - client.lastDbActivityTouchAtMs >= WS_ACTIVITY_TOUCH_INTERVAL_MS) {
      client.lastDbActivityTouchAtMs = nowMs;
      void this.#config.authHandler
        .touchUserActivity(client.userId, client.session.id)
        .catch(() => {});
    }
    this.#clearPendingHealthProbe(client);

    const byteLength =
      typeof raw === 'string' ? Buffer.byteLength(raw, 'utf8') : raw.byteLength;

    let msg: WireMessage;
    try {
      const text = typeof raw === 'string' ? raw : raw.toString('utf8');
      msg = JSON.parse(text) as WireMessage;
    } catch {
      this.#recordServerTraffic(byteLength, client.session.url);
      this.#sendError(client.socket, 400, 'Malformed JSON message');
      return;
    }
    const msgBaseUrl =
      (msg.roomId !== undefined
        ? this.#rooms.get(msg.roomId)?.baseUrl
        : undefined) ?? client.session.url;
    this.#recordServerTraffic(byteLength, msgBaseUrl, msg.roomId);

    if (msg.v !== PROTOCOL_VERSION) {
      this.#sendError(
        client.socket,
        400,
        `Unsupported protocol version: ${msg.v}`,
        msg.id,
        msg.roomId
      );
      client.socket.close(
        WS_CLOSE_UNSUPPORTED_VERSION,
        'Unsupported protocol version'
      );
      return;
    }

    switch (msg.type) {
      case 'ping': {
        const payload = (msg.payload || {}) as PingPayload;
        if (payload.stats) {
          this.#applyStatsReport(client, msg.roomId, payload.stats);
        }
        const targetRoom =
          msg.roomId !== undefined ? this.#rooms.get(msg.roomId) : undefined;
        if (targetRoom && targetRoom.peers.has(client.clientId)) {
          const roomTime = this.#getRoomPlayTime(targetRoom);
          this.#send<PongPayload>(client.socket, {
            v: PROTOCOL_VERSION,
            type: 'pong',
            ...(msg.id ? { id: msg.id } : {}),
            roomId: msg.roomId,
            payload: {
              clientSendTime: Math.round(payload.clientSendTime ?? 0),
              serverTime: roomTime,
              roomTime,
            },
          });
          return;
        }
        const serverTime = await this.#getServerTime();
        this.#send<PongPayload>(client.socket, {
          v: PROTOCOL_VERSION,
          type: 'pong',
          ...(msg.id ? { id: msg.id } : {}),
          payload: {
            clientSendTime: Math.round(payload.clientSendTime ?? 0),
            serverTime,
          },
        });
        return;
      }

      case 'room.join': {
        await this.#handleRoomJoin(client, msg);
        return;
      }

      case 'room.leave': {
        if (msg.roomId === undefined) {
          this.#sendError(client.socket, 400, 'Missing roomId', msg.id);
          return;
        }
        await this.#removeClientFromRoom(client, msg.roomId, true);
        return;
      }

      case 'room.update': {
        await this.#handleRoomUpdate(client, msg);
        return;
      }

      case 'room.detach': {
        if (msg.roomId === undefined) {
          this.#sendError(client.socket, 400, 'Missing roomId', msg.id);
          return;
        }
        const roomState = this.#rooms.get(msg.roomId);
        if (!roomState || !roomState.peers.has(client.clientId)) {
          this.#sendError(
            client.socket,
            403,
            'Not joined to room',
            msg.id,
            msg.roomId
          );
          return;
        }
        if (roomState.broadcasterClientId === client.clientId) {
          this.#sendError(
            client.socket,
            409,
            'Active broadcaster cannot detach server WebSocket',
            msg.id,
            msg.roomId
          );
          return;
        }
        client.detachedRooms.add(msg.roomId);
        roomState.peers.delete(client.clientId);
        client.rooms.delete(msg.roomId);
        return;
      }

      case 'signal.offer':
      case 'signal.answer':
      case 'signal.ice': {
        this.#handleSignal(client, msg);
        return;
      }

      case 'signal.relay': {
        this.#handleRelay(client, msg, byteLength);
        return;
      }

      case 'broadcaster.claim': {
        await this.#handleBroadcasterClaim(client, msg);
        return;
      }

      case 'broadcaster.transfer': {
        await this.#handleBroadcasterTransfer(client, msg);
        return;
      }

      case 'broadcaster.unresponsive': {
        this.#handleBroadcasterUnresponsive(client, msg);
        return;
      }

      case 'health.pong': {
        const pong = (msg.payload || {}) as Partial<HealthPongPayload>;
        if (
          client.pendingHealthProbe &&
          (!pong.probeId || pong.probeId === client.pendingHealthProbe.probeId)
        ) {
          this.#clearPendingHealthProbe(client);
        }
        return;
      }

      case 'events.commit': {
        await this.#handleEventsCommit(client, msg);
        return;
      }

      case 'snapshot.commit': {
        await this.#handleSnapshotCommit(client, msg);
        return;
      }

      case 'stats.report': {
        this.#handleStatsReport(client, msg);
        return;
      }

      case 'turn.refresh': {
        await this.#handleTurnRefresh(client, msg);
        return;
      }

      default:
        this.#sendError(
          client.socket,
          400,
          `Unknown message type: ${msg.type}`,
          msg.id,
          msg.roomId
        );
    }
  }

  #handleStatsReport(client: ConnectedClient, msg: WireMessage): void {
    this.#applyStatsReport(
      client,
      msg.roomId,
      (msg.payload || {}) as Partial<StatsReportPayload>
    );
  }

  #applyStatsReport(
    client: ConnectedClient,
    roomId: number | undefined,
    payload: Partial<StatsReportPayload> | undefined
  ): void {
    if (roomId === undefined || !payload) {
      return;
    }
    const roomState = this.#rooms.get(roomId);
    if (!roomState || roomState.broadcasterClientId !== client.clientId) {
      return;
    }
    if (payload.epoch !== roomState.epoch) {
      return;
    }
    const p2pMessages =
      typeof payload.p2pMessages === 'number' &&
      Number.isFinite(payload.p2pMessages) &&
      payload.p2pMessages >= 0
        ? Math.min(Math.floor(payload.p2pMessages), 1_000_000)
        : 0;
    const p2pBytes =
      typeof payload.p2pBytes === 'number' &&
      Number.isFinite(payload.p2pBytes) &&
      payload.p2pBytes >= 0
        ? Math.min(Math.floor(payload.p2pBytes), 1_000_000_000)
        : 0;
    const mediaBytes =
      typeof payload.mediaBytes === 'number' &&
      Number.isFinite(payload.mediaBytes) &&
      payload.mediaBytes >= 0
        ? Math.min(Math.floor(payload.mediaBytes), 10_000_000_000)
        : 0;
    const relayMessages =
      typeof payload.relayMessages === 'number' &&
      Number.isFinite(payload.relayMessages) &&
      payload.relayMessages >= 0
        ? Math.min(Math.floor(payload.relayMessages), 1_000_000)
        : 0;
    const relayBytes =
      typeof payload.relayBytes === 'number' &&
      Number.isFinite(payload.relayBytes) &&
      payload.relayBytes >= 0
        ? Math.min(Math.floor(payload.relayBytes), 10_000_000_000)
        : 0;
    const relayMediaBytes =
      typeof payload.relayMediaBytes === 'number' &&
      Number.isFinite(payload.relayMediaBytes) &&
      payload.relayMediaBytes >= 0
        ? Math.min(Math.floor(payload.relayMediaBytes), 10_000_000_000)
        : 0;
    if (
      typeof payload.activePeers === 'number' &&
      Number.isFinite(payload.activePeers) &&
      payload.activePeers >= 1
    ) {
      roomState.reportedPeerCount = Math.min(
        Math.floor(payload.activePeers),
        10_000
      );
    }
    if (Array.isArray(payload.rankedPeers)) {
      roomState.rankedPeers = payload.rankedPeers
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
        .slice(0, 16);
    }
    this.#recordP2pTraffic(
      p2pMessages,
      p2pBytes,
      mediaBytes,
      roomState.baseUrl,
      roomState.roomId
    );
    if (relayMessages > 0 || relayBytes > 0) {
      this.#recordRelayTraffic(
        relayBytes,
        roomState.baseUrl,
        roomState.roomId,
        relayMessages
      );
    }
    if (relayMediaBytes > 0) {
      this.#recordRelayMediaTraffic(
        relayMediaBytes,
        roomState.baseUrl,
        roomState.roomId
      );
    }
    this.#broadcastStatsUpdate();
  }

  async #handleTurnRefresh(
    client: ConnectedClient,
    msg: WireMessage
  ): Promise<void> {
    if (msg.roomId === undefined) {
      this.#sendError(client.socket, 400, 'Missing roomId', msg.id);
      return;
    }
    const roomState = this.#rooms.get(msg.roomId);
    if (!roomState || !roomState.peers.has(client.clientId)) {
      this.#sendError(
        client.socket,
        403,
        'Not joined to room',
        msg.id,
        msg.roomId
      );
      return;
    }
    const turn = await this.#issueTurnCredentialsForRoom(
      roomState.baseUrl,
      client.userId
    );
    this.#send<TurnCredentialsPayload>(
      client.socket,
      {
        v: PROTOCOL_VERSION,
        type: 'turn.credentials',
        ...(msg.id ? { id: msg.id } : {}),
        roomId: roomState.roomId,
        payload: turn ?? {
          iceServers: [],
          expiresAt: null,
          scope: { data: false, audio: false, video: false },
        },
      },
      roomState.baseUrl
    );
  }

  async #handleRoomUpdate(
    client: ConnectedClient,
    msg: WireMessage
  ): Promise<void> {
    if (msg.roomId === undefined) {
      this.#sendError(client.socket, 400, 'Missing roomId', msg.id);
      return;
    }
    const roomState = this.#rooms.get(msg.roomId);
    if (!roomState || !roomState.peers.has(client.clientId)) {
      this.#sendError(
        client.socket,
        403,
        'Not joined to room',
        msg.id,
        msg.roomId
      );
      return;
    }
    if (roomState.broadcasterClientId !== client.clientId) {
      this.#sendError(
        client.socket,
        403,
        'Forbidden: Only the active broadcaster can update room metadata over signaling',
        msg.id,
        msg.roomId
      );
      return;
    }

    const payload = (msg.payload || {}) as RoomUpdatePayload;
    const hasDescription = payload.description !== undefined;
    const hasName = payload.name !== undefined;
    if (!hasDescription && !hasName) {
      this.#sendError(
        client.socket,
        400,
        'Missing description or name to update',
        msg.id,
        msg.roomId
      );
      return;
    }

    const nextDescription: string | null | undefined = payload.description;
    if (hasDescription && nextDescription !== null) {
      if (typeof nextDescription !== 'string' || nextDescription.length > 4096) {
        this.#sendError(
          client.socket,
          400,
          'Invalid room description',
          msg.id,
          msg.roomId
        );
        return;
      }
    }

    let nextName: string | undefined;
    if (hasName) {
      if (
        typeof payload.name !== 'string' ||
        payload.name.trim().length === 0 ||
        payload.name.trim().length > 255
      ) {
        this.#sendError(
          client.socket,
          400,
          'Invalid room name',
          msg.id,
          msg.roomId
        );
        return;
      }
      nextName = payload.name.trim();
    }

    const currentPlayTimeMs = this.#getRoomPlayTime(roomState);
    const updatedRes = await this.#config.db.query<RoomSummary>(
      `UPDATE rooms
       SET description = CASE WHEN $1::boolean THEN $2 ELSE description END,
           name = COALESCE($3, name),
           play_time_ms = $4,
           updated_at = now()
       WHERE id = $5 AND closed_at IS NULL
       RETURNING id, code, creator_user_id, url, base_url, name, description,
                 visibility, persistence_mode, broadcaster_epoch, play_time_ms, created_at, updated_at, closed_at;`,
      [
        hasDescription,
        nextDescription ?? null,
        nextName ?? null,
        currentPlayTimeMs,
        msg.roomId,
      ]
    );
    if (updatedRes.rows.length === 0) {
      this.#sendError(
        client.socket,
        404,
        'Room not found or closed',
        msg.id,
        msg.roomId
      );
      return;
    }

    const updatedRoom: RoomSummary = {
      ...updatedRes.rows[0],
      play_time_ms: Number(updatedRes.rows[0].play_time_ms ?? currentPlayTimeMs),
      active_players: this.getActivePlayerCount(msg.roomId),
    };

    // Reply to the requesting broadcaster (with msg.id) and notify other peers.
    this.#send<RoomUpdatedPayload>(client.socket, {
      v: PROTOCOL_VERSION,
      type: 'room.updated',
      ...(msg.id ? { id: msg.id } : {}),
      roomId: msg.roomId,
      payload: { room: updatedRoom },
    });
    for (const [peerClientId, peer] of roomState.peers) {
      if (peerClientId === client.clientId) continue;
      this.#send<RoomUpdatedPayload>(peer.socket, {
        v: PROTOCOL_VERSION,
        type: 'room.updated',
        roomId: msg.roomId,
        payload: { room: updatedRoom },
      });
    }
  }

  async #handleRoomJoin(
    client: ConnectedClient,
    msg: WireMessage
  ): Promise<void> {
    if (msg.roomId === undefined) {
      this.#sendError(client.socket, 400, 'Missing roomId', msg.id);
      return;
    }
    const joinPayload = (msg.payload || {}) as RoomJoinPayload;
    const joinResult = await this.#config.roomsHandler.joinRoom(client.session, {
      roomId: msg.roomId,
      code: joinPayload.code ?? null,
    });
    if (joinResult.resultCode !== 200 || !joinResult.data) {
      this.#sendError(
        client.socket,
        joinResult.resultCode,
        joinResult.message,
        msg.id,
        msg.roomId
      );
      return;
    }

    const { room, members, snapshot, events } = joinResult.data;

    // Refresh public keys scoped to this room's base_url (excluding retired/revoked keys).
    client.publicKeys = await this.#config.authHandler.getUserPublicKeys(
      client.userId,
      {
        baseUrl: room.base_url ?? null,
        activeOnly: true,
      }
    );
    const effectiveApproval = room.base_url
      ? await this.#config.roomsHandler.getEffectiveApprovalLevel(room.base_url)
      : 'p2p_only';
    const relayAllowed =
      effectiveApproval === 'relayed' || effectiveApproval === 'persisted';
    const persistenceAllowed = effectiveApproval === 'persisted';
    const bootstrap = !this.#rooms.has(room.id)
      ? await this.#loadRoomBootstrap(
          room.id,
          room.persistence_mode === 'persisted'
        )
      : null;

    const reportedRoomTime =
      typeof joinPayload.roomTime === 'number' &&
      Number.isFinite(joinPayload.roomTime) &&
      joinPayload.roomTime > 0
        ? Math.floor(joinPayload.roomTime)
        : 0;

    // Synchronously acquire or initialize room runtime state after all awaits
    // to prevent split-brain when multiple peers join or reconnect concurrently.
    this.#cancelEmptyP2pRoomCleanup(room.id);
    let roomState = this.#rooms.get(room.id);
    const nowMs = this.#clock.performance.now();
    const graceRemainingMs = Math.max(
      0,
      this.#broadcasterReconnectGraceMs - Math.max(0, nowMs - this.#startedAtMs)
    );
    if (!roomState) {
      const hadPreviousBroadcaster = Boolean(
        bootstrap?.previousBroadcasterClientId
      );
      const initialPlayTimeMs = Math.max(
        Number(room.play_time_ms ?? 0),
        this.#lastKnownPlayTimeMs.get(room.id) ?? 0,
        hadPreviousBroadcaster ? reportedRoomTime : 0
      );
      const expectedBroadcasterClientId =
        graceRemainingMs > 0
          ? (bootstrap?.previousBroadcasterClientId ?? null)
          : null;
      roomState = {
        roomId: room.id,
        baseUrl: room.base_url || '(direct)',
        persistenceMode: room.persistence_mode,
        signingMode: room.signing_mode ?? 'all',
        persistenceAllowed,
        relayAllowed,
        peers: new Map(),
        broadcasterClientId: null,
        expectedBroadcasterClientId,
        broadcasterGraceTimerId: null,
        epoch: room.broadcaster_epoch,
        lastSeq: bootstrap?.lastSeq ?? 0,
        reportedPeerCount: 0,
        accumulatedPlayTimeMs: initialPlayTimeMs,
        activeClockStartMs: nowMs,
        lastBroadcasterChangeAtMs: nowMs,
        rankedPeers: [],
      };
      this.#rooms.set(room.id, roomState);
    } else {
      roomState.relayAllowed = relayAllowed;
      roomState.persistenceAllowed = persistenceAllowed;
      if (roomState.activeClockStartMs === null) {
        roomState.activeClockStartMs = nowMs;
      }
    }

    const existingPeer = roomState.peers.get(client.clientId);
    const wasAlreadyInRoom = Boolean(existingPeer);
    const replacedSocket = Boolean(
      existingPeer && existingPeer.socket !== client.socket
    );
    roomState.peers.set(client.clientId, client);
    roomState.reportedPeerCount = Math.max(
      roomState.reportedPeerCount,
      roomState.peers.size
    );
    client.rooms.add(room.id);

    // Nominate broadcaster synchronously if the room currently has none,
    // respecting any post-restart grace window remaining since server startup.
    let promotedBroadcaster = false;
    let notifyWaitingPeersOfBroadcaster = false;
    if (!roomState.broadcasterClientId) {
      if (
        roomState.expectedBroadcasterClientId &&
        roomState.expectedBroadcasterClientId !== client.clientId &&
        graceRemainingMs > 0
      ) {
        if (roomState.broadcasterGraceTimerId === null) {
          roomState.broadcasterGraceTimerId = this.#clock.setTimeout(() => {
            void this.#handleBroadcasterGraceTimeout(room.id);
          }, graceRemainingMs);
        }
      } else {
        if (roomState.broadcasterGraceTimerId !== null) {
          this.#clock.clearTimeout(roomState.broadcasterGraceTimerId);
          roomState.broadcasterGraceTimerId = null;
        }
        const wasWaitingForPrevious =
          roomState.expectedBroadcasterClientId === client.clientId;
        if (wasWaitingForPrevious && reportedRoomTime > 0) {
          const currentPlayTime = this.#getRoomPlayTime(roomState);
          if (reportedRoomTime > currentPlayTime) {
            roomState.accumulatedPlayTimeMs = reportedRoomTime;
            roomState.activeClockStartMs = nowMs;
          }
        }
        roomState.expectedBroadcasterClientId = null;
        roomState.epoch += 1;
        roomState.broadcasterClientId = client.clientId;
        roomState.lastBroadcasterChangeAtMs = nowMs;
        promotedBroadcaster = true;
        notifyWaitingPeersOfBroadcaster =
          wasWaitingForPrevious && roomState.peers.size > 1;
      }
    }
    const assignedEpoch = roomState.epoch;
    const roomTime = this.#getRoomPlayTime(roomState);
    if (promotedBroadcaster) {
      await this.#config.db.query(
        `UPDATE rooms
         SET broadcaster_epoch = $1,
             broadcaster_client_id = $2,
             play_time_ms = GREATEST(play_time_ms, $3),
             updated_at = now()
         WHERE id = $4;`,
        [assignedEpoch, roomState.broadcasterClientId, roomTime, room.id]
      );
    }

    const peers = Array.from(roomState.peers.values()).map((peer) =>
      this.#toPeerDirectoryEntry(peer)
    );
    const turn = await this.#issueTurnCredentialsForRoom(
      room.base_url,
      client.userId
    );

    this.#send<RoomJoinedPayload>(client.socket, {
      v: PROTOCOL_VERSION,
      type: 'room.joined',
      ...(msg.id ? { id: msg.id } : {}),
      roomId: room.id,
      payload: {
        room: {
          ...room,
          broadcaster_epoch: roomState.epoch,
          play_time_ms: roomTime,
        },
        roomTime,
        peers,
        members,
        broadcasterClientId: roomState.broadcasterClientId,
        epoch: roomState.epoch,
        lastSeq: roomState.lastSeq,
        snapshot,
        events,
        relayAllowed: roomState.relayAllowed,
        ...(this.#config.relayBeforeP2p && roomState.relayAllowed
          ? { eagerRelay: true }
          : {}),
        ...(turn ? { turn } : {}),
      },
    });

    // Notify other active peers in the room when a newly joined or returning peer arrives
    // (including when a reconnecting client replaces a stale half-open socket).
    if (!wasAlreadyInRoom || replacedSocket) {
      const selfEntry = this.#toPeerDirectoryEntry(client);
      for (const [peerClientId, peer] of roomState.peers) {
        if (peerClientId === client.clientId) continue;
        this.#send<PeerDirectoryEntry>(peer.socket, {
          v: PROTOCOL_VERSION,
          type: 'room.peer_joined',
          roomId: room.id,
          payload: selfEntry,
        });
      }
    }
    if (notifyWaitingPeersOfBroadcaster) {
      const assignedPayload: BroadcasterAssignedPayload = {
        broadcasterClientId: roomState.broadcasterClientId,
        epoch: roomState.epoch,
        roomTime,
      };
      for (const [peerClientId, peer] of roomState.peers) {
        if (peerClientId === client.clientId) continue;
        this.#send<BroadcasterAssignedPayload>(peer.socket, {
          v: PROTOCOL_VERSION,
          type: 'broadcaster.assigned',
          roomId: room.id,
          payload: assignedPayload,
        });
      }
    }
    if (
      this.#appLivenessIdleMs > 0 &&
      roomState.broadcasterClientId &&
      roomState.broadcasterClientId !== client.clientId
    ) {
      const broadcaster = roomState.peers.get(roomState.broadcasterClientId);
      if (
        broadcaster &&
        !broadcaster.closed &&
        nowMs - broadcaster.lastAppActivityAtMs >=
          this.#appLivenessRecentThresholdMs
      ) {
        this.#probeClientLiveness(broadcaster, 'peer-join-check');
      }
    }
    this.#broadcastStatsUpdate();
  }

  #handleBroadcasterUnresponsive(
    client: ConnectedClient,
    msg: WireMessage
  ): void {
    if (msg.roomId === undefined) {
      return;
    }
    const roomState = this.#rooms.get(msg.roomId);
    if (!roomState || !roomState.peers.has(client.clientId)) {
      return;
    }
    const payload = (msg.payload || {}) as BroadcasterUnresponsivePayload;
    if (
      !roomState.broadcasterClientId ||
      roomState.broadcasterClientId === client.clientId
    ) {
      return;
    }
    if (
      payload.broadcasterClientId &&
      payload.broadcasterClientId !== roomState.broadcasterClientId
    ) {
      return;
    }
    const broadcaster = roomState.peers.get(roomState.broadcasterClientId);
    if (broadcaster && !broadcaster.closed) {
      this.#probeClientLiveness(broadcaster, 'peer-reported-unresponsive');
    }
  }

  async #handleBroadcasterGraceTimeout(roomId: number): Promise<void> {
    if (this.#shuttingDown) {
      return;
    }
    const roomState = this.#rooms.get(roomId);
    if (!roomState) {
      return;
    }
    roomState.broadcasterGraceTimerId = null;
    roomState.expectedBroadcasterClientId = null;
    if (roomState.broadcasterClientId !== null) {
      return;
    }
    const nextPeer = roomState.peers.values().next().value as
      | ConnectedClient
      | undefined;
    if (nextPeer) {
      roomState.epoch += 1;
      roomState.broadcasterClientId = nextPeer.clientId;
      roomState.lastBroadcasterChangeAtMs = this.#clock.performance.now();
      await this.#config.db.query(
        `UPDATE rooms
         SET broadcaster_epoch = $1,
             broadcaster_client_id = $2,
             updated_at = now()
         WHERE id = $3;`,
        [roomState.epoch, roomState.broadcasterClientId, roomId]
      );
      this.#broadcastBroadcasterAssigned(roomState);
    } else {
      await this.#config.db.query(
        `UPDATE rooms SET broadcaster_client_id = NULL WHERE id = $1;`,
        [roomId]
      );
      if (roomState.peers.size === 0) {
        this.#rooms.delete(roomId);
      }
    }
  }

  #handleSignal(client: ConnectedClient, msg: WireMessage): void {
    if (msg.roomId === undefined) {
      this.#sendError(client.socket, 400, 'Missing roomId', msg.id);
      return;
    }
    const roomState = this.#rooms.get(msg.roomId);
    if (!roomState || !roomState.peers.has(client.clientId)) {
      this.#sendError(
        client.socket,
        403,
        'Not joined to room',
        msg.id,
        msg.roomId
      );
      return;
    }
    const payload = (msg.payload || {}) as SignalPayload;
    const target = roomState.peers.get(payload.targetClientId);
    if (!target) {
      this.#sendError(
        client.socket,
        404,
        'Target peer not connected in room',
        msg.id,
        msg.roomId
      );
      return;
    }
    this.#send<SignalPayload>(target.socket, {
      v: PROTOCOL_VERSION,
      type: msg.type,
      roomId: msg.roomId,
      payload: {
        targetClientId: target.clientId,
        fromClientId: client.clientId,
        data: payload.data,
      },
    });
  }

  #handleRelay(
    client: ConnectedClient,
    msg: WireMessage,
    inboundBytes: number
  ): void {
    if (msg.roomId === undefined) {
      this.#sendError(client.socket, 400, 'Missing roomId', msg.id);
      return;
    }
    const roomState = this.#rooms.get(msg.roomId);
    if (!roomState || !roomState.peers.has(client.clientId)) {
      this.#sendError(
        client.socket,
        403,
        'Not joined to room',
        msg.id,
        msg.roomId
      );
      return;
    }
    if (!roomState.relayAllowed) {
      this.#sendError(
        client.socket,
        403,
        'Forbidden: Server WebSocket relay is disabled for this base_url (p2p_only)',
        msg.id,
        msg.roomId
      );
      return;
    }
    const payload = (msg.payload || {}) as RelayPayload;
    const target = roomState.peers.get(payload.targetClientId);
    if (!target) {
      return;
    }
    const outgoing: WireMessage<RelayPayload> = {
      v: PROTOCOL_VERSION,
      type: 'signal.relay',
      roomId: msg.roomId,
      payload: {
        targetClientId: target.clientId,
        fromClientId: client.clientId,
        channel: payload.channel,
        data: payload.data,
      },
    };
    const outboundBytes = Buffer.byteLength(JSON.stringify(outgoing), 'utf8');
    this.#recordRelayTraffic(
      inboundBytes + outboundBytes,
      roomState.baseUrl,
      roomState.roomId
    );
    this.#send<RelayPayload>(target.socket, outgoing, roomState.baseUrl);
    this.#broadcastStatsUpdate();
  }

  async #handleBroadcasterClaim(
    client: ConnectedClient,
    msg: WireMessage
  ): Promise<void> {
    if (msg.roomId === undefined) {
      this.#sendError(client.socket, 400, 'Missing roomId', msg.id);
      return;
    }
    const roomState = this.#rooms.get(msg.roomId);
    if (!roomState || !roomState.peers.has(client.clientId)) {
      this.#sendError(
        client.socket,
        403,
        'Not joined to room',
        msg.id,
        msg.roomId
      );
      return;
    }
    if (
      roomState.expectedBroadcasterClientId &&
      roomState.expectedBroadcasterClientId !== client.clientId
    ) {
      this.#sendError(
        client.socket,
        409,
        'Waiting for previous broadcaster to reconnect',
        msg.id,
        msg.roomId
      );
      return;
    }
    if (
      roomState.broadcasterClientId &&
      roomState.peers.has(roomState.broadcasterClientId) &&
      roomState.broadcasterClientId !== client.clientId
    ) {
      this.#sendError(
        client.socket,
        409,
        'Room already has an active broadcaster',
        msg.id,
        msg.roomId
      );
      return;
    }
    if (roomState.broadcasterGraceTimerId !== null) {
      this.#clock.clearTimeout(roomState.broadcasterGraceTimerId);
      roomState.broadcasterGraceTimerId = null;
    }
    roomState.expectedBroadcasterClientId = null;
    roomState.epoch += 1;
    roomState.broadcasterClientId = client.clientId;
    roomState.lastBroadcasterChangeAtMs = this.#clock.performance.now();
    await this.#config.db.query(
      `UPDATE rooms
       SET broadcaster_epoch = $1,
           broadcaster_client_id = $2,
           updated_at = now()
       WHERE id = $3;`,
      [roomState.epoch, roomState.broadcasterClientId, roomState.roomId]
    );
    this.#broadcastBroadcasterAssigned(roomState);
  }

  async #handleBroadcasterTransfer(
    client: ConnectedClient,
    msg: WireMessage
  ): Promise<void> {
    if (msg.roomId === undefined) {
      this.#sendError(client.socket, 400, 'Missing roomId', msg.id);
      return;
    }
    const roomState = this.#rooms.get(msg.roomId);
    if (!roomState || !roomState.peers.has(client.clientId)) {
      this.#sendError(
        client.socket,
        403,
        'Not joined to room',
        msg.id,
        msg.roomId
      );
      return;
    }
    const payload = (msg.payload || {}) as Partial<BroadcasterTransferPayload>;
    if (
      roomState.broadcasterClientId !== client.clientId ||
      payload.epoch !== roomState.epoch
    ) {
      this.#sendError(
        client.socket,
        409,
        'Stale broadcaster epoch or caller is not the active broadcaster',
        msg.id,
        msg.roomId
      );
      return;
    }
    const targetClientId =
      typeof payload.targetClientId === 'string' ? payload.targetClientId : '';
    if (
      !targetClientId ||
      targetClientId === client.clientId ||
      !roomState.peers.has(targetClientId)
    ) {
      this.#sendError(
        client.socket,
        404,
        'Target peer is not connected to room',
        msg.id,
        msg.roomId
      );
      return;
    }
    const now = this.#clock.performance.now();
    if (
      payload.reason !== 'manual' &&
      payload.reason !== 'backgrounded' &&
      this.#broadcasterSwitchCooldownMs > 0 &&
      now - roomState.lastBroadcasterChangeAtMs <
        this.#broadcasterSwitchCooldownMs
    ) {
      this.#sendError(
        client.socket,
        429,
        'Broadcaster transfer cooldown active',
        msg.id,
        msg.roomId
      );
      return;
    }

    roomState.epoch += 1;
    roomState.broadcasterClientId = targetClientId;
    roomState.lastBroadcasterChangeAtMs = now;
    await this.#config.db.query(
      `UPDATE rooms
       SET broadcaster_epoch = $1,
           broadcaster_client_id = $2,
           updated_at = now()
       WHERE id = $3;`,
      [roomState.epoch, roomState.broadcasterClientId, roomState.roomId]
    );
    const handoffLastSeq =
      typeof payload.lastSeq === 'number' &&
      Number.isInteger(payload.lastSeq) &&
      payload.lastSeq >= 0
        ? payload.lastSeq
        : undefined;
    if (msg.id) {
      this.#send<BroadcasterAssignedPayload>(client.socket, {
        v: PROTOCOL_VERSION,
        type: 'broadcaster.transferred',
        id: msg.id,
        roomId: roomState.roomId,
        payload: {
          broadcasterClientId: roomState.broadcasterClientId,
          epoch: roomState.epoch,
          ...(handoffLastSeq !== undefined ? { handoffLastSeq } : {}),
        },
      });
    }
    this.#broadcastBroadcasterAssigned(roomState, handoffLastSeq);
  }

  #broadcastBroadcasterAssigned(
    roomState: RoomRuntimeState,
    handoffLastSeq?: number
  ): void {
    const payload: BroadcasterAssignedPayload = {
      broadcasterClientId: roomState.broadcasterClientId,
      epoch: roomState.epoch,
      roomTime: this.#getRoomPlayTime(roomState),
      ...(handoffLastSeq !== undefined ? { handoffLastSeq } : {}),
    };
    for (const peer of roomState.peers.values()) {
      this.#send<BroadcasterAssignedPayload>(peer.socket, {
        v: PROTOCOL_VERSION,
        type: 'broadcaster.assigned',
        roomId: roomState.roomId,
        payload,
      });
    }
  }

  async #verifyEventOriginator(
    item: CommittedEventItem,
    roomBaseUrl: string
  ): Promise<boolean> {
    if (
      !Number.isInteger(item.senderId) ||
      typeof item.kid !== 'string' ||
      !item.kid ||
      typeof item.signature !== 'string' ||
      !item.signature
    ) {
      return false;
    }
    const scopedBaseUrl =
      roomBaseUrl && roomBaseUrl !== '(direct)' ? roomBaseUrl : null;
    const keyRes =
      scopedBaseUrl !== null
        ? await this.#config.db.query<{
            algorithm: KeyAlgorithm;
            public_key_jwk: JsonWebKey;
          }>(
            `SELECT algorithm, public_key_jwk
             FROM user_keys
             WHERE kid = $1
               AND user_id = $2
               AND base_url = $3
               AND revoked_at IS NULL
               AND (retired_at IS NULL OR retired_at >= now() - INTERVAL '1 minute');`,
            [item.kid, item.senderId, scopedBaseUrl]
          )
        : await this.#config.db.query<{
            algorithm: KeyAlgorithm;
            public_key_jwk: JsonWebKey;
          }>(
            `SELECT algorithm, public_key_jwk
             FROM user_keys
             WHERE kid = $1
               AND user_id = $2
               AND base_url IS NULL
               AND revoked_at IS NULL
               AND (retired_at IS NULL OR retired_at >= now() - INTERVAL '1 minute');`,
            [item.kid, item.senderId]
          );
    if (keyRes.rows.length === 0) {
      return false;
    }
    try {
      const publicKey = await importPublicKey(
        keyRes.rows[0].public_key_jwk,
        this.#config.crypto.subtle,
        keyRes.rows[0].algorithm
      );
      return await verifyEnvelope(
        {
          senderId: item.senderId,
          kid: item.kid,
          payload: item.payload,
          signature: item.signature,
        },
        publicKey,
        item.senderId,
        this.#config.crypto.subtle
      );
    } catch {
      return false;
    }
  }

  async #handleEventsCommit(
    client: ConnectedClient,
    msg: WireMessage
  ): Promise<void> {
    if (msg.roomId === undefined) {
      this.#sendError(client.socket, 400, 'Missing roomId', msg.id);
      return;
    }
    const roomState = this.#rooms.get(msg.roomId);
    if (!roomState || !roomState.peers.has(client.clientId)) {
      this.#sendError(
        client.socket,
        403,
        'Not joined to room',
        msg.id,
        msg.roomId
      );
      return;
    }
    if (
      roomState.persistenceMode !== 'persisted' ||
      !roomState.persistenceAllowed
    ) {
      this.#sendError(
        client.socket,
        403,
        'Forbidden: Server event persistence is disabled for this room',
        msg.id,
        msg.roomId
      );
      return;
    }

    const payload = (msg.payload || {}) as EventsCommitPayload;
    if (
      roomState.broadcasterClientId !== client.clientId ||
      payload.epoch !== roomState.epoch
    ) {
      this.#sendError(
        client.socket,
        409,
        'Stale broadcaster epoch or caller is not the active broadcaster',
        msg.id,
        msg.roomId
      );
      return;
    }
    if (!Array.isArray(payload.events) || payload.events.length === 0) {
      this.#sendError(
        client.socket,
        400,
        'Missing or empty events batch',
        msg.id,
        msg.roomId
      );
      return;
    }

    // Validate full batch before inserting any event (sequence + signatures).
    let expectedSeq = roomState.lastSeq + 1;
    for (const item of payload.events) {
      if (item.seq !== expectedSeq) {
        this.#sendError(
          client.socket,
          409,
          `Invalid event sequence number: expected ${expectedSeq}, got ${item.seq}`,
          msg.id,
          msg.roomId
        );
        return;
      }
      if (item.eventType && !VALID_EVENT_TYPES.includes(item.eventType)) {
        this.#sendError(
          client.socket,
          400,
          `Invalid event type: ${item.eventType}`,
          msg.id,
          msg.roomId
        );
        return;
      }
      const hasSignature = Boolean(item.kid || item.signature);
      if (roomState.signingMode === 'none' && !hasSignature) {
        if (!Number.isInteger(item.senderId)) {
          this.#sendError(
            client.socket,
            400,
            `Invalid senderId for event seq ${item.seq}`,
            msg.id,
            msg.roomId
          );
          return;
        }
      } else {
        const validSig = await this.#verifyEventOriginator(
          item,
          roomState.baseUrl
        );
        if (!validSig) {
          this.#sendError(
            client.socket,
            403,
            `Invalid or revoked signature for event seq ${item.seq}`,
            msg.id,
            msg.roomId
          );
          return;
        }
      }
      expectedSeq++;
    }

    // Re-check broadcaster epoch after async signature verification.
    if (
      roomState.broadcasterClientId !== client.clientId ||
      payload.epoch !== roomState.epoch
    ) {
      this.#sendError(
        client.socket,
        409,
        'Stale broadcaster epoch',
        msg.id,
        msg.roomId
      );
      return;
    }

    const persistedIds: (string | number)[] = [];
    let addedBytes = 0;
    for (const item of payload.events) {
      const eventType: RoomEventType = item.eventType || 'action';
      const eventData: Record<string, unknown> = {
        seq: item.seq,
        epoch: payload.epoch,
        payload: item.payload,
      };
      if (item.kid) {
        eventData.kid = item.kid;
      }
      if (item.signature) {
        eventData.signature = item.signature;
      }
      const inserted = await this.#config.db.query<{
        id: string | number;
        bytes: string | number;
      }>(
        `INSERT INTO room_events (room_id, user_id, event_type, kid, event_data)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         RETURNING id, octet_length(event_data::text) AS bytes;`,
        [
          roomState.roomId,
          item.senderId,
          eventType,
          item.kid ?? null,
          JSON.stringify(eventData),
        ]
      );
      persistedIds.push(inserted.rows[0].id);
      addedBytes += Number(inserted.rows[0].bytes ?? 0);
      roomState.lastSeq = item.seq;
    }

    await this.#config.db.query(
      `UPDATE rooms
       SET play_time_ms = $1,
           stored_events = stored_events + $2,
           stored_bytes = stored_bytes + $3,
           updated_at = now()
       WHERE id = $4;`,
      [
        this.#getRoomPlayTime(roomState),
        persistedIds.length,
        addedBytes,
        roomState.roomId,
      ]
    );
    if (this.#serverStatsSubscribers.size > 0) {
      void this.#broadcastServerStatsUpdate();
    }

    this.#send<EventsCommittedPayload>(client.socket, {
      v: PROTOCOL_VERSION,
      type: 'events.committed',
      ...(msg.id ? { id: msg.id } : {}),
      roomId: roomState.roomId,
      payload: {
        epoch: roomState.epoch,
        lastSeq: roomState.lastSeq,
        persistedIds,
      },
    });
  }

  async #handleSnapshotCommit(
    client: ConnectedClient,
    msg: WireMessage
  ): Promise<void> {
    if (msg.roomId === undefined) {
      this.#sendError(client.socket, 400, 'Missing roomId', msg.id);
      return;
    }
    const roomState = this.#rooms.get(msg.roomId);
    if (!roomState || !roomState.peers.has(client.clientId)) {
      this.#sendError(
        client.socket,
        403,
        'Not joined to room',
        msg.id,
        msg.roomId
      );
      return;
    }
    if (
      roomState.persistenceMode !== 'persisted' ||
      !roomState.persistenceAllowed
    ) {
      this.#sendError(
        client.socket,
        403,
        'Forbidden: Server snapshot persistence is disabled for this room',
        msg.id,
        msg.roomId
      );
      return;
    }

    const payload = (msg.payload || {}) as SnapshotCommitPayload;
    if (
      roomState.broadcasterClientId !== client.clientId ||
      payload.epoch !== roomState.epoch
    ) {
      this.#sendError(
        client.socket,
        409,
        'Stale broadcaster epoch or caller is not the active broadcaster',
        msg.id,
        msg.roomId
      );
      return;
    }
    if (!Number.isInteger(payload.lastSeq) || payload.lastSeq < 0) {
      this.#sendError(
        client.socket,
        400,
        'Invalid snapshot lastSeq',
        msg.id,
        msg.roomId
      );
      return;
    }

    const snapshotData = {
      epoch: payload.epoch,
      lastSeq: payload.lastSeq,
      state: payload.state,
      ...(payload.hlcWatermark !== undefined
        ? { hlcWatermark: payload.hlcWatermark }
        : {}),
    };
    const inserted = await this.#config.db.query<{ id: string | number }>(
      `INSERT INTO room_events (room_id, user_id, event_type, event_data)
       VALUES ($1, $2, 'snapshot', $3::jsonb)
       RETURNING id;`,
      [roomState.roomId, client.userId, JSON.stringify(snapshotData)]
    );
    const snapshotEventId = inserted.rows[0].id;
    if (payload.lastSeq > roomState.lastSeq) {
      roomState.lastSeq = payload.lastSeq;
    }

    // Prune superseded prior snapshots and events already folded into this snapshot.
    await this.#config.db.query(
      `DELETE FROM room_events
       WHERE room_id = $1
         AND id < $2
         AND (
           event_type = 'snapshot'
           OR COALESCE((event_data->>'seq')::BIGINT, 0) <= $3
         );`,
      [roomState.roomId, snapshotEventId, payload.lastSeq]
    );

    // Recompute exact stored_events & stored_bytes for this room so counters never drift.
    await this.#config.db.query(
      `UPDATE rooms
       SET play_time_ms = $1,
           stored_events = agg.event_count,
           stored_bytes = agg.byte_total,
           updated_at = now()
       FROM (
         SELECT COUNT(*)::INTEGER AS event_count,
                COALESCE(SUM(octet_length(event_data::text)), 0)::BIGINT AS byte_total
         FROM room_events
         WHERE room_id = $2
       ) agg
       WHERE rooms.id = $2;`,
      [this.#getRoomPlayTime(roomState), roomState.roomId]
    );
    if (this.#serverStatsSubscribers.size > 0) {
      void this.#broadcastServerStatsUpdate();
    }

    this.#send<SnapshotCommittedPayload>(client.socket, {
      v: PROTOCOL_VERSION,
      type: 'snapshot.committed',
      ...(msg.id ? { id: msg.id } : {}),
      roomId: roomState.roomId,
      payload: {
        epoch: roomState.epoch,
        lastSeq: payload.lastSeq,
        snapshotEventId,
      },
    });
  }

  async #removeClientFromRoom(
    client: ConnectedClient,
    roomId: number,
    recordLeaveInDb: boolean
  ): Promise<void> {
    client.rooms.delete(roomId);
    const roomState = this.#rooms.get(roomId);
    if (!roomState || !roomState.peers.has(client.clientId)) {
      return;
    }
    roomState.peers.delete(client.clientId);
    if (roomState.peers.size === 0 && roomState.activeClockStartMs !== null) {
      const frozen = this.#getRoomPlayTime(roomState);
      roomState.accumulatedPlayTimeMs = frozen;
      roomState.activeClockStartMs = null;
      this.#lastKnownPlayTimeMs.set(
        roomId,
        Math.max(this.#lastKnownPlayTimeMs.get(roomId) ?? 0, frozen)
      );
    }
    if (roomState.reportedPeerCount > 0) {
      roomState.reportedPeerCount = Math.max(
        roomState.peers.size,
        roomState.reportedPeerCount - 1
      );
    }

    let leftAt: string | null = null;
    if (recordLeaveInDb) {
      await this.#config.roomsHandler.leaveRoom(client.session, roomId);
      const leftRow = await this.#config.db.query<{ left_at: Date | string | null }>(
        `SELECT left_at FROM room_users WHERE room_id = $1 AND user_id = $2;`,
        [roomId, client.userId]
      );
      const rawLeft = leftRow.rows[0]?.left_at;
      leftAt = rawLeft
        ? rawLeft instanceof Date
          ? rawLeft.toISOString()
          : new Date(rawLeft).toISOString()
        : new Date().toISOString();
    }

    for (const peer of roomState.peers.values()) {
      this.#send<PeerLeftPayload>(peer.socket, {
        v: PROTOCOL_VERSION,
        type: 'room.peer_left',
        roomId,
        payload: {
          clientId: client.clientId,
          userId: client.userId,
          leftRoom: recordLeaveInDb,
          ...(leftAt ? { leftAt } : {}),
        },
      });
    }

    if (roomState.broadcasterClientId === client.clientId) {
      let nextPeer: ConnectedClient | undefined;
      for (const candidateId of roomState.rankedPeers) {
        const candidate = roomState.peers.get(candidateId);
        if (candidate) {
          nextPeer = candidate;
          break;
        }
      }
      if (!nextPeer) {
        nextPeer = roomState.peers.values().next().value as
          | ConnectedClient
          | undefined;
      }
      if (nextPeer) {
        roomState.epoch += 1;
        roomState.broadcasterClientId = nextPeer.clientId;
        roomState.lastBroadcasterChangeAtMs = this.#clock.performance.now();
        await this.#config.db.query(
          `UPDATE rooms
           SET broadcaster_epoch = $1,
               broadcaster_client_id = $2,
               updated_at = now()
           WHERE id = $3;`,
          [roomState.epoch, roomState.broadcasterClientId, roomId]
        );
        this.#broadcastBroadcasterAssigned(roomState);
      } else {
        roomState.broadcasterClientId = null;
        const frozenPlayTimeMs = this.#getRoomPlayTime(roomState);
        roomState.accumulatedPlayTimeMs = frozenPlayTimeMs;
        roomState.activeClockStartMs = null;
        this.#lastKnownPlayTimeMs.set(
          roomId,
          Math.max(this.#lastKnownPlayTimeMs.get(roomId) ?? 0, frozenPlayTimeMs)
        );
        await this.#config.db.query(
          `UPDATE rooms
           SET play_time_ms = GREATEST(play_time_ms, $1),
               broadcaster_client_id = NULL,
               updated_at = now()
           WHERE id = $2;`,
          [frozenPlayTimeMs, roomId]
        );
        if (roomState.peers.size === 0) {
          this.#rooms.delete(roomId);
          if (roomState.persistenceMode === 'p2p_only') {
            this.#scheduleEmptyP2pRoomCleanup(roomId);
          }
        }
      }
    } else if (roomState.peers.size === 0) {
      const frozenPlayTimeMs = this.#getRoomPlayTime(roomState);
      roomState.accumulatedPlayTimeMs = frozenPlayTimeMs;
      roomState.activeClockStartMs = null;
      this.#lastKnownPlayTimeMs.set(
        roomId,
        Math.max(this.#lastKnownPlayTimeMs.get(roomId) ?? 0, frozenPlayTimeMs)
      );
      if (roomState.expectedBroadcasterClientId !== null) {
        // Still waiting in post-restart grace period for the previous broadcaster;
        // preserve broadcaster_client_id until the grace timer expires.
        await this.#config.db.query(
          `UPDATE rooms SET play_time_ms = GREATEST(play_time_ms, $1), updated_at = now() WHERE id = $2;`,
          [frozenPlayTimeMs, roomId]
        );
      } else {
        await this.#config.db.query(
          `UPDATE rooms
           SET play_time_ms = GREATEST(play_time_ms, $1),
               broadcaster_client_id = NULL,
               updated_at = now()
           WHERE id = $2;`,
          [frozenPlayTimeMs, roomId]
        );
        if (roomState.peers.size === 0) {
          this.#rooms.delete(roomId);
          if (roomState.persistenceMode === 'p2p_only') {
            this.#scheduleEmptyP2pRoomCleanup(roomId);
          }
        }
      }
    }
    this.#broadcastStatsUpdate();
  }

  async #handleDisconnect(client: ConnectedClient): Promise<void> {
    if (client.closed) {
      return;
    }
    client.closed = true;
    this.#clearPendingHealthProbe(client);
    this.#clients.delete(client.clientId);
    if (this.#shuttingDown) {
      // Preserve rooms.broadcaster_client_id and broadcaster_epoch across
      // graceful server restarts so the restarted instance can wait for the
      // previous broadcaster to reconnect.
      client.rooms.clear();
      return;
    }
    const joinedRooms = Array.from(client.rooms);
    for (const roomId of joinedRooms) {
      await this.#removeClientFromRoom(client, roomId, false);
    }
    this.#broadcastStatsUpdate();
  }
}
