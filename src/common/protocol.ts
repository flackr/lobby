import type { AvatarConfig } from './avatar.ts';
import type {
  ApprovalLevel,
  RoomEventRecord,
  RoomEventType,
  RoomMember,
  RoomSummary,
  TurnPolicy,
  UserPublicKey,
} from './types.ts';

export const PROTOCOL_VERSION = 1;

export const DEFAULT_ICE_SERVERS: readonly RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

export const WS_CLOSE_UNSUPPORTED_VERSION = 4000;
export const WS_CLOSE_UNAUTHORIZED = 4001;
export const WS_CLOSE_FORBIDDEN = 4003;
export const WS_CLOSE_ROOM_CLOSED = 4010;

export interface WireMessage<T = unknown> {
  v: number;
  type: string;
  id?: string;
  roomId?: number;
  payload?: T;
}

export interface WelcomePayload {
  protocolVersion: number;
  serverTime: number;
  clientId: string;
  userId: number;
  username: string;
  alias: string;
  preferredColor?: string | null;
  avatar?: AvatarConfig | null;
  baseUrl: string | null;
  iceServers?: RTCIceServer[];
}

export interface PingPayload {
  clientSendTime: number;
  stats?: StatsReportPayload;
}

export interface PongPayload {
  clientSendTime: number;
  serverTime: number;
  roomTime?: number;
}

export interface RoomJoinPayload {
  code?: string;
  /** Optional current room play-time (ms) reported by a reconnecting client to prevent clock rewind after a server restart. */
  roomTime?: number;
}

export interface RoomUpdatePayload {
  description?: string | null;
  name?: string;
}

export interface RoomUpdatedPayload {
  room: RoomSummary;
}

export interface PeerDirectoryEntry {
  clientId: string;
  userId: number;
  username: string;
  alias: string;
  preferredColor?: string | null;
  avatar?: AvatarConfig | null;
  publicKeys: UserPublicKey[];
}

export interface TurnCredentialsPayload {
  iceServers: RTCIceServer[];
  /** Optional separate high-bandwidth TURN servers used exclusively for video when `scope.video` is true. */
  videoIceServers?: RTCIceServer[];
  /** Unix epoch timestamp (ms) when credentials expire, or null for static credentials. */
  expiresAt: number | null;
  /** Subsystems allowed to use these server-issued TURN credentials. */
  scope: TurnPolicy;
}

export interface RoomJoinedPayload {
  room: RoomSummary;
  roomTime: number;
  peers: PeerDirectoryEntry[];
  /** All room members (active and departed) from `room_users`, with `left_at` indicating departed members. */
  members?: RoomMember[];
  broadcasterClientId: string | null;
  epoch: number;
  lastSeq: number;
  snapshot: RoomEventRecord | null;
  events: RoomEventRecord[];
  /** Whether server WebSocket relay fallback (`signal.relay`) is allowed for this room's base_url policy. */
  relayAllowed?: boolean;
  /** Whether clients should immediately route over WS relay while negotiating direct WebRTC P2P in the background. */
  eagerRelay?: boolean;
  /** Server-issued TURN credentials and allowed scope for this room's base_url policy, when configured and permitted. */
  turn?: TurnCredentialsPayload;
}

export interface PeerLeftPayload {
  clientId: string;
  userId: number;
  /** True when the peer explicitly left the room (`room.leave`), false on transient disconnect. */
  leftRoom?: boolean;
  /** ISO timestamp when the member left the room (present when `leftRoom` is true). */
  leftAt?: string | null;
}

export interface SignalPayload {
  targetClientId: string;
  fromClientId?: string;
  data: RTCSessionDescriptionInit | RTCIceCandidateInit;
}

export interface RelayPayload {
  targetClientId: string;
  fromClientId?: string;
  channel: 'ordered' | 'eventual' | 'transient';
  data: unknown;
}

export interface BroadcasterAssignedPayload {
  broadcasterClientId: string | null;
  epoch: number;
  /** Authoritative room play-time (ms) at assignment time. */
  roomTime?: number;
  /** Highest ordered sequence number emitted by the retiring broadcaster on voluntary handoff. */
  handoffLastSeq?: number;
}

export interface BroadcasterTransferPayload {
  targetClientId: string;
  epoch: number;
  reason?: 'better-connectivity' | 'manual' | 'backgrounded';
  /** Highest ordered sequence number emitted by the retiring broadcaster before quiescing. */
  lastSeq?: number;
}

export interface BroadcasterUnresponsivePayload {
  broadcasterClientId?: string;
  epoch?: number;
}

export interface HealthPingPayload {
  probeId: string;
}

export interface HealthPongPayload {
  probeId: string;
}

export interface CommittedEventItem {
  seq: number;
  senderId: number;
  kid?: string | null;
  eventType?: RoomEventType;
  payload: unknown;
  signature?: string | null;
  eventTimestamp?: number;
}

export interface EventsCommitPayload {
  epoch: number;
  events: CommittedEventItem[];
}

export interface EventsCommittedPayload {
  epoch: number;
  lastSeq: number;
  persistedIds: (string | number)[];
}

export interface SnapshotCommitPayload {
  epoch: number;
  lastSeq: number;
  state: unknown;
  hlcWatermark?: unknown;
}

export interface SnapshotCommittedPayload {
  epoch: number;
  lastSeq: number;
  snapshotEventId: string | number;
}

export interface StatsReportPayload {
  epoch: number;
  intervalMs: number;
  p2pMessages: number;
  p2pBytes: number;
  mediaBytes?: number;
  /** Optional server-TURN-relayed data traffic reported by peers. */
  relayMessages?: number;
  relayBytes?: number;
  /** Optional server-TURN-relayed audio/video media traffic reported by peers. */
  relayMediaBytes?: number;
  activePeers?: number;
  /** Optional connectivity-ranked backup peer IDs (best first) for instant failover. */
  rankedPeers?: string[];
}

export interface LiveStatsPoint {
  bucket: number;
  timestamp: number;
  serverMessagesPerSec: number;
  serverBytesPerSec: number;
  p2pMessagesPerSec: number;
  p2pBytesPerSec: number;
  mediaBytesPerSec: number;
}

export interface ServerStatsPoint extends LiveStatsPoint {
  relayMessagesPerSec: number;
  relayBytesPerSec: number;
  relayMediaBytesPerSec: number;
}

export interface LiveStatsSnapshot {
  timestamp: number;
  uptimeMs: number;
  activeGames: number;
  activePlayers: number;
  connectedClients: number;
  serverMessagesTotal: number;
  serverBytesTotal: number;
  serverMessagesPerSec: number;
  serverBytesPerSec: number;
  p2pMessagesTotal: number;
  p2pBytesTotal: number;
  p2pMessagesPerSec: number;
  p2pBytesPerSec: number;
  mediaBytesTotal: number;
  mediaBytesPerSec: number;
  bucketIntervalMs?: number;
  history?: LiveStatsPoint[];
}

export interface BaseUrlStatsEntry {
  baseUrl: string;
  approvalLevel: ApprovalLevel;
  isDefaultPolicy: boolean;
  turnPolicy: TurnPolicy;
  isDefaultTurnPolicy: boolean;
  activeGames: number;
  activePlayers: number;
  serverMessagesTotal: number;
  serverBytesTotal: number;
  serverMessagesPerSec: number;
  serverBytesPerSec: number;
  relayMessagesTotal: number;
  relayBytesTotal: number;
  relayMessagesPerSec: number;
  relayBytesPerSec: number;
  relayMediaBytesTotal: number;
  relayMediaBytesPerSec: number;
  p2pMessagesTotal: number;
  p2pBytesTotal: number;
  p2pMessagesPerSec: number;
  p2pBytesPerSec: number;
  mediaBytesTotal: number;
  mediaBytesPerSec: number;
  storedRooms: number;
  storedEvents: number;
  storedBytes: number;
}

export interface ServerStatsSnapshot extends Omit<LiveStatsSnapshot, 'history'> {
  defaultApprovalLevel: ApprovalLevel;
  defaultTurnPolicy: TurnPolicy;
  turnConfigured: boolean;
  relayMessagesTotal: number;
  relayBytesTotal: number;
  relayMessagesPerSec: number;
  relayBytesPerSec: number;
  relayMediaBytesTotal: number;
  relayMediaBytesPerSec: number;
  storedRoomsTotal: number;
  storedEventsTotal: number;
  storedBytesTotal: number;
  byBaseUrl: BaseUrlStatsEntry[];
  history?: ServerStatsPoint[];
}

export interface AdminRoomPeerEntry {
  clientId: string;
  userId: number;
  username: string;
  alias: string;
  isBroadcaster: boolean;
}

export interface AdminRoomStatsEntry {
  id: number;
  code: string | null;
  name: string;
  description: string | null;
  url: string | null;
  baseUrl: string;
  creatorUserId: number;
  creatorAlias: string;
  visibility: string;
  persistenceMode: string;
  epoch: number;
  broadcasterClientId: string | null;
  playTimeMs: number;
  activePlayers: number;
  connectedPeers: number;
  peers: AdminRoomPeerEntry[];
  storedEvents: number;
  storedBytes: number;
  serverMessagesTotal: number;
  serverBytesTotal: number;
  serverBytesPerSec: number;
  relayMessagesTotal: number;
  relayBytesTotal: number;
  relayBytesPerSec: number;
  relayMediaBytesTotal: number;
  relayMediaBytesPerSec: number;
  p2pMessagesTotal: number;
  p2pBytesTotal: number;
  p2pBytesPerSec: number;
  mediaBytesTotal: number;
  mediaBytesPerSec: number;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface AdminOriginRoomsResponse {
  baseUrl: string;
  rooms: AdminRoomStatsEntry[];
}

export interface ErrorPayload {
  code: number;
  message: string;
}
