import {
  ACCESSORY_COLOR_PRESETS,
  buildAvatarParts,
  createDefaultAvatar,
  DEFAULT_PREFERRED_COLOR,
  EYE_IRIS_COLOR_PRESETS,
  HAIR_COLOR_PRESETS,
  HAIR_STYLES_WITH_LENGTH,
  isValidHexColor,
  normalizeHexColor,
  PREFERRED_COLOR_PRESETS,
  resolveAvatar,
  SKIN_AND_HEAD_COLOR_PRESETS,
  VALID_AVATAR_BANGS_STYLES,
  VALID_AVATAR_BEARD_STYLES,
  VALID_AVATAR_EYE_STYLES,
  VALID_AVATAR_EYEBROW_STYLES,
  VALID_AVATAR_GLASSES_STYLES,
  VALID_AVATAR_HAIR_STYLES,
  VALID_AVATAR_HAT_STYLES,
  VALID_AVATAR_HEAD_SHAPES,
  VALID_AVATAR_MOUSTACHE_STYLES,
  VALID_AVATAR_MOUTH_STYLES,
  VALID_AVATAR_SHOULDERS_STYLES,
  validateAvatarConfig,
  type AvatarBangsStyle,
  type AvatarBeardStyle,
  type AvatarConfig,
  type AvatarExpression,
  type AvatarEyebrowStyle,
  type AvatarEyeStyle,
  type AvatarGlassesStyle,
  type AvatarHairStyle,
  type AvatarHatStyle,
  type AvatarHeadShape,
  type AvatarMeshPart,
  type AvatarMoustacheStyle,
  type AvatarMouthStyle,
  type AvatarPartGroup,
  type AvatarPrimitiveShape,
  type AvatarShouldersStyle,
  type ParametricAvatarConfig,
  type ResolvedParametricAvatar,
} from '../common/avatar.ts';
import {
  createTalkingHead,
  renderAvatar2D,
  renderAvatarToDataUrl,
  type RenderAvatar2DOptions,
  type TalkingHeadController,
} from '../common/avatar_2d.ts';
import {
  createThreeAvatar,
  type CreateThreeAvatarOptions,
  type ThreeAvatarController,
  type ThreeNamespaceLike,
} from '../common/avatar_three.ts';
import {
  DEFAULT_BROADCASTER_MIN_ABSOLUTE_RTT_IMPROVEMENT_MS,
  DEFAULT_BROADCASTER_MIN_RELATIVE_RTT_IMPROVEMENT,
  evaluateBroadcasterElection,
  rankRelayPeers,
  selectBestRelayPeer,
  type BroadcasterCandidateScore,
  type BroadcasterElectionOptions,
  type BroadcasterEvaluationResult,
  type PeerConnectivityGraph,
  type RelayCandidateScore,
  type RelaySelectionOptions,
} from '../common/connectivity.ts';
import {
  bytesToBase64Url,
  canonicalize,
  generateSigningKeyPair,
  importPublicKey,
  signEnvelope,
  verifyEnvelope,
} from '../common/crypto.ts';
import {
  compareHlc,
  HybridLogicalClock,
  ServerTimeSync,
  type HlcTimestamp,
} from '../common/hlc.ts';
import {
  defaultClockAPI,
  type AudioContextLike,
  type ClockAPI,
  type MediaStreamLike,
  type RTCPeerConnectionConstructor,
  type WakeLockLike,
  type WakeLockSentinelLike,
  type WebSocketInterface,
} from '../common/interfaces.ts';
import {
  createLogger,
  NOOP_LOGGER,
  normalizeLogLevel,
  type LoggerInterface,
  type LogLevel,
} from '../common/logger.ts';
import {
  DEFAULT_ICE_SERVERS,
  PROTOCOL_VERSION,
  WS_CLOSE_ROOM_CLOSED,
  type BroadcasterAssignedPayload,
  type BroadcasterTransferPayload,
  type BroadcasterUnresponsivePayload,
  type CommittedEventItem,
  type ErrorPayload,
  type EventsCommittedPayload,
  type HealthPingPayload,
  type HealthPongPayload,
  type LiveStatsSnapshot,
  type PeerDirectoryEntry,
  type PeerLeftPayload,
  type PingPayload,
  type PongPayload,
  type RelayPayload,
  type RoomJoinedPayload,
  type RoomUpdatedPayload,
  type RoomUpdatePayload,
  type SignalPayload,
  type SnapshotCommittedPayload,
  type StatsReportPayload,
  type TurnCredentialsPayload,
  type WelcomePayload,
  type WireMessage,
} from '../common/protocol.ts';
import type {
  AuthScope,
  AuthTokenResponse,
  FriendEntry,
  KeyAlgorithm,
  PersistenceMode,
  RoomMember,
  RoomSummary,
  RoomVisibility,
  SigningMode,
  TurnPolicy,
  UserKeyBundle,
  UserPublicKey,
} from '../common/types.ts';
import {
  VALID_KEY_ALGORITHMS,
  VALID_SIGNING_MODES,
} from '../common/types.ts';
import { computePartialMeshNeighbors, PeerMesh } from './mesh.ts';
import { extractTurnUrls } from './rtc_stats.ts';
import {
  compareVersion,
  createPatch,
  RoomDisconnectedError,
  SharedState,
  StateConflictError,
  type AddMutationOptions,
  type ConsistencyMode,
  type ExpectedNodeVersion,
  type MutationOptions,
  type RoomDisconnectErrorCode,
  type SerializedSharedState,
  type SharedStateRoot,
  type StateChange,
  type StateChangeMeta,
  type StateChangeOp,
  type StateConflictErrorCode,
  type StateNode,
  type VersionStamp,
} from './sync.ts';
import {
  supportsCamera,
  supportsScreenShare,
  VideoChat,
  type ActiveVideoStream,
  type CameraFacingMode,
  type VideoCameraOptions,
  type VideoChatConfig,
  type VideoEventMap,
  type VideoScreenOptions,
  type VideoSourceKind,
} from './video.ts';
import {
  AdaptiveVadTracker,
  computeSpatialMix,
  enableOpusDtx,
  VoiceChat,
  type AdaptiveVadConfig,
  type AdaptiveVadSample,
  type PeerAudioSettings,
  type SpatialAudioConfig,
  type SpatialDistanceModel,
  type SpatialListenerState,
  type SpatialMixResult,
  type SpatialPosition,
  type VadMode,
  type VoiceChatConfig,
  type VoiceConnectionState,
  type VoiceConnectOptions,
  type VoiceEventMap,
  type VoicePeerState,
  type VoiceTransmissionMode,
} from './voice.ts';

export {
  DEFAULT_ICE_SERVERS,
  VALID_KEY_ALGORITHMS,
  VALID_SIGNING_MODES,
  canonicalize,
  generateSigningKeyPair,
  importPublicKey,
  signEnvelope,
  verifyEnvelope,
  createLogger,
  normalizeLogLevel,
  SharedState,
  RoomDisconnectedError,
  StateConflictError,
  compareVersion,
  createPatch,
  ServerTimeSync,
  HybridLogicalClock,
  compareHlc,
  PeerMesh,
  computePartialMeshNeighbors,
  evaluateBroadcasterElection,
  rankRelayPeers,
  selectBestRelayPeer,
  VoiceChat,
  AdaptiveVadTracker,
  computeSpatialMix,
  enableOpusDtx,
  VideoChat,
  supportsCamera,
  supportsScreenShare,
  DEFAULT_PREFERRED_COLOR,
  PREFERRED_COLOR_PRESETS,
  SKIN_AND_HEAD_COLOR_PRESETS,
  EYE_IRIS_COLOR_PRESETS,
  HAIR_COLOR_PRESETS,
  ACCESSORY_COLOR_PRESETS,
  VALID_AVATAR_HEAD_SHAPES,
  VALID_AVATAR_MOUTH_STYLES,
  VALID_AVATAR_EYE_STYLES,
  VALID_AVATAR_EYEBROW_STYLES,
  VALID_AVATAR_MOUSTACHE_STYLES,
  VALID_AVATAR_BEARD_STYLES,
  VALID_AVATAR_HAIR_STYLES,
  VALID_AVATAR_BANGS_STYLES,
  HAIR_STYLES_WITH_LENGTH,
  VALID_AVATAR_GLASSES_STYLES,
  VALID_AVATAR_HAT_STYLES,
  VALID_AVATAR_SHOULDERS_STYLES,
  isValidHexColor,
  normalizeHexColor,
  createDefaultAvatar,
  validateAvatarConfig,
  resolveAvatar,
  buildAvatarParts,
  renderAvatar2D,
  renderAvatarToDataUrl,
  createTalkingHead,
  createThreeAvatar,
};
export type {
  AvatarConfig,
  ParametricAvatarConfig,
  ResolvedParametricAvatar,
  AvatarExpression,
  AvatarHeadShape,
  AvatarMouthStyle,
  AvatarEyeStyle,
  AvatarEyebrowStyle,
  AvatarMoustacheStyle,
  AvatarBeardStyle,
  AvatarHairStyle,
  AvatarBangsStyle,
  AvatarGlassesStyle,
  AvatarHatStyle,
  AvatarShouldersStyle,
  AvatarPrimitiveShape,
  AvatarPartGroup,
  AvatarMeshPart,
  RenderAvatar2DOptions,
  TalkingHeadController,
  ThreeNamespaceLike,
  CreateThreeAvatarOptions,
  ThreeAvatarController,
  HlcTimestamp,
  ConsistencyMode,
  MutationOptions,
  AddMutationOptions,
  ExpectedNodeVersion,
  VersionStamp,
  StateChange,
  StateChangeOp,
  StateChangeMeta,
  RoomDisconnectErrorCode,
  StateConflictErrorCode,
  StateNode,
  SharedStateRoot,
  SerializedSharedState,
  AuthTokenResponse,
  FriendEntry,
  KeyAlgorithm,
  LiveStatsSnapshot,
  RoomSummary,
  RoomVisibility,
  PersistenceMode,
  SigningMode,
  PeerDirectoryEntry,
  VoiceTransmissionMode,
  VadMode,
  AdaptiveVadConfig,
  AdaptiveVadSample,
  VoiceConnectionState,
  SpatialDistanceModel,
  SpatialPosition,
  SpatialListenerState,
  SpatialAudioConfig,
  SpatialMixResult,
  PeerAudioSettings,
  VoicePeerState,
  VoiceConnectOptions,
  VoiceChatConfig,
  VoiceEventMap,
  VideoSourceKind,
  CameraFacingMode,
  VideoCameraOptions,
  VideoScreenOptions,
  ActiveVideoStream,
  VideoChatConfig,
  VideoEventMap,
  LogLevel,
  LoggerInterface,
  PeerConnectivityGraph,
  RelayCandidateScore,
  RelaySelectionOptions,
  BroadcasterCandidateScore,
  BroadcasterElectionOptions,
  BroadcasterEvaluationResult,
};

export type RoomConnectionStatus =
  | 'connected'
  | 'reconnecting'
  | 'disconnected';

export type RoomReconnectReason =
  | 'broadcaster-mesh-lost'
  | 'broadcaster-voice-lost'
  | 'server-ws-lost'
  | 'broadcaster-changed'
  | 'room-closed';

export interface RoomMemberEntry {
  userId: number;
  username: string;
  alias: string;
  preferredColor: string | null;
  avatar: AvatarConfig | null;
  joinedAt: string;
  /** ISO timestamp when this member explicitly left the room, or `null` if still a member. */
  leftAt: string | null;
  /** True while the member has not explicitly left (`leftAt === null`). */
  active: boolean;
  /** True if the member currently has at least one live WebSocket/mesh peer in the room. */
  connected: boolean;
  /** Live `clientId`s currently connected for this member (empty if offline or left). */
  clientIds: string[];
}

export interface RoomConnectionEvent {
  status: RoomConnectionStatus;
  reason?: RoomReconnectReason;
  broadcasterClientId: string | null;
  epoch: number;
  attempt: number;
}

export interface RoomStateDivergedEvent {
  /** Highest ordered sequence number tentatively applied locally before divergence. */
  localLastSeq: number;
  /** Highest sequence number confirmed persisted before the disconnect. */
  previousPersistedSeq: number;
  /** Authoritative sequence number currently persisted on the server. */
  serverLastSeq: number;
  /** Current authoritative broadcaster clientId. */
  broadcasterClientId: string | null;
  /** Current authoritative broadcaster epoch. */
  epoch: number;
}

export interface PeerPingUpdateEvent {
  clientId: string;
  userId?: number;
  rttMs: number | null;
  pings: Record<string, number>;
}

interface PeerPingWire {
  __lobbyPing: 'time';
  t: number;
  d?: Record<string, number>;
  /** Optional list of peer clientIds currently connected via server relay (omitted when all direct). */
  r?: string[];
  /** Optional flag set to 1 when the sender's tab/document is currently hidden. */
  h?: 1;
}

const DEFAULT_MAX_PEER_PING_BYTES = 900;

export interface RoomDescriptionChange {
  op: 'set' | 'sync';
  value: string | null;
  previousValue: string | null;
  source: 'local' | 'remote';
  fromClientId?: string;
  fromUserId?: number;
}

export interface SyncedRoomDescription {
  get(): string | null;
  set(value: string | null): Promise<void>;
  on(
    listener: (
      node: SyncedRoomDescription,
      change: RoomDescriptionChange
    ) => void
  ): () => void;
}

interface RoomDescriptionSetWire {
  __lobbyRoomMeta: 'description.set';
  reqId?: string;
  value: string | null;
  hlc: HlcTimestamp;
  fromClientId: string;
  fromUserId: number;
}

interface RoomDescriptionAckWire {
  __lobbyRoomMeta: 'description.ack';
  reqId: string;
  value: string | null;
  hlc: HlcTimestamp | null;
}

export interface LobbyClientConfig {
  serverUrl: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  WebSocket?: new (
    url: string,
    protocols?: string | string[]
  ) => WebSocketInterface;
  RTCPeerConnection?: RTCPeerConnectionConstructor;
  iceServers?: RTCIceServer[];
  rtcConfiguration?: RTCConfiguration;
  /**
   * Optional application-supplied TURN server(s) (or async credential provider).
   * Merged with Lobby's STUN servers and never restricted by server `base_url_policies`.
   */
  turnServers?:
    | RTCIceServer[]
    | (() => RTCIceServer[] | Promise<RTCIceServer[]>);
  /** Optional subsystem scope for application-supplied `turnServers` (defaults to data, audio, video all enabled). */
  turnScope?: Partial<TurnPolicy>;
  /** Automatically refresh expiring server TURN credentials before TTL expiry (defaults to true in browsers). */
  autoTurnRefresh?: boolean;
  clock?: ClockAPI;
  crypto?: Crypto;
  snapshotIntervalMs?: number;
  snapshotEventThreshold?: number;
  autoSnapshotTimer?: boolean;
  statsReportIntervalMs?: number;
  autoStatsReporting?: boolean;
  broadcasterOnlyWs?: boolean;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
  maxReconnectAttempts?: number;
  reconnectStepTimeoutMs?: number;
  maxUnpersistedEvents?: number;
  maxFutureEventualOps?: number;
  confirmationStallTimeoutMs?: number;
  eventualAckCoalesceMs?: number;
  broadcasterConnectWatchdogMs?: number;
  backgroundHandoffDelayMs?: number;
  isDocumentHidden?: () => boolean;
  onVisibilityChange?: (callback: () => void) => () => void;
  wsKeepaliveIntervalMs?: number;
  /**
   * Grace window (ms) to let a transiently `'disconnected'` WebRTC peer
   * connection self-heal before tearing it down (default 5000; 0 disables).
   */
  meshDisconnectedGraceMs?: number;
  /**
   * Backed-off delays (ms) for retrying direct WebRTC upgrades while a peer is
   * running on server WS relay (defaults to `[5000, 15000, 30000, 60000, 120000]`
   * in browsers, `[]` in Node unless configured).
   */
  meshRelayUpgradeRetryDelaysMs?: readonly number[];
  /**
   * Keep the device screen awake via the Screen Wake Lock API while joined in a
   * room (default: `true`). Set to `false` for non-gaming apps (such as shared
   * documents) that prefer letting the screen sleep and resyncing on wake.
   */
  keepAwake?: boolean;
  /** Optional injectable Screen Wake Lock provider (defaults to `navigator.wakeLock`). */
  wakeLock?: WakeLockLike;
  peerPingIntervalMs?: number;
  maxPeerPingBytes?: number;
  mediaConnectTimeoutMs?: number;
  mediaRetryBaseDelayMs?: number;
  mediaMaxDirectRetries?: number;
  autoBroadcasterElection?: boolean;
  broadcasterSwitchCooldownMs?: number;
  broadcasterSwitchConfirmations?: number;
  broadcasterMinRttImprovementRatio?: number;
  broadcasterMinRttImprovementMs?: number;
  logLevel?: LogLevel;
  logger?: LoggerInterface;
  partialMeshThreshold?: number;
  partialMeshDegree?: number;
  /** Persist authenticated sessions across page reloads (defaults to false). */
  persistSession?: boolean;
  /** Custom key/value storage for persisted session metadata (defaults to localStorage). */
  sessionStorage?: StorageLike;
  /** Custom async CryptoKey store for non-extractable signing keys (defaults to IndexedDB in browsers). */
  keyStore?: KeyStoreLike;
  /** Preferred signing key algorithm (`'auto'` uses Ed25519 when supported and falls back to ECDSA-P256). */
  keyAlgorithm?: KeyAlgorithm | 'auto';
  getUserMedia?: (constraints: {
    audio?: boolean | MediaTrackConstraints;
    video?: boolean | MediaTrackConstraints;
  }) => Promise<MediaStreamLike>;
  getDisplayMedia?: (constraints: {
    audio?: boolean | MediaTrackConstraints;
    video?: boolean | MediaTrackConstraints;
  }) => Promise<MediaStreamLike>;
  createAudioContext?: () => AudioContextLike;
}

export interface RestoreSessionOptions {
  storage?: StorageLike;
  keyStore?: KeyStoreLike;
  verify?: boolean;
}

export interface LogoutOptions {
  storage?: StorageLike;
  keyStore?: KeyStoreLike;
  revokeRemote?: boolean;
}

export interface CreateRoomOptions {
  name: string;
  description?: string;
  visibility?: RoomVisibility;
  persistenceMode?: PersistenceMode;
  /** Per-message signing mode for this room (`'all' | 'ordered' | 'none'`, default `'all'`). */
  signingMode?: SigningMode;
  url?: string;
  code?: string;
}

export interface JoinRoomOptions {
  roomId?: number;
  code?: string;
  /** Optional per-room application-supplied TURN server(s) or async credential provider (unrestricted by server policy). */
  turnServers?:
    | RTCIceServer[]
    | (() => RTCIceServer[] | Promise<RTCIceServer[]>);
  /** Optional subsystem scope for application-supplied `turnServers` (defaults to data, audio, video all enabled). */
  turnScope?: Partial<TurnPolicy>;
  /**
   * Override whether to acquire a Screen Wake Lock while in this room
   * (defaults to `LobbyClientConfig.keepAwake`, which defaults to `true`).
   */
  keepAwake?: boolean;
}

export interface AuthorizeUrlOptions {
  redirectUri?: string;
  scopes: AuthScope[];
  baseUrl?: string;
  state?: string;
  mode?: 'redirect' | 'popup';
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface KeyStoreLike {
  get(key: string): Promise<CryptoKey | null>;
  set(key: string, value: CryptoKey): Promise<void>;
  delete(key: string): Promise<void>;
}

export class MemoryKeyStore implements KeyStoreLike {
  #keys: Map<string, CryptoKey> = new Map();

  async get(key: string): Promise<CryptoKey | null> {
    return this.#keys.get(key) ?? null;
  }

  async set(key: string, value: CryptoKey): Promise<void> {
    this.#keys.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.#keys.delete(key);
  }
}

export class IndexedDBKeyStore implements KeyStoreLike {
  #dbName: string;
  #storeName: string;
  #dbPromise: Promise<IDBDatabase | null> | null = null;

  constructor(
    dbName: string = 'lobby-signing-keys',
    storeName: string = 'keys'
  ) {
    this.#dbName = dbName;
    this.#storeName = storeName;
  }

  #open(): Promise<IDBDatabase | null> {
    if (this.#dbPromise) {
      return this.#dbPromise;
    }
    if (typeof indexedDB === 'undefined') {
      this.#dbPromise = Promise.resolve(null);
      return this.#dbPromise;
    }
    this.#dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(this.#dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(this.#storeName)) {
            db.createObjectStore(this.#storeName);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return this.#dbPromise;
  }

  async get(key: string): Promise<CryptoKey | null> {
    const db = await this.#open();
    if (!db) return null;
    return new Promise<CryptoKey | null>((resolve) => {
      try {
        const tx = db.transaction(this.#storeName, 'readonly');
        const req = tx.objectStore(this.#storeName).get(key);
        req.onsuccess = () =>
          resolve((req.result as CryptoKey | undefined) ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async set(key: string, value: CryptoKey): Promise<void> {
    const db = await this.#open();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(this.#storeName, 'readwrite');
        tx.objectStore(this.#storeName).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async delete(key: string): Promise<void> {
    const db = await this.#open();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(this.#storeName, 'readwrite');
        tx.objectStore(this.#storeName).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}

export interface RedirectAuthOptions extends AuthorizeUrlOptions {
  storage?: StorageLike;
  navigate?: (url: string) => void;
}

export interface RedirectCallbackOptions {
  url?: string;
  storage?: StorageLike;
  clearQueryParams?: boolean;
}

export interface PopupAuthOptions extends AuthorizeUrlOptions {
  openPopup?: (url: string) => { close?: () => void } | null;
  messageTarget?: {
    addEventListener(
      type: 'message',
      listener: (event: MessageEvent) => void
    ): void;
    removeEventListener(
      type: 'message',
      listener: (event: MessageEvent) => void
    ): void;
  };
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
  #baseRtcConfiguration: RTCConfiguration;
  #dataRtcConfiguration: RTCConfiguration;
  #audioRtcConfiguration: RTCConfiguration;
  #videoRtcConfiguration: RTCConfiguration;
  #serverTurn: TurnCredentialsPayload | null = null;
  #clientTurnServers: RTCIceServer[] = [];
  #clientTurnProvider?: () => RTCIceServer[] | Promise<RTCIceServer[]>;
  #clientTurnScope: TurnPolicy;
  #serverClockBaseMs: number;
  #serverClockAnchorPerfMs: number;
  #autoTurnRefresh: boolean;
  #turnRefreshTimerId: number | null = null;
  #mesh: PeerMesh;
  #voice: VoiceChat;
  #video: VideoChat;

  #broadcasterClientId: string | null;
  #epoch: number;
  #relayAllowed: boolean;
  #eagerRelay: boolean;
  #broadcasterOnlyWs: boolean;
  #statsReportIntervalMs: number;
  #autoStatsReporting: boolean;
  #statsTimerId: number | null = null;
  #pendingP2pMessages: number = 0;
  #pendingP2pBytes: number = 0;
  #pendingMediaBytes: number = 0;
  #pendingRelayMessages: number = 0;
  #pendingRelayBytes: number = 0;
  #pendingRelayMediaBytes: number = 0;
  #detached: boolean = false;
  #deferredDetachRequested: boolean = false;
  #reconnecting: boolean = false;
  #connectionStatus: RoomConnectionStatus = 'connected';
  #reconnectBaseDelayMs: number;
  #reconnectMaxDelayMs: number;
  #maxReconnectAttempts: number;
  #reconnectStepTimeoutMs: number;
  #broadcasterConnectWatchdogMs: number;
  #broadcasterWatchdogTimerId: number | null = null;
  #peerReconnectTimers: Map<string, number> = new Map();
  #peerReconnectAttempts: Map<string, number> = new Map();
  #backgroundHandoffDelayMs: number;
  #backgroundHandoffTimerId: number | null = null;
  #isDocumentHidden: () => boolean;
  #unsubVisibilityChange: (() => void) | null = null;
  #remoteHiddenPeers: Set<string> = new Set();
  #wsKeepaliveIntervalMs: number;
  #keepaliveTimerId: number | null = null;
  #keepaliveInFlight: boolean = false;
  #keepAwake: boolean;
  #wakeLock: WakeLockLike | null;
  #wakeLockSentinel: WakeLockSentinelLike | null = null;
  #wakeLockRequestInFlight: boolean = false;
  #onWindowPageShow: (() => void) | null = null;
  #peerPingIntervalMs: number;
  #maxPeerPingBytes: number;
  #peerPingTimerId: number | null = null;
  #peerPingSliceOffset: number = 0;
  #localRawDeltas: Map<string, number> = new Map();
  #remoteRawDeltas: Map<string, Map<string, number>> = new Map();
  #remoteRelayedPeers: Map<string, Set<string>> = new Map();
  #peerPings: Map<string, number> = new Map();
  #peerPingListeners: Set<(event: PeerPingUpdateEvent) => void> = new Set();
  #autoBroadcasterElection: boolean;
  #broadcasterSwitchCooldownMs: number;
  #broadcasterSwitchConfirmations: number;
  #broadcasterMinRttImprovementRatio: number;
  #broadcasterMinRttImprovementMs: number;
  #lastBroadcasterChangeAtMs: number;
  #broadcasterCandidateStreak: { clientId: string; count: number } | null =
    null;
  #broadcasterTransferInFlight: boolean = false;
  #reconnectTimerId: number | null = null;
  #cancelReconnectDelay: (() => void) | null = null;
  #pendingRecoveryReason: RoomReconnectReason | null = null;
  #logger: LoggerInterface;
  #onWindowOnline: (() => void) | null = null;

  #reqCounter: number = 0;
  #pendingRequests: Map<
    string,
    {
      resolve: (msg: WireMessage) => void;
      reject: (err: Error) => void;
      timerId: number | null;
    }
  > = new Map();
  #state: SharedState;
  #broadcasterListeners: Set<
    (broadcasterClientId: string | null, epoch: number) => void
  > = new Set();
  #connectionListeners: Set<(event: RoomConnectionEvent) => void> = new Set();
  #stateDivergedListeners: Set<(event: RoomStateDivergedEvent) => void> =
    new Set();
  #broadcasterAssignWaiter: ((clientId: string | null) => void) | null = null;
  #leaveListeners: Set<() => void> = new Set();
  #memberListeners: Set<(members: RoomMemberEntry[]) => void> = new Set();
  #members: Map<
    number,
    {
      userId: number;
      username: string;
      alias: string;
      preferredColor: string | null;
      avatar: AvatarConfig | null;
      joinedAt: string;
      leftAt: string | null;
    }
  > = new Map();
  #knownUserPublicKeys: Map<number, UserPublicKey[]> = new Map();
  #leaveRoomHttp: (() => Promise<void>) | null = null;
  #descriptionValue: string | null = null;
  #descriptionPersistedValue: string | null = null;
  #descriptionHlc: HlcTimestamp | null = null;
  #descriptionListeners: Set<
    (node: SyncedRoomDescription, change: RoomDescriptionChange) => void
  > = new Set();
  #descriptionNode: SyncedRoomDescription;
  #descReqCounter: number = 0;
  #pendingDescRequests: Map<
    string,
    {
      reqId: string;
      value: string | null;
      hlc: HlcTimestamp;
      resolve: () => void;
      reject: (err: Error) => void;
    }
  > = new Map();
  #pendingRemoteDescAcks: Array<{ toClientId: string; reqId: string }> = [];
  #descriptionPersistInFlight: boolean = false;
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
    RTCPeerConnection: RTCPeerConnectionConstructor;
    rtcConfiguration?: RTCConfiguration;
    clientTurnServers?: RTCIceServer[];
    clientTurnProvider?: () => RTCIceServer[] | Promise<RTCIceServer[]>;
    clientTurnScope?: Partial<TurnPolicy>;
    autoTurnRefresh?: boolean;
    snapshotIntervalMs: number;
    snapshotEventThreshold: number;
    autoSnapshotTimer: boolean;
    statsReportIntervalMs: number;
    autoStatsReporting: boolean;
    broadcasterOnlyWs: boolean;
    reconnectBaseDelayMs: number;
    reconnectMaxDelayMs: number;
    maxReconnectAttempts: number;
    reconnectStepTimeoutMs: number;
    maxUnpersistedEvents?: number;
    maxFutureEventualOps?: number;
    confirmationStallTimeoutMs?: number;
    eventualAckCoalesceMs?: number;
    broadcasterConnectWatchdogMs: number;
    backgroundHandoffDelayMs: number;
    isDocumentHidden?: () => boolean;
    onVisibilityChange?: (callback: () => void) => () => void;
    wsKeepaliveIntervalMs: number;
    meshDisconnectedGraceMs?: number;
    meshRelayUpgradeRetryDelaysMs?: readonly number[];
    keepAwake: boolean;
    wakeLock?: WakeLockLike;
    peerPingIntervalMs: number;
    maxPeerPingBytes: number;
    mediaConnectTimeoutMs?: number;
    mediaRetryBaseDelayMs?: number;
    mediaMaxDirectRetries?: number;
    autoBroadcasterElection: boolean;
    broadcasterSwitchCooldownMs: number;
    broadcasterSwitchConfirmations: number;
    broadcasterMinRttImprovementRatio: number;
    broadcasterMinRttImprovementMs: number;
    logger?: LoggerInterface;
    partialMeshThreshold?: number;
    partialMeshDegree?: number;
    getUserMedia?: (constraints: {
      audio?: boolean | MediaTrackConstraints;
      video?: boolean | MediaTrackConstraints;
    }) => Promise<MediaStreamLike>;
    getDisplayMedia?: (constraints: {
      audio?: boolean | MediaTrackConstraints;
      video?: boolean | MediaTrackConstraints;
    }) => Promise<MediaStreamLike>;
    createAudioContext?: () => AudioContextLike;
    leaveRoomHttp?: () => Promise<void>;
    onLeave?: () => void;
    earlyMessages?: string[];
    detachEarlyBuffer?: () => void;
  }) {
    this.#ws = params.ws;
    this.#wsBaseUrl = params.wsBaseUrl;
    this.#token = params.token;
    this.#roomCode = params.roomCode;
    this.#WebSocketCtor = params.WebSocket;
    this.#room = params.joined.room;
    this.#descriptionValue = params.joined.room.description ?? null;
    this.#descriptionPersistedValue = this.#descriptionValue;
    this.#descriptionNode = {
      get: () => this.#descriptionValue,
      set: (value: string | null) => this.#setDescription(value),
      on: (listener) => {
        this.#descriptionListeners.add(listener);
        return () => this.#descriptionListeners.delete(listener);
      },
    };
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
    if (this.#broadcasterClientId === null) {
      // Server is in post-restart grace period waiting for the previous broadcaster.
      this.#connectionStatus = 'reconnecting';
    }
    this.#relayAllowed = params.joined.relayAllowed ?? true;
    this.#eagerRelay = Boolean(this.#relayAllowed && params.joined.eagerRelay);
    this.#broadcasterOnlyWs = params.broadcasterOnlyWs;
    this.#reconnectBaseDelayMs = params.reconnectBaseDelayMs;
    this.#reconnectMaxDelayMs = params.reconnectMaxDelayMs;
    this.#maxReconnectAttempts = params.maxReconnectAttempts;
    this.#reconnectStepTimeoutMs = params.reconnectStepTimeoutMs;
    this.#broadcasterConnectWatchdogMs = params.broadcasterConnectWatchdogMs;
    this.#backgroundHandoffDelayMs = params.backgroundHandoffDelayMs;
    this.#isDocumentHidden =
      params.isDocumentHidden ??
      (() =>
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden');
    this.#wsKeepaliveIntervalMs = params.wsKeepaliveIntervalMs;
    this.#keepAwake = params.keepAwake;
    this.#wakeLock =
      params.wakeLock ??
      (typeof navigator !== 'undefined' &&
      'wakeLock' in navigator &&
      navigator.wakeLock &&
      typeof (navigator.wakeLock as unknown as WakeLockLike).request ===
        'function'
        ? (navigator.wakeLock as unknown as WakeLockLike)
        : null);
    this.#leaveRoomHttp = params.leaveRoomHttp ?? null;
    if (params.onLeave) {
      this.#leaveListeners.add(params.onLeave);
    }
    this.#peerPingIntervalMs = params.peerPingIntervalMs;
    this.#maxPeerPingBytes = params.maxPeerPingBytes;
    this.#autoBroadcasterElection = params.autoBroadcasterElection;
    this.#broadcasterSwitchCooldownMs = params.broadcasterSwitchCooldownMs;
    this.#broadcasterSwitchConfirmations =
      params.broadcasterSwitchConfirmations;
    this.#broadcasterMinRttImprovementRatio =
      params.broadcasterMinRttImprovementRatio;
    this.#broadcasterMinRttImprovementMs =
      params.broadcasterMinRttImprovementMs;
    this.#lastBroadcasterChangeAtMs = this.#clock.performance.now();
    this.#logger = params.logger ?? NOOP_LOGGER;
    this.#statsReportIntervalMs = params.statsReportIntervalMs;
    this.#autoStatsReporting = params.autoStatsReporting;

    const resolvedIceServers =
      params.rtcConfiguration?.iceServers ??
      (params.welcome.iceServers && params.welcome.iceServers.length > 0
        ? params.welcome.iceServers
        : DEFAULT_ICE_SERVERS.map((server) => ({ ...server })));
    this.#baseRtcConfiguration = {
      ...params.rtcConfiguration,
      iceServers: resolvedIceServers.map((s) => ({
        ...s,
        urls: Array.isArray(s.urls) ? [...s.urls] : s.urls,
      })),
    };
    this.#serverTurn = params.joined.turn ?? null;
    this.#clientTurnServers = (params.clientTurnServers ?? []).map((s) => ({
      ...s,
      urls: Array.isArray(s.urls) ? [...s.urls] : s.urls,
    }));
    this.#clientTurnProvider = params.clientTurnProvider;
    this.#clientTurnScope = {
      data: params.clientTurnScope?.data ?? true,
      audio: params.clientTurnScope?.audio ?? true,
      video: params.clientTurnScope?.video ?? true,
    };
    this.#serverClockBaseMs = params.welcome.serverTime;
    this.#serverClockAnchorPerfMs = this.#clock.performance.now();
    this.#autoTurnRefresh =
      params.autoTurnRefresh ?? typeof window !== 'undefined';

    const scoped = this.#computeScopedRtcConfigs();
    this.#dataRtcConfiguration = scoped.data.config;
    this.#audioRtcConfiguration = scoped.audio.config;
    this.#videoRtcConfiguration = scoped.video.config;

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
      rtcConfiguration: this.#dataRtcConfiguration,
      serverTurnUrls: scoped.data.serverTurnUrls,
      crypto: this.#crypto,
      partialMeshThreshold: params.partialMeshThreshold,
      partialMeshDegree: params.partialMeshDegree,
      sendSignal: (type, targetClientId, data) => {
        if (!this.isServerWsConnected) {
          return false;
        }
        this.#sendWs<SignalPayload>({
          v: PROTOCOL_VERSION,
          type,
          roomId: this.#room.id,
          payload: { targetClientId, data },
        });
        return true;
      },
      sendRelay: (targetClientId, channel, data) => {
        this.#sendWs<RelayPayload>({
          v: PROTOCOL_VERSION,
          type: 'signal.relay',
          roomId: this.#room.id,
          payload: { targetClientId, channel, data },
        });
      },
      canRelay: () =>
        this.#relayAllowed && Boolean(this.#ws && this.#ws.readyState === 1),
      eagerRelay: this.#eagerRelay,
      clock: this.#clock,
      disconnectedGraceMs: params.meshDisconnectedGraceMs,
      relayUpgradeRetryDelaysMs: params.meshRelayUpgradeRetryDelaysMs,
      logger: this.#logger.child ? this.#logger.child('mesh') : this.#logger,
    });

    const selectRelayPeer = (
      originClientId: string,
      targetClientId: string,
      eligibleRelayIds: readonly string[],
      excludeIds: ReadonlySet<string>
    ): string | null => {
      const eligibleSet = new Set(eligibleRelayIds);
      return selectBestRelayPeer(
        originClientId,
        targetClientId,
        this.#buildConnectivityGraph(),
        {
          broadcasterClientId: this.#broadcasterClientId,
          isEligibleRelay: (id) => eligibleSet.has(id),
          excludeIds,
        }
      );
    };

    this.#voice = new VoiceChat({
      localClientId: this.#clientId,
      mesh: this.#mesh,
      clock: this.#clock,
      RTCPeerConnection: params.RTCPeerConnection,
      rtcConfiguration: this.#audioRtcConfiguration,
      serverTurnUrls: scoped.audio.serverTurnUrls,
      getUserMedia: params.getUserMedia,
      createAudioContext: params.createAudioContext,
      connectTimeoutMs: params.mediaConnectTimeoutMs,
      retryBaseDelayMs: params.mediaRetryBaseDelayMs,
      maxDirectRetries: params.mediaMaxDirectRetries,
      selectRelayPeer,
      logger: this.#logger.child ? this.#logger.child('voice') : this.#logger,
    });

    this.#video = new VideoChat({
      localClientId: this.#clientId,
      mesh: this.#mesh,
      clock: this.#clock,
      RTCPeerConnection: params.RTCPeerConnection,
      rtcConfiguration: this.#videoRtcConfiguration,
      serverTurnUrls: scoped.video.serverTurnUrls,
      getUserMedia: params.getUserMedia,
      getDisplayMedia: params.getDisplayMedia,
      connectTimeoutMs: params.mediaConnectTimeoutMs,
      retryBaseDelayMs: params.mediaRetryBaseDelayMs,
      maxDirectRetries: params.mediaMaxDirectRetries,
      selectRelayPeer,
      logger: this.#logger.child ? this.#logger.child('video') : this.#logger,
    });

    params.detachEarlyBuffer?.();
    this.#attachWsListeners(this.#ws);

    this.#mesh.onMessage((fromClientId, _channel, data) => {
      if (this.#left || !data || typeof data !== 'object') {
        return;
      }
      if (
        '__lobbyPing' in data &&
        (data as { __lobbyPing?: string }).__lobbyPing === 'time'
      ) {
        this.#handlePeerPingMessage(fromClientId, data);
        return;
      }
      if ('__lobbyRoomMeta' in data) {
        this.#handleRoomMetaMessage(fromClientId, data);
        return;
      }
      if (
        '__lobbyPeerProfile' in data &&
        (data as { __lobbyPeerProfile?: string }).__lobbyPeerProfile ===
          'updated'
      ) {
        const sender = this.#mesh.getPeerEntry(fromClientId);
        if (!sender) {
          return;
        }
        const sanitized = this.#sanitizeProfileUpdate(
          data as { preferredColor?: unknown; avatar?: unknown }
        );
        if (sanitized) {
          this.#applyPeerProfileUpdate(sender.userId, sanitized);
        }
        return;
      }
      if (
        '__lobbyBroadcaster' in data &&
        (data as { __lobbyBroadcaster?: string }).__lobbyBroadcaster ===
          'handoff'
      ) {
        const notice = data as {
          broadcasterClientId?: unknown;
          epoch?: unknown;
          handoffLastSeq?: unknown;
        };
        if (
          fromClientId === this.#broadcasterClientId &&
          typeof notice.broadcasterClientId === 'string' &&
          notice.broadcasterClientId &&
          notice.broadcasterClientId !== fromClientId &&
          typeof notice.epoch === 'number' &&
          Number.isInteger(notice.epoch) &&
          notice.epoch > this.#epoch
        ) {
          this.#applyBroadcasterAssignment({
            broadcasterClientId: notice.broadcasterClientId,
            epoch: notice.epoch,
            ...(typeof notice.handoffLastSeq === 'number'
              ? { handoffLastSeq: notice.handoffLastSeq }
              : {}),
          });
        }
        return;
      }
      if (
        '__lobbyStats' in data &&
        (data as { __lobbyStats?: string }).__lobbyStats === 'p2p'
      ) {
        const report = data as {
          messages?: number;
          bytes?: number;
          mediaBytes?: number;
          relayMessages?: number;
          relayBytes?: number;
          relayMediaBytes?: number;
        };
        const msgs =
          typeof report.messages === 'number' &&
          Number.isFinite(report.messages) &&
          report.messages > 0
            ? Math.floor(report.messages)
            : 0;
        const bytes =
          typeof report.bytes === 'number' &&
          Number.isFinite(report.bytes) &&
          report.bytes > 0
            ? Math.floor(report.bytes)
            : 0;
        const mediaBytes =
          typeof report.mediaBytes === 'number' &&
          Number.isFinite(report.mediaBytes) &&
          report.mediaBytes > 0
            ? Math.floor(report.mediaBytes)
            : 0;
        const relayMessages =
          typeof report.relayMessages === 'number' &&
          Number.isFinite(report.relayMessages) &&
          report.relayMessages > 0
            ? Math.floor(report.relayMessages)
            : 0;
        const relayBytes =
          typeof report.relayBytes === 'number' &&
          Number.isFinite(report.relayBytes) &&
          report.relayBytes > 0
            ? Math.floor(report.relayBytes)
            : 0;
        const relayMediaBytes =
          typeof report.relayMediaBytes === 'number' &&
          Number.isFinite(report.relayMediaBytes) &&
          report.relayMediaBytes > 0
            ? Math.floor(report.relayMediaBytes)
            : 0;
        this.#pendingP2pMessages += msgs;
        this.#pendingP2pBytes += bytes;
        this.#pendingMediaBytes += mediaBytes;
        this.#pendingRelayMessages += relayMessages;
        this.#pendingRelayBytes += relayBytes;
        this.#pendingRelayMediaBytes += relayMediaBytes;
      }
    });

    this.#mesh.onPeerReady((peer) => {
      if (this.#left) return;
      this.#sendPeerPingTo(peer.clientId);
      if (this.#descriptionHlc !== null) {
        const syncMsg: RoomDescriptionSetWire = {
          __lobbyRoomMeta: 'description.set',
          value: this.#descriptionValue,
          hlc: this.#descriptionHlc,
          fromClientId: this.#clientId,
          fromUserId: this.#userId,
        };
        this.#mesh.sendTo(peer.clientId, 'eventual', syncMsg);
      }
      if (
        !this.isBroadcaster &&
        peer.clientId === this.#broadcasterClientId &&
        this.#pendingDescRequests.size > 0
      ) {
        this.#onDescriptionBroadcasterSync();
      }
      this.#clearPeerReconnect(peer.clientId, true);
      if (
        !this.#reconnecting &&
        this.#connectionStatus !== 'connected' &&
        peer.clientId === this.#broadcasterClientId
      ) {
        this.#setConnectionStatus('connected', undefined, 0);
      }
      if (peer.clientId === this.#broadcasterClientId) {
        this.#clearBroadcasterConnectWatchdog();
      }
    });

    this.#mesh.onPeerUpgraded((peer) => {
      if (this.#left) return;
      this.#clearPeerReconnect(peer.clientId, true);
      this.#sendPeerPingTo(peer.clientId);
      if (
        this.#deferredDetachRequested &&
        !this.isBroadcaster &&
        this.#mesh.getRelayedPeerIds().length === 0
      ) {
        this.detachServerWs();
      }
    });

    this.#mesh.onPeerLeft((leftClientId) => {
      this.#clearPeerPing(leftClientId);
      this.#clearPeerReconnect(leftClientId, true);
      if (
        this.#deferredDetachRequested &&
        !this.#left &&
        !this.isBroadcaster &&
        this.#mesh.getRelayedPeerIds().length === 0
      ) {
        this.detachServerWs();
      }
    });

    this.#mesh.onPeerDisconnected((disconnectedClientId) => {
      this.#clearPeerPing(disconnectedClientId);
      this.#logger.warn('mesh peer disconnected', {
        disconnectedClientId,
        broadcasterClientId: this.#broadcasterClientId,
        localClientId: this.#clientId,
      });
      if (this.#left) return;
      if (
        disconnectedClientId === this.#broadcasterClientId &&
        this.#broadcasterClientId !== this.#clientId
      ) {
        void this.#recoverBroadcasterConnection('broadcaster-mesh-lost');
      } else if (
        this.#mesh.getPeerEntry(disconnectedClientId) &&
        (this.isServerWsConnected ||
          this.#mesh.canForwardSignalTo(disconnectedClientId)) &&
        (this.isBroadcaster || this.#clientId < disconnectedClientId)
      ) {
        this.#schedulePeerReconnect(disconnectedClientId);
      }
    });

    this.#voice.on('peerconnectionlost', (lostClientId, state) => {
      this.#logger.warn('voice peer connection lost', {
        lostClientId,
        state,
        broadcasterClientId: this.#broadcasterClientId,
        localClientId: this.#clientId,
      });
      if (
        !this.#left &&
        lostClientId === this.#broadcasterClientId &&
        this.#broadcasterClientId !== this.#clientId
      ) {
        void this.#recoverBroadcasterConnection('broadcaster-voice-lost');
      }
    });

    this.#syncMembersFromServer(params.joined.members, params.joined.peers, false);
    for (const peer of params.joined.peers) {
      this.#rememberPeerPublicKeys(peer);
      this.#mesh.addPeer(peer);
    }

    this.#state = new SharedState(
      {
        roomId: this.#room.id,
        persistenceMode: this.#room.persistence_mode,
        signingMode: this.#room.signing_mode ?? 'all',
        localClientId: this.#clientId,
        localUserId: this.#userId,
        localKid: this.#kid,
        localPrivateKey: this.#privateKey,
        localPublicKeys: this.#localPublicKeys,
        getKnownUserPublicKeys: (uid) =>
          this.#knownUserPublicKeys.get(uid) ?? [],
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
        isServerWsConnected: () => this.isServerWsConnected,
        onPersistenceDesync: () => {
          if (!this.#left && !this.#reconnecting) {
            this.#logger.warn(
              'server event sequence mismatch during commit; rejoining room to resync'
            );
            void this.#recoverBroadcasterConnection('server-ws-lost');
          }
        },
        onBroadcasterStalled: (stalledBroadcasterId) => {
          this.#handleBroadcasterStalled(stalledBroadcasterId);
        },
        confirmationStallTimeoutMs: params.confirmationStallTimeoutMs,
        eventualAckCoalesceMs: params.eventualAckCoalesceMs,
        maxUnpersistedEvents: params.maxUnpersistedEvents,
        maxFutureEventualOps: params.maxFutureEventualOps,
        snapshotIntervalMs: params.snapshotIntervalMs,
        snapshotEventThreshold: params.snapshotEventThreshold,
        autoSnapshotTimer: params.autoSnapshotTimer,
      },
      {
        snapshot: params.joined.snapshot,
        events: params.joined.events,
      }
    );

    if (params.earlyMessages) {
      for (const raw of params.earlyMessages) {
        this.#handleWsMessage(raw);
      }
    }

    if (this.#autoStatsReporting && this.#statsReportIntervalMs > 0) {
      this.#statsTimerId = this.#clock.setInterval(() => {
        // When keepalive pings are enabled, the broadcaster piggybacks its
        // stats onto the keepalive ping instead of sending a separate WS message.
        if (this.isBroadcaster && this.#wsKeepaliveIntervalMs > 0) {
          return;
        }
        void this.reportStatsNow();
      }, this.#statsReportIntervalMs);
    }

    if (this.#peerPingIntervalMs > 0) {
      this.#peerPingTimerId = this.#clock.setInterval(() => {
        this.sendPeerPing();
      }, this.#peerPingIntervalMs);
    }

    this.#scheduleWsKeepalive();

    if (
      typeof window !== 'undefined' &&
      typeof window.addEventListener === 'function'
    ) {
      this.#onWindowOnline = () => {
        if (this.#left || this.#reconnecting) return;
        if (this.#connectionStatus === 'disconnected') {
          this.#logger.info('browser came back online; retrying connection');
          void this.#recoverBroadcasterConnection('server-ws-lost');
        } else if (this.isServerWsConnected) {
          this.#mesh.retryRelayedUpgrades();
          this.#voice.retryFailedPeers();
          this.#video.retryFailedPeers();
        }
      };
      window.addEventListener('online', this.#onWindowOnline);

      this.#onWindowPageShow = () => {
        if (this.#left) return;
        if (!this.#isDocumentHidden()) {
          this.#handleVisibilityChange();
        }
      };
      window.addEventListener('pageshow', this.#onWindowPageShow);
    }

    if (params.onVisibilityChange) {
      this.#unsubVisibilityChange = params.onVisibilityChange(() => {
        this.#handleVisibilityChange();
      });
    } else if (
      typeof document !== 'undefined' &&
      typeof document.addEventListener === 'function'
    ) {
      const onVis = () => {
        this.#handleVisibilityChange();
      };
      document.addEventListener('visibilitychange', onVis);
      this.#unsubVisibilityChange = () => {
        document.removeEventListener('visibilitychange', onVis);
      };
    }

    this.#startBroadcasterConnectWatchdog();
    this.#scheduleBackgroundHandoffIfHidden();
    this.#scheduleTurnRefresh();
    if (this.#keepAwake && !this.#isDocumentHidden()) {
      void this.#acquireWakeLock();
    }

    this.#logger.info('joined room', {
      roomId: this.#room.id,
      clientId: this.#clientId,
      broadcasterClientId: this.#broadcasterClientId,
      epoch: this.#epoch,
      peers: params.joined.peers.map((p) => p.clientId),
      iceServers: this.#dataRtcConfiguration.iceServers,
      turnScope: this.#serverTurn?.scope ?? null,
    });
  }

  #computeScopedRtcConfigs(): Record<
    'data' | 'audio' | 'video',
    { config: RTCConfiguration; serverTurnUrls: string[] }
  > {
    const baseServers = (this.#baseRtcConfiguration.iceServers ?? []).map(
      (s) => ({
        ...s,
        urls: Array.isArray(s.urls) ? [...s.urls] : s.urls,
      })
    );
    const buildFor = (kind: 'data' | 'audio' | 'video') => {
      const iceServers: RTCIceServer[] = baseServers.map((s) => ({
        ...s,
        urls: Array.isArray(s.urls) ? [...s.urls] : s.urls,
      }));
      let serverTurnUrls: string[] = [];
      if (this.#serverTurn && this.#serverTurn.scope[kind]) {
        const chosenServerTurn =
          kind === 'video' &&
          this.#serverTurn.videoIceServers &&
          this.#serverTurn.videoIceServers.length > 0
            ? this.#serverTurn.videoIceServers
            : this.#serverTurn.iceServers;
        if (chosenServerTurn && chosenServerTurn.length > 0) {
          for (const srv of chosenServerTurn) {
            iceServers.push({
              ...srv,
              urls: Array.isArray(srv.urls) ? [...srv.urls] : srv.urls,
            });
          }
          serverTurnUrls = extractTurnUrls(chosenServerTurn);
        }
      }
      if (this.#clientTurnServers.length > 0 && this.#clientTurnScope[kind]) {
        for (const srv of this.#clientTurnServers) {
          iceServers.push({
            ...srv,
            urls: Array.isArray(srv.urls) ? [...srv.urls] : srv.urls,
          });
        }
      }
      return {
        config: {
          ...this.#baseRtcConfiguration,
          iceServers,
        },
        serverTurnUrls,
      };
    };
    return {
      data: buildFor('data'),
      audio: buildFor('audio'),
      video: buildFor('video'),
    };
  }

  #applyScopedRtcConfigs(): void {
    const scoped = this.#computeScopedRtcConfigs();
    this.#dataRtcConfiguration = scoped.data.config;
    this.#audioRtcConfiguration = scoped.audio.config;
    this.#videoRtcConfiguration = scoped.video.config;
    this.#mesh.updateRtcConfiguration(
      this.#dataRtcConfiguration,
      scoped.data.serverTurnUrls
    );
    this.#voice.updateRtcConfiguration(
      this.#audioRtcConfiguration,
      scoped.audio.serverTurnUrls
    );
    this.#video.updateRtcConfiguration(
      this.#videoRtcConfiguration,
      scoped.video.serverTurnUrls
    );
  }

  #applyServerTurnCredentials(turn: TurnCredentialsPayload | null): void {
    const hasServers = Boolean(
      turn &&
        ((turn.iceServers && turn.iceServers.length > 0) ||
          (turn.videoIceServers && turn.videoIceServers.length > 0))
    );
    this.#serverTurn = hasServers ? turn : null;
    this.#applyScopedRtcConfigs();
    this.#scheduleTurnRefresh();
  }

  #clearTurnRefreshTimer(): void {
    if (this.#turnRefreshTimerId !== null) {
      this.#clock.clearTimeout(this.#turnRefreshTimerId);
      this.#turnRefreshTimerId = null;
    }
  }

  #scheduleTurnRefresh(): void {
    this.#clearTurnRefreshTimer();
    if (
      this.#left ||
      !this.#autoTurnRefresh ||
      !this.#serverTurn ||
      !this.#serverTurn.expiresAt
    ) {
      return;
    }
    const approxNowMs =
      this.#serverClockBaseMs +
      Math.max(0, this.#clock.performance.now() - this.#serverClockAnchorPerfMs);
    const remainingMs = Math.max(0, this.#serverTurn.expiresAt - approxNowMs);
    const refreshDelayMs = Math.max(10_000, Math.floor(remainingMs * 0.75));
    this.#turnRefreshTimerId = this.#clock.setTimeout(() => {
      this.#turnRefreshTimerId = null;
      void this.refreshTurnCredentials().catch(() => {
        // Retry refresh on next reconnect if currently offline.
      });
    }, refreshDelayMs);
  }

  /**
   * Requests fresh server-issued TURN credentials for this room (and refreshes
   * any application-supplied async `turnServers` provider).
   */
  async refreshTurnCredentials(): Promise<TurnCredentialsPayload | null> {
    if (this.#left) {
      return null;
    }
    if (this.#clientTurnProvider) {
      try {
        const refreshedClientTurn = await this.#clientTurnProvider();
        this.#clientTurnServers = (refreshedClientTurn ?? []).map((s) => ({
          ...s,
          urls: Array.isArray(s.urls) ? [...s.urls] : s.urls,
        }));
      } catch {
        // Keep previous client TURN servers on transient provider failure.
      }
    }
    if (this.#ws && this.#ws.readyState === 1) {
      const reply = await this.#sendWsRequest({
        v: PROTOCOL_VERSION,
        type: 'turn.refresh',
        roomId: this.#room.id,
      });
      const turn = reply.payload as TurnCredentialsPayload;
      this.#applyServerTurnCredentials(turn);
      return this.#serverTurn;
    }
    this.#applyScopedRtcConfigs();
    return this.#serverTurn;
  }

  #clearWsKeepalive(): void {
    if (this.#keepaliveTimerId !== null) {
      this.#clock.clearTimeout(this.#keepaliveTimerId);
      this.#keepaliveTimerId = null;
    }
  }

  #scheduleWsKeepalive(): void {
    this.#clearWsKeepalive();
    if (
      this.#left ||
      this.#detached ||
      this.#wsKeepaliveIntervalMs <= 0 ||
      !this.#ws ||
      this.#ws.readyState !== 1
    ) {
      return;
    }
    this.#keepaliveTimerId = this.#clock.setTimeout(() => {
      this.#keepaliveTimerId = null;
      void this.#runWsKeepalive();
    }, this.#wsKeepaliveIntervalMs);
  }

  #attachWsListeners(ws: WebSocketInterface): void {
    ws.addEventListener('message', (event) => {
      if (this.#ws !== ws) return;
      this.#scheduleWsKeepalive();
      this.#handleWsMessage(event.data as string);
    });
    ws.addEventListener('close', (event) => {
      if (this.#ws !== ws) return;
      this.#logger.warn('server WebSocket closed', {
        code: event.code,
        reason: event.reason,
        detached: this.#detached,
        left: this.#left,
      });
      this.#clearWsKeepalive();
      this.#ws = null;
      this.#rejectAllPendingRequests('Server WebSocket disconnected');
      if (this.#broadcasterAssignWaiter) {
        const resolveWaiter = this.#broadcasterAssignWaiter;
        this.#broadcasterAssignWaiter = null;
        resolveWaiter(null);
      }
      if (this.#left || this.#detached) {
        return;
      }
      if (event.code === WS_CLOSE_ROOM_CLOSED) {
        this.#state.setDisconnected(true, 'Room closed by server');
        this.#setConnectionStatus('disconnected', 'room-closed', 0);
        void this.leave();
        return;
      }
      void this.#recoverBroadcasterConnection('server-ws-lost');
    });
  }

  #rejectAllPendingRequests(reason: string): void {
    for (const pending of this.#pendingRequests.values()) {
      if (pending.timerId !== null) {
        this.#clock.clearTimeout(pending.timerId);
      }
      pending.reject(new Error(reason));
    }
    this.#pendingRequests.clear();
  }

  #forceCloseWs(reason: string): void {
    this.#clearWsKeepalive();
    const ws = this.#ws;
    this.#ws = null;
    this.#rejectAllPendingRequests(reason);
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) {
      try {
        ws.close(4008, reason);
      } catch {
        // Ignore close errors on dead socket.
      }
    }
  }

  async #runWsKeepalive(): Promise<void> {
    if (
      this.#left ||
      this.#detached ||
      this.#reconnecting ||
      this.#keepaliveInFlight ||
      !this.#ws ||
      this.#ws.readyState !== 1
    ) {
      return;
    }
    this.#keepaliveInFlight = true;
    const timeoutMs = Math.min(
      10_000,
      Math.max(1_000, Math.floor(this.#wsKeepaliveIntervalMs / 2))
    );
    try {
      const stats = this.#autoStatsReporting
        ? await this.#collectBroadcasterStats()
        : undefined;
      if (this.#left) return;
      const sendTime = Math.round(this.#clock.performance.now());
      const reply = await this.#sendWsRequest<PingPayload>(
        {
          v: PROTOCOL_VERSION,
          type: 'ping',
          roomId: this.#room.id,
          payload: stats
            ? { clientSendTime: sendTime, stats }
            : { clientSendTime: sendTime },
        },
        timeoutMs
      );
      if (this.#left) return;
      const pong = reply.payload as PongPayload;
      const sample = this.#timeSync.applySample(
        pong.clientSendTime,
        pong.roomTime ?? pong.serverTime,
        Math.round(this.#clock.performance.now())
      );
      this.#logger.debug('ws keepalive pong', sample);
    } catch (err) {
      if (this.#left || this.#detached || this.#reconnecting) {
        return;
      }
      this.#logger.warn('ws keepalive failed; closing stale WebSocket', {
        error: err instanceof Error ? err.message : String(err),
      });
      this.#forceCloseWs('Keepalive timeout');
      void this.#recoverBroadcasterConnection('server-ws-lost');
    } finally {
      this.#keepaliveInFlight = false;
      if (
        !this.#left &&
        !this.#detached &&
        !this.#reconnecting &&
        this.#ws &&
        this.#ws.readyState === 1 &&
        this.#keepaliveTimerId === null
      ) {
        this.#scheduleWsKeepalive();
      }
    }
  }

  get room(): RoomSummary {
    return this.#room;
  }

  get signingMode(): SigningMode {
    return this.#room.signing_mode ?? 'all';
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

  get relayAllowed(): boolean {
    return this.#relayAllowed;
  }

  get eagerRelay(): boolean {
    return this.#eagerRelay;
  }

  get keepAwake(): boolean {
    return this.#keepAwake;
  }

  /**
   * Enables or disables the Screen Wake Lock for this room session dynamically.
   */
  setKeepAwake(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.#keepAwake === next) return;
    this.#keepAwake = next;
    if (next && !this.#left && !this.#isDocumentHidden()) {
      void this.#acquireWakeLock();
    } else if (!next) {
      void this.#releaseWakeLock();
    }
  }

  get connectionStatus(): RoomConnectionStatus {
    return this.#connectionStatus;
  }

  get isReconnecting(): boolean {
    return this.#connectionStatus === 'reconnecting';
  }

  get epoch(): number {
    return this.#epoch;
  }

  get mesh(): PeerMesh {
    return this.#mesh;
  }

  get state(): SharedStateRoot<Record<string, unknown>> {
    return this.#state.proxy;
  }

  get voice(): VoiceChat {
    return this.#voice;
  }

  get video(): VideoChat {
    return this.#video;
  }

  get rtcConfiguration(): RTCConfiguration {
    return this.getRtcConfiguration('data');
  }

  getRtcConfiguration(
    subsystem: 'data' | 'audio' | 'video' = 'data'
  ): RTCConfiguration {
    const cfg =
      subsystem === 'audio'
        ? this.#audioRtcConfiguration
        : subsystem === 'video'
          ? this.#videoRtcConfiguration
          : this.#dataRtcConfiguration;
    return {
      ...cfg,
      ...(cfg.iceServers
        ? {
            iceServers: cfg.iceServers.map((s) => ({
              ...s,
              urls: Array.isArray(s.urls) ? [...s.urls] : s.urls,
            })),
          }
        : {}),
    };
  }

  get turnPolicy(): TurnPolicy | null {
    return this.#serverTurn ? { ...this.#serverTurn.scope } : null;
  }

  getPeers(): PeerDirectoryEntry[] {
    return this.#mesh.getAllPeerEntries();
  }

  /**
   * Returns all room members — including members who have explicitly left the
   * room (`includeLeft` defaults to `true`) so games can always resolve player
   * names/identities for historical actions or persisted state without subtle
   * missing-user bugs. Each entry includes `active`, `connected`, `leftAt`, and
   * live `clientIds`.
   */
  getMembers(options?: { includeLeft?: boolean }): RoomMemberEntry[] {
    const includeLeft = options?.includeLeft ?? true;
    const liveClientsByUser = new Map<number, string[]>();
    for (const peer of this.#mesh.getAllPeerEntries()) {
      let ids = liveClientsByUser.get(peer.userId);
      if (!ids) {
        ids = [];
        liveClientsByUser.set(peer.userId, ids);
      }
      if (!ids.includes(peer.clientId)) {
        ids.push(peer.clientId);
      }
    }

    const result: RoomMemberEntry[] = [];
    for (const member of this.#members.values()) {
      if (!includeLeft && member.leftAt !== null) {
        continue;
      }
      const clientIds = liveClientsByUser.get(member.userId) ?? [];
      result.push({
        userId: member.userId,
        username: member.username,
        alias: member.alias,
        preferredColor: member.preferredColor,
        avatar: member.avatar,
        joinedAt: member.joinedAt,
        leftAt: member.leftAt,
        active: member.leftAt === null,
        connected: clientIds.length > 0,
        clientIds,
      });
    }
    return result;
  }

  /**
   * Looks up any room member by `userId`, including members who are offline or
   * have explicitly left the room.
   */
  getMember(userId: number): RoomMemberEntry | undefined {
    const member = this.#members.get(userId);
    if (!member) {
      return undefined;
    }
    const clientIds: string[] = [];
    for (const peer of this.#mesh.getAllPeerEntries()) {
      if (peer.userId === userId && !clientIds.includes(peer.clientId)) {
        clientIds.push(peer.clientId);
      }
    }
    return {
      userId: member.userId,
      username: member.username,
      alias: member.alias,
      preferredColor: member.preferredColor,
      avatar: member.avatar,
      joinedAt: member.joinedAt,
      leftAt: member.leftAt,
      active: member.leftAt === null,
      connected: clientIds.length > 0,
      clientIds,
    };
  }

  /**
   * Subscribes to changes in the room's member directory (joins, reconnects,
   * disconnects, and explicit leaves). Returns an unsubscribe function.
   */
  onMembersChange(
    listener: (members: RoomMemberEntry[]) => void
  ): () => void {
    this.#memberListeners.add(listener);
    return () => this.#memberListeners.delete(listener);
  }

  #rememberPeerPublicKeys(peer: PeerDirectoryEntry): void {
    if (!peer.publicKeys || peer.publicKeys.length === 0) return;
    const existing = this.#knownUserPublicKeys.get(peer.userId) ?? [];
    const byKid = new Map<string, UserPublicKey>(
      existing.map((k) => [k.kid, k])
    );
    for (const key of peer.publicKeys) {
      byKid.set(key.kid, key);
    }
    this.#knownUserPublicKeys.set(peer.userId, Array.from(byKid.values()));
  }

  #syncMembersFromServer(
    serverMembers: readonly RoomMember[] | undefined,
    peers: readonly PeerDirectoryEntry[],
    emit: boolean
  ): void {
    const toIso = (value: Date | string | null | undefined): string | null => {
      if (value == null) return null;
      return value instanceof Date
        ? value.toISOString()
        : new Date(value).toISOString();
    };
    const nowIso = new Date(this.#timeSync.now()).toISOString();

    if (serverMembers) {
      for (const m of serverMembers) {
        const existing = this.#members.get(m.user_id);
        this.#members.set(m.user_id, {
          userId: m.user_id,
          username: m.username,
          alias: m.alias,
          preferredColor:
            m.preferred_color !== undefined
              ? (m.preferred_color ?? null)
              : (existing?.preferredColor ?? null),
          avatar:
            m.avatar !== undefined
              ? (m.avatar ?? null)
              : (existing?.avatar ?? null),
          joinedAt: toIso(m.joined_at) ?? nowIso,
          leftAt: toIso(m.left_at),
        });
      }
    }
    for (const peer of peers) {
      const existing = this.#members.get(peer.userId);
      this.#members.set(peer.userId, {
        userId: peer.userId,
        username: peer.username,
        alias: peer.alias,
        preferredColor:
          peer.preferredColor !== undefined
            ? (peer.preferredColor ?? null)
            : (existing?.preferredColor ?? null),
        avatar:
          peer.avatar !== undefined
            ? (peer.avatar ?? null)
            : (existing?.avatar ?? null),
        joinedAt: existing?.joinedAt ?? nowIso,
        leftAt: null,
      });
    }
    if (emit) {
      this.#emitMembersChange();
    }
  }

  /**
   * Updates this client's local member entry and broadcasts the validated
   * appearance update (`preferredColor`, `avatar`) directly to connected peers
   * over the P2P mesh. Called automatically by `LobbyClient.refreshProfile()`.
   */
  notifyProfileUpdated(profile: {
    preferredColor?: string | null;
    avatar?: AvatarConfig | null;
  }): void {
    if (this.#left) return;
    const sanitized = this.#sanitizeProfileUpdate(profile);
    if (!sanitized) return;
    this.#applyPeerProfileUpdate(this.#userId, sanitized);
    this.#mesh.broadcast('eventual', {
      __lobbyPeerProfile: 'updated',
      ...sanitized,
    });
  }

  #sanitizeProfileUpdate(raw: {
    preferredColor?: unknown;
    avatar?: unknown;
  }): { preferredColor?: string | null; avatar?: AvatarConfig | null } | null {
    const out: { preferredColor?: string | null; avatar?: AvatarConfig | null } =
      {};
    let hasField = false;
    if ('preferredColor' in raw && raw.preferredColor !== undefined) {
      if (raw.preferredColor === null) {
        out.preferredColor = null;
        hasField = true;
      } else if (typeof raw.preferredColor === 'string') {
        const normalized = normalizeHexColor(raw.preferredColor);
        if (!normalized) return null;
        out.preferredColor = normalized;
        hasField = true;
      } else {
        return null;
      }
    }
    if ('avatar' in raw && raw.avatar !== undefined) {
      if (raw.avatar === null) {
        out.avatar = null;
        hasField = true;
      } else {
        const validated = validateAvatarConfig(raw.avatar);
        if (!validated.ok) return null;
        out.avatar = validated.value;
        hasField = true;
      }
    }
    return hasField ? out : null;
  }

  #applyPeerProfileUpdate(
    userId: number,
    profile: { preferredColor?: string | null; avatar?: AvatarConfig | null }
  ): void {
    this.#mesh.updatePeerProfile(userId, profile);
    const existing = this.#members.get(userId);
    if (existing) {
      if (profile.preferredColor !== undefined) {
        existing.preferredColor = profile.preferredColor;
      }
      if (profile.avatar !== undefined) {
        existing.avatar = profile.avatar;
      }
    }
    this.#emitMembersChange();
  }

  #emitMembersChange(): void {
    if (this.#memberListeners.size === 0) return;
    const snapshot = this.getMembers();
    for (const listener of Array.from(this.#memberListeners)) {
      listener(snapshot);
    }
  }

  get timeSync(): ServerTimeSync {
    return this.#timeSync;
  }

  /**
   * Returns the current Lobby-synchronized server timestamp in milliseconds.
   * All clients connected to the Lobby server share this clock (RTT-compensated).
   */
  now(): number {
    return this.#timeSync.now();
  }

  /**
   * Returns the latest measured round-trip time to the Lobby server in ms,
   * or `null` if no RTT sample has been collected yet.
   */
  get rttMs(): number | null {
    const rtt = Number.isFinite(this.#timeSync.lastRttMs)
      ? this.#timeSync.lastRttMs
      : this.#timeSync.bestRttMs;
    return Number.isFinite(rtt) ? Math.round(rtt) : null;
  }

  /**
   * Returns a snapshot of the latest measured 2-way P2P round-trip times (in integer ms)
   * between this client and each connected remote peer (`clientId` -> rttMs),
   * computed by combining reciprocal unclamped timestamp deltas so clock skew cancels out.
   */
  getPeerPings(): Record<string, number> {
    const result: Record<string, number> = {};
    for (const [clientId, rttMs] of this.#peerPings) {
      result[clientId] = rttMs;
    }
    return result;
  }

  /**
   * Returns the latest measured 2-way P2P round-trip time (in integer ms) between
   * this client and the specified remote peer, or `null` if not yet measured.
   */
  getPeerPing(clientId: string): number | null {
    return this.#peerPings.get(clientId) ?? null;
  }

  /**
   * Returns the latest measured 2-way P2P round-trip time (in integer ms) between
   * any two peers in the room (`clientIdA` and `clientIdB`), or `null` if either
   * direction's delta has not yet been observed.
   */
  getPairPing(clientIdA: string, clientIdB: string): number | null {
    if (clientIdA === clientIdB) {
      return 0;
    }
    const deltaAB = this.#getRawDelta(clientIdA, clientIdB);
    const deltaBA = this.#getRawDelta(clientIdB, clientIdA);
    if (deltaAB === undefined || deltaBA === undefined) {
      return null;
    }
    return Math.max(0, Math.round(deltaAB + deltaBA));
  }

  /**
   * Subscribes to peer-to-peer 2-way RTT updates. Fires whenever a peer's
   * measured RTT or pairwise delta table updates (or with `rttMs: null` when
   * a peer disconnects/leaves).
   */
  onPeerPingUpdate(
    listener: (event: PeerPingUpdateEvent) => void
  ): () => void {
    this.#peerPingListeners.add(listener);
    return () => this.#peerPingListeners.delete(listener);
  }

  /**
   * Broadcasts this peer's current synchronized room timestamp plus a single-packet
   * shifting subset of its measured unclamped peer deltas over the WebRTC transient
   * channel so peers can compute exact 2-way RTTs with zero Lobby server traffic.
   */
  sendPeerPing(): void {
    if (this.#left || this.#mesh.getReadyPeerIds().length === 0) {
      return;
    }
    const beacon = this.#buildPeerPingBeacon();
    this.#mesh.broadcast('transient', beacon);
    if (this.isBroadcaster && this.#autoBroadcasterElection) {
      this.#maybeEvaluateBroadcasterHandoff();
    }
  }

  /**
   * Returns the current connectivity-ranked broadcaster candidate scores across
   * all peers in the room (higher direct reachability first, then lower avg RTT).
   */
  getConnectivityScores(): BroadcasterCandidateScore[] {
    return evaluateBroadcasterElection(
      this.#buildConnectivityGraph(),
      this.#broadcasterClientId,
      {
        minRelativeRttImprovement: this.#broadcasterMinRttImprovementRatio,
        minAbsoluteRttImprovementMs: this.#broadcasterMinRttImprovementMs,
      }
    ).scores;
  }

  /**
   * Evaluates whether another peer in the room has substantially better
   * connectivity than the current broadcaster (applying anti-flap hysteresis).
   * When `apply` is `true` and this client is the active broadcaster, advances
   * the confirmation streak and initiates a broadcaster transfer once confirmed
   * and past the cooldown window.
   */
  evaluateBroadcasterElection(
    apply: boolean = false
  ): BroadcasterEvaluationResult {
    const result = evaluateBroadcasterElection(
      this.#buildConnectivityGraph(),
      this.#broadcasterClientId,
      {
        minRelativeRttImprovement: this.#broadcasterMinRttImprovementRatio,
        minAbsoluteRttImprovementMs: this.#broadcasterMinRttImprovementMs,
      }
    );
    if (apply && this.isBroadcaster && !this.#left) {
      this.#applyBroadcasterEvaluation(result);
    }
    return result;
  }

  /**
   * Transfers the broadcaster role from this client to another connected peer
   * via the Lobby signaling server.
   */
  async transferBroadcaster(
    targetClientId: string,
    reason: 'better-connectivity' | 'manual' | 'backgrounded' = 'manual'
  ): Promise<void> {
    if (this.#left || !this.isBroadcaster) {
      throw new Error('Only the active broadcaster can transfer leadership');
    }
    if (!targetClientId || targetClientId === this.#clientId) {
      throw new Error('Invalid broadcaster transfer target');
    }
    const lastSeq = this.#state
      ? await this.#state.prepareBroadcasterTransfer(targetClientId)
      : undefined;
    try {
      await this.#sendWsRequest<BroadcasterTransferPayload>({
        v: PROTOCOL_VERSION,
        type: 'broadcaster.transfer',
        roomId: this.#room.id,
        payload: {
          targetClientId,
          epoch: this.#epoch,
          reason,
          ...(lastSeq !== undefined ? { lastSeq } : {}),
        },
      });
    } catch (err) {
      this.#state?.setBroadcasterTransferTarget(null);
      throw err;
    }
  }

  #buildConnectivityGraph(): PeerConnectivityGraph {
    const peerIds = new Set<string>([this.#clientId]);
    for (const entry of this.#mesh.getAllPeerEntries()) {
      peerIds.add(entry.clientId);
    }
    const isLocalPeerRelayed = (peerId: string): boolean =>
      this.#mesh.isPeerRelayed(peerId) || this.#mesh.isPeerUsingTurn(peerId);
    const isEdgeRelayed = (a: string, b: string): boolean => {
      if (a === this.#clientId && isLocalPeerRelayed(b)) return true;
      if (b === this.#clientId && isLocalPeerRelayed(a)) return true;
      if (this.#remoteRelayedPeers.get(a)?.has(b)) return true;
      if (this.#remoteRelayedPeers.get(b)?.has(a)) return true;
      return false;
    };
    return {
      peerIds: Array.from(peerIds),
      getPairPing: (a, b) => this.getPairPing(a, b),
      hasDirectLink: (a, b) => {
        if (a === b) return true;
        if (isEdgeRelayed(a, b)) return false;
        if (a === this.#clientId) {
          return this.#mesh.isPeerReady(b) && !isLocalPeerRelayed(b);
        }
        if (b === this.#clientId) {
          return this.#mesh.isPeerReady(a) && !isLocalPeerRelayed(a);
        }
        return this.getPairPing(a, b) !== null;
      },
      isHidden: (id) =>
        id === this.#clientId
          ? this.#isDocumentHidden()
          : this.#remoteHiddenPeers.has(id),
    };
  }

  #maybeEvaluateBroadcasterHandoff(): void {
    if (
      this.#left ||
      !this.isBroadcaster ||
      this.#reconnecting ||
      this.#broadcasterTransferInFlight ||
      !this.#ws ||
      this.#ws.readyState !== 1
    ) {
      return;
    }
    const result = evaluateBroadcasterElection(
      this.#buildConnectivityGraph(),
      this.#broadcasterClientId,
      {
        minRelativeRttImprovement: this.#broadcasterMinRttImprovementRatio,
        minAbsoluteRttImprovementMs: this.#broadcasterMinRttImprovementMs,
      }
    );
    this.#applyBroadcasterEvaluation(result);
  }

  #applyBroadcasterEvaluation(result: BroadcasterEvaluationResult): void {
    const candidateId = result.recommendedBroadcasterId;
    if (!candidateId || candidateId === this.#clientId) {
      this.#broadcasterCandidateStreak = null;
      return;
    }

    const now = this.#clock.performance.now();
    if (
      this.#broadcasterSwitchCooldownMs > 0 &&
      now - this.#lastBroadcasterChangeAtMs < this.#broadcasterSwitchCooldownMs
    ) {
      return;
    }

    if (
      this.#broadcasterCandidateStreak &&
      this.#broadcasterCandidateStreak.clientId === candidateId
    ) {
      this.#broadcasterCandidateStreak.count += 1;
    } else {
      this.#broadcasterCandidateStreak = { clientId: candidateId, count: 1 };
    }

    if (
      this.#broadcasterCandidateStreak.count <
      this.#broadcasterSwitchConfirmations
    ) {
      return;
    }

    this.#broadcasterCandidateStreak = null;
    this.#broadcasterTransferInFlight = true;
    this.#logger.info(
      'transferring broadcaster to peer with better connectivity',
      {
        fromClientId: this.#clientId,
        toClientId: candidateId,
        reason: result.reason,
        epoch: this.#epoch,
      }
    );
    void this.transferBroadcaster(candidateId, 'better-connectivity')
      .catch((err) => {
        this.#logger.debug('broadcaster transfer skipped or rejected', {
          toClientId: candidateId,
          error: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        this.#broadcasterTransferInFlight = false;
      });
  }

  #sendPeerPingTo(targetClientId: string, priorityPeerId?: string): void {
    if (this.#left || targetClientId === this.#clientId) {
      return;
    }
    const beacon = this.#buildPeerPingBeacon(priorityPeerId);
    this.#mesh.sendTo(targetClientId, 'transient', beacon);
  }

  #buildPeerPingBeacon(priorityPeerId?: string): PeerPingWire {
    const t = Math.round(this.now());
    const relayedPeers: string[] = [];
    for (const entry of this.#mesh.getAllPeerEntries()) {
      if (
        entry.clientId !== this.#clientId &&
        (this.#mesh.isPeerRelayed(entry.clientId) ||
          this.#mesh.isPeerUsingTurn(entry.clientId))
      ) {
        relayedPeers.push(entry.clientId);
      }
    }
    const entries = Array.from(this.#localRawDeltas.entries());
    if (entries.length === 0) {
      return relayedPeers.length > 0
        ? { __lobbyPing: 'time', t, r: relayedPeers }
        : { __lobbyPing: 'time', t };
    }

    // Reserve base JSON wrapper size: {"__lobbyPing":"time","t":<t>,"d":{}}
    const basePayload: PeerPingWire =
      relayedPeers.length > 0
        ? { __lobbyPing: 'time', t, d: {}, r: relayedPeers }
        : { __lobbyPing: 'time', t, d: {} };
    const baseBytes = JSON.stringify(basePayload).length;
    const maxBytes = this.#maxPeerPingBytes;
    const d: Record<string, number> = {};
    let currentBytes = baseBytes;
    let added = 0;

    const tryAdd = (peerId: string, delta: number): boolean => {
      const entryBytes =
        (added > 0 ? 1 : 0) +
        JSON.stringify(peerId).length +
        1 +
        String(delta).length;
      if (added > 0 && currentBytes + entryBytes > maxBytes) {
        return false;
      }
      d[peerId] = delta;
      currentBytes += entryBytes;
      added++;
      return true;
    };

    if (priorityPeerId && this.#localRawDeltas.has(priorityPeerId)) {
      tryAdd(priorityPeerId, this.#localRawDeltas.get(priorityPeerId)!);
    }

    const start = this.#peerPingSliceOffset % entries.length;
    let advanced = 0;
    for (let i = 0; i < entries.length; i++) {
      const [peerId, delta] = entries[(start + i) % entries.length];
      if (peerId in d) {
        advanced++;
        continue;
      }
      if (!tryAdd(peerId, delta)) {
        break;
      }
      advanced++;
    }
    this.#peerPingSliceOffset =
      entries.length > 0 ? (start + Math.max(1, advanced)) % entries.length : 0;

    const result: PeerPingWire = { __lobbyPing: 'time', t };
    if (added > 0) {
      result.d = d;
    }
    if (relayedPeers.length > 0) {
      result.r = relayedPeers;
    }
    if (this.#isDocumentHidden()) {
      result.h = 1;
    }
    return result;
  }

  #clearBroadcasterConnectWatchdog(): void {
    if (this.#broadcasterWatchdogTimerId !== null) {
      this.#clock.clearTimeout(this.#broadcasterWatchdogTimerId);
      this.#broadcasterWatchdogTimerId = null;
    }
  }

  #startBroadcasterConnectWatchdog(): void {
    this.#clearBroadcasterConnectWatchdog();
    if (
      this.#left ||
      this.#broadcasterConnectWatchdogMs <= 0 ||
      !this.#broadcasterClientId ||
      this.isBroadcaster
    ) {
      return;
    }
    const targetId = this.#broadcasterClientId;
    const targetEpoch = this.#epoch;
    if (this.#mesh.isPeerReady(targetId)) {
      return;
    }

    const delayMs = this.#broadcasterConnectWatchdogMs;
    this.#broadcasterWatchdogTimerId = this.#clock.setTimeout(() => {
      this.#broadcasterWatchdogTimerId = null;
      if (
        this.#left ||
        this.isBroadcaster ||
        this.#broadcasterClientId !== targetId
      ) {
        return;
      }

      // Only intervene when no SDP offer/answer has been received yet (where
      // RTCPeerConnection stays in 'new' forever and will never fire 'failed').
      // If remote SDP was already received ('negotiating'), let WebRTC ICE
      // finish or reach its native 'failed' state cleanly.
      const phase1State = this.#mesh.getPeerHandshakeState(targetId);
      if (
        phase1State === 'ready' ||
        phase1State === 'relayed' ||
        phase1State === 'negotiating'
      ) {
        return;
      }

      // Phase 1: retry WebRTC offer (handles silent broadcaster with lower clientId
      // or lost offer/answer) and ask the server to run an app-level liveness probe.
      this.#logger.warn(
        'broadcaster WebRTC signaling stalled before SDP exchange; retrying offer and notifying server',
        { targetId, epoch: targetEpoch, handshakeState: phase1State }
      );
      this.#mesh.reconnectPeer(targetId);
      if (this.isServerWsConnected) {
        this.#sendWs<BroadcasterUnresponsivePayload>({
          v: PROTOCOL_VERSION,
          type: 'broadcaster.unresponsive',
          roomId: this.#room.id,
          payload: {
            broadcasterClientId: targetId,
            epoch: targetEpoch,
          },
        });
      }

      // Phase 2: if STILL stuck without any SDP exchange after another interval,
      // fall back to WS relay when permitted (broadcaster JS passed health.ping
      // but WebRTC signaling is not answering).
      this.#broadcasterWatchdogTimerId = this.#clock.setTimeout(() => {
        this.#broadcasterWatchdogTimerId = null;
        if (
          this.#left ||
          this.isBroadcaster ||
          this.#broadcasterClientId !== targetId
        ) {
          return;
        }
        const phase2State = this.#mesh.getPeerHandshakeState(targetId);
        if (
          phase2State === 'ready' ||
          phase2State === 'relayed' ||
          phase2State === 'negotiating'
        ) {
          return;
        }
        if (this.#relayAllowed && this.isServerWsConnected) {
          this.#mesh.fallbackToRelay(targetId);
        } else if (this.isServerWsConnected) {
          this.#sendWs<BroadcasterUnresponsivePayload>({
            v: PROTOCOL_VERSION,
            type: 'broadcaster.unresponsive',
            roomId: this.#room.id,
            payload: {
              broadcasterClientId: targetId,
              epoch: targetEpoch,
            },
          });
        }
      }, delayMs);
    }, delayMs);
  }

  #clearBackgroundHandoffTimer(): void {
    if (this.#backgroundHandoffTimerId !== null) {
      this.#clock.clearTimeout(this.#backgroundHandoffTimerId);
      this.#backgroundHandoffTimerId = null;
    }
  }

  #clearPeerReconnect(clientId: string, resetAttempts: boolean = false): void {
    const timerId = this.#peerReconnectTimers.get(clientId);
    if (timerId !== undefined) {
      this.#clock.clearTimeout(timerId);
      this.#peerReconnectTimers.delete(clientId);
    }
    if (resetAttempts) {
      this.#peerReconnectAttempts.delete(clientId);
    }
  }

  #clearAllPeerReconnects(): void {
    for (const timerId of this.#peerReconnectTimers.values()) {
      this.#clock.clearTimeout(timerId);
    }
    this.#peerReconnectTimers.clear();
    this.#peerReconnectAttempts.clear();
  }

  #schedulePeerReconnect(clientId: string): void {
    if (
      this.#left ||
      this.#peerReconnectTimers.has(clientId) ||
      !this.#mesh.getPeerEntry(clientId) ||
      (!this.isServerWsConnected && !this.#mesh.canForwardSignalTo(clientId))
    ) {
      return;
    }
    const delays = [250, 1_000, 2_500];
    const attempt = this.#peerReconnectAttempts.get(clientId) ?? 0;
    if (attempt >= delays.length) {
      this.#logger.debug('peer mesh reconnect retry budget exhausted', {
        clientId,
        attempts: attempt,
      });
      return;
    }
    const delayMs = delays[attempt];
    this.#peerReconnectAttempts.set(clientId, attempt + 1);
    const timerId = this.#clock.setTimeout(() => {
      this.#peerReconnectTimers.delete(clientId);
      if (
        this.#left ||
        (!this.isServerWsConnected && !this.#mesh.canForwardSignalTo(clientId)) ||
        !this.#mesh.getPeerEntry(clientId) ||
        this.#mesh.isPeerReady(clientId)
      ) {
        return;
      }
      this.#mesh.reconnectPeer(clientId);
    }, delayMs);
    this.#peerReconnectTimers.set(clientId, timerId);
  }

  async #acquireWakeLock(): Promise<void> {
    if (
      !this.#keepAwake ||
      this.#left ||
      this.#isDocumentHidden() ||
      !this.#wakeLock ||
      this.#wakeLockRequestInFlight ||
      (this.#wakeLockSentinel && !this.#wakeLockSentinel.released)
    ) {
      return;
    }
    this.#wakeLockRequestInFlight = true;
    try {
      const sentinel = await this.#wakeLock.request('screen');
      if (this.#left || !this.#keepAwake || this.#isDocumentHidden()) {
        try {
          await sentinel.release();
        } catch {
          // Ignore release errors.
        }
        return;
      }
      this.#wakeLockSentinel = sentinel;
      if (typeof sentinel.addEventListener === 'function') {
        sentinel.addEventListener('release', () => {
          if (this.#wakeLockSentinel === sentinel) {
            this.#wakeLockSentinel = null;
          }
        });
      }
    } catch (err) {
      this.#logger.debug('screen wake lock request declined or unavailable', {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.#wakeLockRequestInFlight = false;
    }
  }

  async #releaseWakeLock(): Promise<void> {
    const sentinel = this.#wakeLockSentinel;
    this.#wakeLockSentinel = null;
    if (sentinel && !sentinel.released) {
      try {
        await sentinel.release();
      } catch {
        // Ignore release errors.
      }
    }
  }

  #handleVisibilityChange(): void {
    if (this.#left) return;
    this.sendPeerPing();
    if (this.#isDocumentHidden()) {
      this.#scheduleBackgroundHandoffIfHidden();
      return;
    }
    this.#clearBackgroundHandoffTimer();
    if (this.#keepAwake) {
      void this.#acquireWakeLock();
    }
    if (this.#connectionStatus === 'disconnected' && !this.#reconnecting) {
      this.#logger.info(
        'document became visible while disconnected; reconnecting'
      );
      void this.#recoverBroadcasterConnection('server-ws-lost');
    } else if (this.#reconnecting && this.#cancelReconnectDelay) {
      this.#logger.debug(
        'document became visible during reconnect backoff; retrying immediately'
      );
      this.#cancelReconnectDelay();
    } else if (
      !this.#detached &&
      this.#wsKeepaliveIntervalMs > 0 &&
      this.#ws &&
      this.#ws.readyState === 1
    ) {
      // Probe immediately on wake to detect half-open/zombie TCP sockets right away.
      void this.#runWsKeepalive();
      this.#mesh.retryRelayedUpgrades();
      this.#voice.retryFailedPeers();
      this.#video.retryFailedPeers();
    } else if (!this.#detached && !this.#ws && !this.#reconnecting) {
      void this.#recoverBroadcasterConnection('server-ws-lost');
    } else if (this.isServerWsConnected && !this.#reconnecting) {
      this.#mesh.retryRelayedUpgrades();
      this.#voice.retryFailedPeers();
      this.#video.retryFailedPeers();
    }
  }

  #scheduleBackgroundHandoffIfHidden(): void {
    if (
      this.#left ||
      this.#backgroundHandoffDelayMs <= 0 ||
      !this.isBroadcaster ||
      !this.#isDocumentHidden() ||
      this.#backgroundHandoffTimerId !== null
    ) {
      return;
    }
    this.#backgroundHandoffTimerId = this.#clock.setTimeout(() => {
      this.#backgroundHandoffTimerId = null;
      this.#attemptBackgroundHandoff();
    }, this.#backgroundHandoffDelayMs);
  }

  #selectBackgroundHandoffCandidate(): string | null {
    const evaluation = evaluateBroadcasterElection(
      this.#buildConnectivityGraph(),
      this.#broadcasterClientId,
      {
        minRelativeRttImprovement: this.#broadcasterMinRttImprovementRatio,
        minAbsoluteRttImprovementMs: this.#broadcasterMinRttImprovementMs,
      }
    );

    // Only hand off if another peer actually outranks us after our hidden
    // penalty is applied (so a well-connected background desktop host stays
    // broadcaster over a relayed or much higher-latency foreground peer).
    const top = evaluation.bestCandidateId;
    if (!top || top === this.#clientId) {
      return null;
    }
    return top;
  }

  #attemptBackgroundHandoff(): void {
    if (
      this.#left ||
      !this.isBroadcaster ||
      !this.#isDocumentHidden() ||
      this.#reconnecting ||
      this.#broadcasterTransferInFlight ||
      !this.isServerWsConnected
    ) {
      return;
    }
    const candidateId = this.#selectBackgroundHandoffCandidate();
    if (!candidateId) {
      return;
    }
    this.#broadcasterTransferInFlight = true;
    this.#logger.info(
      'broadcaster tab hidden; transferring leadership to foreground peer',
      {
        fromClientId: this.#clientId,
        toClientId: candidateId,
        epoch: this.#epoch,
      }
    );
    void this.transferBroadcaster(candidateId, 'backgrounded')
      .catch((err) => {
        this.#logger.debug('background broadcaster handoff skipped or rejected', {
          toClientId: candidateId,
          error: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        this.#broadcasterTransferInFlight = false;
      });
  }

  #getRawDelta(fromClientId: string, toClientId: string): number | undefined {
    if (toClientId === this.#clientId) {
      return this.#localRawDeltas.get(fromClientId);
    }
    return this.#remoteRawDeltas.get(toClientId)?.get(fromClientId);
  }

  #handlePeerPingMessage(fromClientId: string, data: unknown): void {
    const raw = data as { t?: unknown; d?: unknown; r?: unknown; h?: unknown };
    if (typeof raw.t !== 'number' || !Number.isFinite(raw.t)) {
      return;
    }

    if (raw.h === 1) {
      this.#remoteHiddenPeers.add(fromClientId);
    } else {
      this.#remoteHiddenPeers.delete(fromClientId);
    }

    if (Array.isArray(raw.r)) {
      const relayedSet = new Set<string>();
      for (const id of raw.r) {
        if (typeof id === 'string' && id.length > 0 && id !== fromClientId) {
          relayedSet.add(id);
        }
      }
      if (relayedSet.size > 0) {
        this.#remoteRelayedPeers.set(fromClientId, relayedSet);
      } else {
        this.#remoteRelayedPeers.delete(fromClientId);
      }
    } else {
      this.#remoteRelayedPeers.delete(fromClientId);
    }

    const rawDelta = Math.round(this.now() - raw.t);
    const isFirstFromPeer = !this.#localRawDeltas.has(fromClientId);
    this.#localRawDeltas.set(fromClientId, rawDelta);

    let mergedRemoteDeltas = false;
    if (raw.d && typeof raw.d === 'object' && !Array.isArray(raw.d)) {
      let peerMap = this.#remoteRawDeltas.get(fromClientId);
      for (const [peerId, val] of Object.entries(
        raw.d as Record<string, unknown>
      )) {
        if (
          peerId === fromClientId ||
          typeof val !== 'number' ||
          !Number.isFinite(val)
        ) {
          continue;
        }
        if (!peerMap) {
          peerMap = new Map();
          this.#remoteRawDeltas.set(fromClientId, peerMap);
        }
        peerMap.set(peerId, Math.round(val));
        mergedRemoteDeltas = true;
      }
    }

    const rttMs = this.getPairPing(this.#clientId, fromClientId);
    if (rttMs !== null) {
      this.#peerPings.set(fromClientId, rttMs);
    }

    if (rttMs !== null || mergedRemoteDeltas) {
      this.#emitPeerPingUpdate(
        fromClientId,
        this.#peerPings.get(fromClientId) ?? null
      );
    }

    // One-time immediate follow-up when first hearing from a peer so both sides
    // complete their reciprocal delta exchange and obtain exact 2-way RTT immediately.
    if (isFirstFromPeer) {
      this.#sendPeerPingTo(fromClientId, fromClientId);
    }
  }

  #emitPeerPingUpdate(clientId: string, rttMs: number | null): void {
    if (this.#peerPingListeners.size === 0) {
      return;
    }
    const peerEntry = this.#mesh
      .getAllPeerEntries()
      .find((entry) => entry.clientId === clientId);
    const event: PeerPingUpdateEvent = {
      clientId,
      ...(peerEntry ? { userId: peerEntry.userId } : {}),
      rttMs,
      pings: this.getPeerPings(),
    };
    for (const listener of this.#peerPingListeners) {
      listener(event);
    }
  }

  #clearPeerPing(clientId: string): void {
    this.#localRawDeltas.delete(clientId);
    this.#remoteRawDeltas.delete(clientId);
    this.#remoteRelayedPeers.delete(clientId);
    this.#remoteHiddenPeers.delete(clientId);
    for (const peerMap of this.#remoteRawDeltas.values()) {
      peerMap.delete(clientId);
    }
    for (const relayedSet of this.#remoteRelayedPeers.values()) {
      relayedSet.delete(clientId);
    }
    if (!this.#peerPings.delete(clientId)) {
      return;
    }
    this.#emitPeerPingUpdate(clientId, null);
  }

  onBroadcasterChange(
    listener: (broadcasterClientId: string | null, epoch: number) => void
  ): () => void {
    this.#broadcasterListeners.add(listener);
    return () => this.#broadcasterListeners.delete(listener);
  }

  /**
   * Synchronized room description variable (`get()`, `set()`, `on()`).
   * Any peer in the room can update it over the P2P mesh; the active broadcaster
   * automatically persists the latest value to `rooms.description` in PostgreSQL.
   */
  get description(): SyncedRoomDescription {
    return this.#descriptionNode;
  }

  #applyDescriptionValue(
    value: string | null,
    hlc: HlcTimestamp | null,
    meta: {
      op: 'set' | 'sync';
      source: 'local' | 'remote';
      fromClientId?: string;
      fromUserId?: number;
    }
  ): boolean {
    if (
      hlc !== null &&
      this.#descriptionHlc !== null &&
      compareHlc(hlc, this.#descriptionHlc) <= 0
    ) {
      return false;
    }
    const previousValue = this.#descriptionValue;
    if (hlc !== null) {
      this.#descriptionHlc = hlc;
    }
    this.#descriptionValue = value;
    this.#room = { ...this.#room, description: value };
    if (value !== previousValue) {
      const change: RoomDescriptionChange = {
        op: meta.op,
        value,
        previousValue,
        source: meta.source,
        ...(meta.fromClientId ? { fromClientId: meta.fromClientId } : {}),
        ...(meta.fromUserId !== undefined
          ? { fromUserId: meta.fromUserId }
          : {}),
      };
      for (const listener of this.#descriptionListeners) {
        listener(this.#descriptionNode, change);
      }
    }
    return true;
  }

  #setDescription(value: string | null): Promise<void> {
    if (this.#left) {
      return Promise.reject(new Error('Left room'));
    }
    if (value !== null && (typeof value !== 'string' || value.length > 4096)) {
      return Promise.reject(new Error('Invalid room description'));
    }
    const hlc = this.#hlc.tick();
    const reqId = `${this.#clientId}:desc:${++this.#descReqCounter}`;
    this.#applyDescriptionValue(value, hlc, {
      op: 'set',
      source: 'local',
      fromClientId: this.#clientId,
      fromUserId: this.#userId,
    });

    const wire: RoomDescriptionSetWire = {
      __lobbyRoomMeta: 'description.set',
      reqId,
      value,
      hlc,
      fromClientId: this.#clientId,
      fromUserId: this.#userId,
    };
    this.#mesh.broadcast('eventual', wire);

    return new Promise<void>((resolve, reject) => {
      this.#pendingDescRequests.set(reqId, {
        reqId,
        value,
        hlc,
        resolve,
        reject,
      });
      if (this.isBroadcaster) {
        void this.#scheduleDescriptionPersist();
      }
    });
  }

  #handleRoomMetaMessage(fromClientId: string, data: unknown): void {
    const raw = data as {
      __lobbyRoomMeta?: string;
      reqId?: unknown;
      value?: unknown;
      hlc?: HlcTimestamp | null;
      fromClientId?: unknown;
      fromUserId?: unknown;
    };
    if (raw.__lobbyRoomMeta === 'description.set') {
      const value: string | null | undefined =
        raw.value === null
          ? null
          : typeof raw.value === 'string'
            ? raw.value
            : undefined;
      if (value === undefined || (typeof value === 'string' && value.length > 4096)) {
        return;
      }
      if (!raw.hlc || typeof raw.hlc.physical !== 'number') {
        return;
      }
      this.#hlc.receive(raw.hlc);
      const entry = this.#mesh.getPeerEntry(fromClientId);
      this.#applyDescriptionValue(value, raw.hlc, {
        op: 'set',
        source: 'remote',
        fromClientId,
        fromUserId:
          entry?.userId ??
          (typeof raw.fromUserId === 'number' ? raw.fromUserId : undefined),
      });
      if (this.isBroadcaster) {
        if (typeof raw.reqId === 'string' && raw.reqId.length > 0) {
          this.#pendingRemoteDescAcks.push({
            toClientId: fromClientId,
            reqId: raw.reqId,
          });
        }
        void this.#scheduleDescriptionPersist();
      }
      return;
    }

    if (raw.__lobbyRoomMeta === 'description.ack') {
      const ackValue: string | null | undefined =
        raw.value === null
          ? null
          : typeof raw.value === 'string'
            ? raw.value
            : undefined;
      if (
        raw.hlc &&
        typeof raw.hlc.physical === 'number' &&
        ackValue !== undefined
      ) {
        this.#hlc.receive(raw.hlc);
        this.#applyDescriptionValue(ackValue, raw.hlc, {
          op: 'sync',
          source: 'remote',
          fromClientId,
        });
      }
      if (typeof raw.reqId === 'string') {
        const pending = this.#pendingDescRequests.get(raw.reqId);
        if (pending) {
          this.#pendingDescRequests.delete(raw.reqId);
          pending.resolve();
        }
      }
    }
  }

  async #scheduleDescriptionPersist(): Promise<void> {
    if (this.#descriptionPersistInFlight) {
      return;
    }
    this.#descriptionPersistInFlight = true;
    try {
      while (
        !this.#left &&
        this.isBroadcaster &&
        this.#ws &&
        this.#ws.readyState === 1 &&
        (this.#descriptionValue !== this.#descriptionPersistedValue ||
          this.#pendingDescRequests.size > 0 ||
          this.#pendingRemoteDescAcks.length > 0)
      ) {
        const targetValue = this.#descriptionValue;
        const targetHlc = this.#descriptionHlc;
        const localReqIds = Array.from(this.#pendingDescRequests.keys());
        const remoteAcks = this.#pendingRemoteDescAcks.splice(
          0,
          this.#pendingRemoteDescAcks.length
        );

        try {
          if (targetValue !== this.#descriptionPersistedValue) {
            const reply = await this.#sendWsRequest<RoomUpdatePayload>({
              v: PROTOCOL_VERSION,
              type: 'room.update',
              roomId: this.#room.id,
              payload: { description: targetValue },
            });
            const updated = (reply.payload as RoomUpdatedPayload).room;
            this.#descriptionPersistedValue = targetValue;
            this.#room = {
              ...updated,
              description: this.#descriptionValue,
            };
          }
        } catch (err) {
          // Put remote acks back if we lost connection transiently; reject on hard client errors.
          const msg = err instanceof Error ? err.message : String(err);
          const isHardError =
            msg.includes('Server error 400') ||
            msg.includes('Server error 404');
          if (isHardError) {
            for (const reqId of localReqIds) {
              const pending = this.#pendingDescRequests.get(reqId);
              if (pending) {
                this.#pendingDescRequests.delete(reqId);
                pending.reject(err instanceof Error ? err : new Error(msg));
              }
            }
          } else {
            this.#pendingRemoteDescAcks.unshift(...remoteAcks);
          }
          break;
        }

        for (const reqId of localReqIds) {
          const pending = this.#pendingDescRequests.get(reqId);
          if (pending) {
            this.#pendingDescRequests.delete(reqId);
            pending.resolve();
          }
        }
        for (const ack of remoteAcks) {
          const ackMsg: RoomDescriptionAckWire = {
            __lobbyRoomMeta: 'description.ack',
            reqId: ack.reqId,
            value: this.#descriptionValue,
            hlc: targetHlc,
          };
          this.#mesh.sendTo(ack.toClientId, 'eventual', ackMsg);
        }
      }
    } finally {
      this.#descriptionPersistInFlight = false;
    }
  }

  #onDescriptionBroadcasterSync(): void {
    if (this.#left) return;
    if (this.isBroadcaster) {
      void this.#scheduleDescriptionPersist();
      return;
    }
    const broadcasterId = this.#broadcasterClientId;
    if (!broadcasterId || this.#pendingDescRequests.size === 0) {
      return;
    }
    for (const pending of this.#pendingDescRequests.values()) {
      const wire: RoomDescriptionSetWire = {
        __lobbyRoomMeta: 'description.set',
        reqId: pending.reqId,
        value: pending.value,
        hlc: pending.hlc,
        fromClientId: this.#clientId,
        fromUserId: this.#userId,
      };
      this.#mesh.sendTo(broadcasterId, 'eventual', wire);
    }
  }

  /**
   * Subscribes to room connection status changes (`'connected'`, `'reconnecting'`,
   * `'disconnected'`), enabling game UIs to display a reconnecting indicator while
   * broadcaster recovery is in progress and local changes are cached.
   */
  onConnectionChange(
    listener: (event: RoomConnectionEvent) => void
  ): () => void {
    this.#connectionListeners.add(listener);
    return () => this.#connectionListeners.delete(listener);
  }

  /**
   * Subscribes to state divergence notifications fired when this client held
   * unpersisted local ordered events during a disconnect and discovered upon
   * reconnecting that the server already persisted newer/conflicting history.
   * `SharedState` resets to the authoritative server state automatically; apps
   * with extra local simulation state can use this event to reload/re-sync.
   */
  onStateDiverged(
    listener: (event: RoomStateDivergedEvent) => void
  ): () => void {
    this.#stateDivergedListeners.add(listener);
    return () => this.#stateDivergedListeners.delete(listener);
  }

  #waitForBroadcasterAssignment(): Promise<string | null> {
    if (this.#left || !this.#ws || this.#ws.readyState !== 1) {
      return Promise.resolve(null);
    }
    if (this.#broadcasterClientId) {
      return Promise.resolve(this.#broadcasterClientId);
    }
    return new Promise<string | null>((resolve) => {
      this.#broadcasterAssignWaiter = resolve;
    });
  }

  #setConnectionStatus(
    status: RoomConnectionStatus,
    reason?: RoomReconnectReason,
    attempt: number = 0
  ): void {
    if (this.#connectionStatus === status && status !== 'reconnecting') {
      return;
    }
    this.#connectionStatus = status;
    const event: RoomConnectionEvent = {
      status,
      ...(reason ? { reason } : {}),
      broadcasterClientId: this.#broadcasterClientId,
      epoch: this.#epoch,
      attempt,
    };
    for (const listener of this.#connectionListeners) {
      listener(event);
    }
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
    if (this.#mesh.getRelayedPeerIds().length > 0) {
      this.#deferredDetachRequested = true;
      return;
    }
    this.#deferredDetachRequested = false;
    this.#detached = true;
    this.#clearWsKeepalive();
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

  /**
   * Manually triggers broadcaster/server recovery (useful e.g. for a "Retry"
   * button in game UIs if automatic reconnection attempts were exhausted).
   */
  async reconnect(): Promise<void> {
    if (this.#left) {
      return;
    }
    await this.#recoverBroadcasterConnection('server-ws-lost');
  }

  async #openServerWs(timeoutMs: number): Promise<WebSocketInterface> {
    const wsUrl = `${this.#wsBaseUrl}/ws?v=${PROTOCOL_VERSION}&token=${encodeURIComponent(this.#token)}&clientId=${encodeURIComponent(this.#clientId)}`;
    this.#logger.debug('opening server WebSocket', {
      clientId: this.#clientId,
      timeoutMs,
    });
    const ws = new this.#WebSocketCtor(wsUrl);

    await new Promise<WelcomePayload>((resolve, reject) => {
      let settled = false;
      let timerId: number | null = null;
      const cleanup = () => {
        ws.removeEventListener('message', onMessage);
        ws.removeEventListener('close', onClose);
        if (timerId !== null) {
          this.#clock.clearTimeout(timerId);
          timerId = null;
        }
      };
      const onMessage = (event: MessageEvent) => {
        if (settled) return;
        let msg: WireMessage;
        try {
          msg = JSON.parse(event.data as string) as WireMessage;
        } catch {
          return;
        }
        if (msg.type === 'welcome') {
          settled = true;
          cleanup();
          resolve(msg.payload as WelcomePayload);
        }
      };
      const onClose = (event: { code?: number; reason?: string }) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(
          new Error(
            `Reconnect failed (code=${event.code}, reason=${event.reason})`
          )
        );
      };
      ws.addEventListener('message', onMessage);
      ws.addEventListener('close', onClose, { once: true });
      if (timeoutMs > 0) {
        timerId = this.#clock.setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          try {
            ws.close(4008, 'Welcome timeout');
          } catch {
            // Ignore close errors.
          }
          reject(new Error(`WebSocket welcome timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }
    });

    if (this.#left) {
      ws.close(1000, 'Left room');
      throw new Error('Left room');
    }

    this.#ws = ws;
    this.#detached = false;
    this.#attachWsListeners(ws);
    this.#scheduleWsKeepalive();
    this.#logger.info('server WebSocket connected', {
      clientId: this.#clientId,
    });
    return ws;
  }

  async #waitForPeerMeshRecovery(
    targetClientId: string,
    timeoutMs: number
  ): Promise<boolean> {
    if (this.#mesh.isPeerReady(targetClientId)) {
      return true;
    }
    if (this.#left) {
      return false;
    }
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let timerId: number | null = null;
      const finish = (ok: boolean, note?: string) => {
        if (settled) return;
        settled = true;
        if (timerId !== null) {
          this.#clock.clearTimeout(timerId);
          timerId = null;
        }
        unsubReady();
        unsubDisc();
        unsubLeft();
        if (!ok && note) {
          this.#logger.warn('mesh recovery waiter finished unsuccessfully', {
            targetClientId,
            note,
          });
        }
        resolve(ok);
      };
      const unsubReady = this.#mesh.onPeerReady((entry) => {
        if (entry.clientId === targetClientId) {
          finish(true);
        }
      });
      const unsubDisc = this.#mesh.onPeerDisconnected((id) => {
        if (id === targetClientId) {
          finish(false, 'peer-disconnected');
        }
      });
      const unsubLeft = this.#mesh.onPeerLeft((id) => {
        if (id === targetClientId) {
          finish(false, 'peer-left');
        }
      });
      if (timeoutMs > 0) {
        timerId = this.#clock.setTimeout(() => {
          finish(false, `timeout-${timeoutMs}ms`);
        }, timeoutMs);
      }
      if (this.#mesh.isPeerReady(targetClientId)) {
        finish(true);
      }
    });
  }

  async #waitForPeerVoiceRecovery(
    targetClientId: string,
    timeoutMs: number
  ): Promise<boolean> {
    if (!this.#voice.connected || this.#left) {
      return true;
    }
    const current = this.#voice.getPeerAudioState(targetClientId);
    if (!current.voiceJoined || current.connected) {
      return true;
    }
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let timerId: number | null = null;
      const finish = (ok: boolean, note?: string) => {
        if (settled) return;
        settled = true;
        if (timerId !== null) {
          this.#clock.clearTimeout(timerId);
          timerId = null;
        }
        unsubParticipants();
        unsubState();
        unsubLost();
        if (!ok && note) {
          this.#logger.warn('voice recovery waiter finished unsuccessfully', {
            targetClientId,
            note,
          });
        }
        resolve(ok);
      };
      const check = () => {
        if (this.#left || !this.#voice.connected) {
          finish(true);
          return;
        }
        const st = this.#voice.getPeerAudioState(targetClientId);
        if (!st.voiceJoined || st.connected) {
          finish(true);
        } else if (st.connectionState === 'failed') {
          finish(false, 'voice-failed');
        }
      };
      const unsubParticipants = this.#voice.on('participants', check);
      const unsubState = this.#voice.on('statechange', check);
      const unsubLost = this.#voice.on('peerconnectionlost', (id, st) => {
        if (id === targetClientId) {
          finish(false, `voice-${st}`);
        }
      });
      if (timeoutMs > 0) {
        timerId = this.#clock.setTimeout(() => {
          finish(false, `timeout-${timeoutMs}ms`);
        }, timeoutMs);
      }
      check();
    });
  }

  #waitDelay(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const done = () => {
        if (this.#reconnectTimerId !== null) {
          this.#clock.clearTimeout(this.#reconnectTimerId);
          this.#reconnectTimerId = null;
        }
        this.#cancelReconnectDelay = null;
        resolve();
      };
      this.#cancelReconnectDelay = done;
      this.#reconnectTimerId = this.#clock.setTimeout(done, ms);
    });
  }

  #handleBroadcasterStalled(stalledBroadcasterId: string | null): void {
    if (this.#left || this.#reconnecting || this.isBroadcaster) {
      return;
    }
    this.#logger.warn(
      'broadcaster unresponsive to state confirmations; escalating recovery',
      {
        stalledBroadcasterId,
        broadcasterClientId: this.#broadcasterClientId,
        epoch: this.#epoch,
        wsConnected: this.isServerWsConnected,
      }
    );
    if (
      stalledBroadcasterId &&
      stalledBroadcasterId === this.#broadcasterClientId
    ) {
      if (
        this.isServerWsConnected &&
        this.#mesh.isPeerRelayed(stalledBroadcasterId)
      ) {
        // Already on WS relay, so broadcaster itself may be frozen/unresponsive.
        // Ask the server to run a health.ping liveness probe / failover.
        this.#sendWs<BroadcasterUnresponsivePayload>({
          v: PROTOCOL_VERSION,
          type: 'broadcaster.unresponsive',
          roomId: this.#room.id,
          payload: {
            broadcasterClientId: stalledBroadcasterId,
            epoch: this.#epoch,
          },
        });
        return;
      }
      // Tear down any silently black-holed / half-open direct WebRTC channel so
      // recovery negotiates a fresh link (or falls back to WS relay / failover).
      this.#mesh.forceDisconnectPeer(stalledBroadcasterId);
      if (this.isServerWsConnected) {
        this.#sendWs<BroadcasterUnresponsivePayload>({
          v: PROTOCOL_VERSION,
          type: 'broadcaster.unresponsive',
          roomId: this.#room.id,
          payload: {
            broadcasterClientId: stalledBroadcasterId,
            epoch: this.#epoch,
          },
        });
      }
      void this.#recoverBroadcasterConnection('broadcaster-mesh-lost');
      return;
    }
    void this.#recoverBroadcasterConnection('server-ws-lost');
  }

  async #recoverBroadcasterConnection(
    reason: RoomReconnectReason
  ): Promise<void> {
    if (this.#left) {
      return;
    }
    this.#state.setDisconnected(false);
    if (this.#reconnecting) {
      this.#logger.debug('recovery already in progress; queueing reason', {
        reason,
      });
      this.#pendingRecoveryReason = reason;
      if (reason !== 'server-ws-lost') {
        this.#state.setReconnecting(true);
      }
      return;
    }

    this.#reconnecting = true;
    this.#pendingRecoveryReason = null;
    const p2pBroadcasterHealthy =
      reason === 'server-ws-lost' &&
      (this.isBroadcaster ||
        (this.#broadcasterClientId !== null &&
          this.#mesh.isPeerReady(this.#broadcasterClientId)));
    if (!p2pBroadcasterHealthy) {
      this.#state.setReconnecting(true);
    }
    let currentReason: RoomReconnectReason = reason;
    const stepTimeout = this.#reconnectStepTimeoutMs;

    this.#logger.info('starting broadcaster recovery', {
      reason,
      clientId: this.#clientId,
      broadcasterClientId: this.#broadcasterClientId,
      epoch: this.#epoch,
    });

    try {
      for (let attempt = 1; attempt <= this.#maxReconnectAttempts; attempt++) {
        if (this.#left) {
          return;
        }
        this.#logger.info('recovery attempt', {
          attempt,
          maxAttempts: this.#maxReconnectAttempts,
          reason: currentReason,
          wsReadyState: this.#ws?.readyState ?? null,
        });
        this.#setConnectionStatus('reconnecting', currentReason, attempt);

        try {
          const openedFreshWs = !this.#ws || this.#ws.readyState !== 1;
          if (openedFreshWs) {
            await this.#openServerWs(stepTimeout);
          }

          let reply: WireMessage;
          try {
            reply = await this.#sendWsRequest(
              {
                v: PROTOCOL_VERSION,
                type: 'room.join',
                roomId: this.#room.id,
                payload: {
                  ...(this.#roomCode ? { code: this.#roomCode } : {}),
                  roomTime: Math.max(0, this.now()),
                },
              },
              stepTimeout
            );
          } catch (joinErr) {
            // If room.join timed out or failed on an existing WS (e.g. half-open dead socket),
            // force-close the socket so the next attempt opens a fresh WebSocket.
            this.#logger.warn('room.join failed during recovery; resetting WS', {
              attempt,
              error: joinErr instanceof Error ? joinErr.message : String(joinErr),
            });
            this.#forceCloseWs('Recovery join failed');
            throw joinErr;
          }

          if (this.#left) {
            return;
          }

          const joined = reply.payload as RoomJoinedPayload;
          const prevBroadcaster = this.#broadcasterClientId;
          const prevEpoch = this.#epoch;

          this.#broadcasterClientId = joined.broadcasterClientId;
          this.#epoch = joined.epoch;
          if (typeof joined.relayAllowed === 'boolean') {
            this.#relayAllowed = joined.relayAllowed;
          }
          this.#eagerRelay = Boolean(this.#relayAllowed && joined.eagerRelay);
          this.#mesh.setEagerRelay(this.#eagerRelay);
          this.#applyServerTurnCredentials(joined.turn ?? null);
          if (typeof joined.roomTime === 'number') {
            const targetRoomTime = Math.max(joined.roomTime, this.now());
            this.#timeSync.reset();
            this.#timeSync.seed(targetRoomTime);
          }
          this.#logger.info('server room.joined during recovery', {
            attempt,
            prevBroadcaster,
            newBroadcaster: this.#broadcasterClientId,
            prevEpoch,
            newEpoch: this.#epoch,
            peers: joined.peers.map((p) => p.clientId),
          });

          let targetBroadcaster = this.#broadcasterClientId;
          const meshToBroadcasterReady =
            targetBroadcaster === this.#clientId ||
            (targetBroadcaster !== null &&
              this.#mesh.isPeerReady(targetBroadcaster));

          let divergedEvent: Omit<
            RoomStateDivergedEvent,
            'broadcasterClientId' | 'epoch'
          > | null = null;
          if (this.#room.persistence_mode === 'persisted') {
            const hydration = this.#state.applyServerHydration(
              joined.snapshot,
              joined.events,
              joined.lastSeq,
              {
                broadcasterClientId: targetBroadcaster,
                meshToBroadcasterReady,
              }
            );
            if (hydration.diverged) {
              divergedEvent = {
                localLastSeq: hydration.localLastSeq,
                previousPersistedSeq: hydration.previousPersistedSeq,
                serverLastSeq: hydration.serverLastSeq,
              };
              this.#logger.warn(
                'state diverged from server during disconnect; adopted server state',
                {
                  localLastSeq: hydration.localLastSeq,
                  previousPersistedSeq: hydration.previousPersistedSeq,
                  serverLastSeq: hydration.serverLastSeq,
                  broadcasterClientId: targetBroadcaster,
                  epoch: this.#epoch,
                }
              );
            }
          }

          // Ensure all active server peers and member records are synced.
          const hadTargetRecordBeforeSync =
            targetBroadcaster !== null &&
            this.#mesh.getPeerHandshakeState(targetBroadcaster) !== 'missing';
          for (const peer of joined.peers) {
            this.#rememberPeerPublicKeys(peer);
            this.#mesh.addPeer(peer);
          }
          this.#syncMembersFromServer(joined.members, joined.peers, true);

          if (!targetBroadcaster) {
            // Server is in post-restart grace period waiting for the previous
            // broadcaster to reconnect. Stay in connecting/reconnecting state
            // until broadcaster.assigned arrives (or the WS closes).
            this.#logger.info(
              'waiting for server to assign broadcaster after restart',
              { attempt }
            );
            targetBroadcaster = await this.#waitForBroadcasterAssignment();
          }

          let recovered = true;

          if (targetBroadcaster && targetBroadcaster !== this.#clientId) {
            // Either a new broadcaster was elected or we lost our link to the previous one.
            if (!this.#mesh.isPeerReady(targetBroadcaster)) {
              // When we opened a fresh WS on attempt 1 with no stale record, the
              // server just sent `room.peer_joined` to the broadcaster and `addPeer`
              // already started a glare-free deterministic handshake; only force an
              // extra `reconnectPeer` offer when reusing an open WS, replacing a
              // stale record, or retrying on attempt > 1.
              const shouldForceOffer =
                !openedFreshWs || hadTargetRecordBeforeSync || attempt > 1;
              if (shouldForceOffer) {
                this.#logger.debug('reconnecting mesh to broadcaster', {
                  targetBroadcaster,
                  attempt,
                });
                this.#mesh.reconnectPeer(targetBroadcaster);
              }
              recovered = await this.#waitForPeerMeshRecovery(
                targetBroadcaster,
                stepTimeout
              );
            }

            if (recovered && !this.#left && this.#voice.connected) {
              const voicePeer =
                this.#voice.getPeerAudioState(targetBroadcaster);
              if (voicePeer.voiceJoined && !voicePeer.connected) {
                this.#logger.debug('reconnecting voice to broadcaster', {
                  targetBroadcaster,
                  attempt,
                });
                this.#voice.reconnectPeer(targetBroadcaster);
                const voiceOk = await this.#waitForPeerVoiceRecovery(
                  targetBroadcaster,
                  stepTimeout
                );
                if (!voiceOk && attempt < this.#maxReconnectAttempts) {
                  recovered = false;
                }
              }
            }
          } else if (!targetBroadcaster) {
            recovered = false;
          }

          if (this.#left) {
            return;
          }

          if (recovered) {
            this.#logger.info('broadcaster recovery succeeded', {
              attempt,
              broadcasterClientId: this.#broadcasterClientId,
              isBroadcaster: this.isBroadcaster,
              epoch: this.#epoch,
            });
            this.#state.setReconnecting(false);
            this.#state.onBroadcasterChanged(this.#broadcasterClientId, {
              resync: true,
            });
            this.#onDescriptionBroadcasterSync();
            if (
              prevBroadcaster !== this.#broadcasterClientId ||
              prevEpoch !== this.#epoch
            ) {
              this.#lastBroadcasterChangeAtMs = this.#clock.performance.now();
              this.#broadcasterCandidateStreak = null;
              for (const listener of this.#broadcasterListeners) {
                listener(this.#broadcasterClientId, this.#epoch);
              }
            }
            this.#reconnecting = false;
            this.#setConnectionStatus('connected', undefined, 0);
            this.#scheduleWsKeepalive();
            this.#startBroadcasterConnectWatchdog();
            if (this.isBroadcaster) {
              this.#scheduleBackgroundHandoffIfHidden();
            } else {
              this.#clearBackgroundHandoffTimer();
            }

            if (divergedEvent) {
              const fullEvent: RoomStateDivergedEvent = {
                ...divergedEvent,
                broadcasterClientId: this.#broadcasterClientId,
                epoch: this.#epoch,
              };
              for (const listener of Array.from(this.#stateDivergedListeners)) {
                listener(fullEvent);
              }
            }

            const queuedReason = this.#pendingRecoveryReason;
            this.#pendingRecoveryReason = null;
            if (queuedReason && this.#broadcasterClientId !== this.#clientId) {
              const meshDown =
                this.#broadcasterClientId !== null &&
                !this.#mesh.isPeerReady(this.#broadcasterClientId);
              const voiceDown =
                this.#voice.connected &&
                this.#broadcasterClientId !== null &&
                this.#voice.getPeerAudioState(this.#broadcasterClientId)
                  .voiceJoined &&
                !this.#voice.getPeerAudioState(this.#broadcasterClientId)
                  .connected;
              if (meshDown || voiceDown) {
                void this.#recoverBroadcasterConnection(queuedReason);
              }
            }
            return;
          }
        } catch (err) {
          this.#logger.warn('recovery attempt threw error', {
            attempt,
            error: err instanceof Error ? err.message : String(err),
          });
          // If the Lobby server is unreachable, try re-negotiating the broadcaster
          // DataChannel by forwarding WebRTC signals through other connected peers.
          const targetBroadcaster = this.#broadcasterClientId;
          if (
            !this.#left &&
            !this.isBroadcaster &&
            targetBroadcaster &&
            targetBroadcaster !== this.#clientId &&
            !this.#mesh.isPeerReady(targetBroadcaster) &&
            this.#mesh.canForwardSignalTo(targetBroadcaster)
          ) {
            this.#logger.info(
              'server unreachable during recovery; attempting peer-forwarded mesh reconnect to broadcaster',
              { attempt, targetBroadcaster }
            );
            this.#mesh.reconnectPeer(targetBroadcaster);
            const peerRecovered = await this.#waitForPeerMeshRecovery(
              targetBroadcaster,
              stepTimeout
            );
            if (peerRecovered && !this.#left) {
              if (this.#voice.connected) {
                const voicePeer =
                  this.#voice.getPeerAudioState(targetBroadcaster);
                if (voicePeer.voiceJoined && !voicePeer.connected) {
                  this.#voice.reconnectPeer(targetBroadcaster);
                  await this.#waitForPeerVoiceRecovery(
                    targetBroadcaster,
                    stepTimeout
                  );
                }
              }
              this.#state.setReconnecting(false);
              this.#setConnectionStatus('connected', undefined, 0);
              return;
            }
          }
        }

        if (this.#left) {
          return;
        }
        if (attempt < this.#maxReconnectAttempts) {
          if (this.#pendingRecoveryReason) {
            currentReason = this.#pendingRecoveryReason;
            this.#pendingRecoveryReason = null;
          }
          const delayMs = Math.min(
            this.#reconnectMaxDelayMs,
            this.#reconnectBaseDelayMs * Math.pow(2, attempt - 1)
          );
          this.#logger.debug('waiting before next recovery attempt', {
            nextAttempt: attempt + 1,
            delayMs,
          });
          await this.#waitDelay(delayMs);
        }
      }

      // Exhausted reconnect attempts.
      this.#logger.error('broadcaster recovery exhausted all attempts', {
        attempts: this.#maxReconnectAttempts,
        reason: currentReason,
      });
      this.#reconnecting = false;
      this.#state.setReconnecting(false);
      this.#state.setDisconnected(
        true,
        `Room disconnected (${currentReason}) after ${this.#maxReconnectAttempts} reconnect attempts`
      );
      if (!this.#left) {
        this.#setConnectionStatus(
          'disconnected',
          currentReason,
          this.#maxReconnectAttempts
        );
      }
    } finally {
      if (this.#reconnecting) {
        this.#reconnecting = false;
        this.#state.setReconnecting(false);
      }
    }
  }

  /**
   * Configures optional default values on the room's shared state dictionary
   * and returns the typed state proxy.
   */
  defineState<T extends Record<string, unknown>>(
    defaults?: T
  ): SharedStateRoot<T> {
    if (defaults) {
      this.#state.setDefaults(defaults);
    }
    return this.#state.proxy as unknown as SharedStateRoot<T>;
  }

  async waitForMesh(targetClientIds?: string[]): Promise<void> {
    await this.#mesh.waitForPeers(targetClientIds);
    if (this.#broadcasterOnlyWs && !this.isBroadcaster && !this.#left) {
      await this.#state.ready;
      this.detachServerWs();
    }
  }

  /**
   * Resolves once this client is either the active broadcaster itself OR has an
   * open, authenticated WebRTC mesh link to the current broadcaster. Safely tracks
   * mid-connect broadcaster changes (including promotion of this client if the
   * original broadcaster leaves before the mesh finishes connecting).
   */
  async waitForBroadcaster(): Promise<void> {
    const isSatisfied = () =>
      this.#left ||
      this.isBroadcaster ||
      (this.#broadcasterClientId !== null &&
        this.#mesh.isPeerReady(this.#broadcasterClientId));

    if (!isSatisfied()) {
      await new Promise<void>((resolve) => {
        const check = () => {
          if (isSatisfied()) {
            unsubBroadcaster();
            unsubReady();
            unsubLeft();
            this.#leaveListeners.delete(check);
            resolve();
          }
        };
        const unsubBroadcaster = this.onBroadcasterChange(check);
        const unsubReady = this.#mesh.onPeerReady(check);
        const unsubLeft = this.#mesh.onPeerLeft(check);
        this.#leaveListeners.add(check);
      });
    }

    if (this.#broadcasterOnlyWs && !this.isBroadcaster && !this.#left) {
      await this.#state.ready;
      this.detachServerWs();
    }
  }

  async syncTime(): Promise<{ rttMs: number; offsetMs: number }> {
    const stats = this.#autoStatsReporting
      ? await this.#collectBroadcasterStats()
      : undefined;
    const sendTime = Math.round(this.#clock.performance.now());
    const reply = await this.#sendWsRequest<PingPayload>({
      v: PROTOCOL_VERSION,
      type: 'ping',
      roomId: this.#room.id,
      payload: stats
        ? { clientSendTime: sendTime, stats }
        : { clientSendTime: sendTime },
    });
    const pong = reply.payload as PongPayload;
    const receiveTime = Math.round(this.#clock.performance.now());
    return this.#timeSync.applySample(
      pong.clientSendTime,
      pong.roomTime ?? pong.serverTime,
      receiveTime
    );
  }

  async commitSnapshot(): Promise<void> {
    await this.#state.commitSnapshot();
  }

  #buildBroadcasterStats(localMedia: {
    directBytes: number;
    turnRelayBytes: number;
  }): StatsReportPayload | undefined {
    if (this.#left || !this.isBroadcaster) {
      return undefined;
    }
    const localDelta = this.#mesh.consumeP2pTrafficDelta();
    const p2pMessages = this.#pendingP2pMessages + localDelta.messages;
    const p2pBytes = this.#pendingP2pBytes + localDelta.bytes;
    const mediaBytes = this.#pendingMediaBytes + localMedia.directBytes;
    const relayMessages = this.#pendingRelayMessages + localDelta.relayMessages;
    const relayBytes = this.#pendingRelayBytes + localDelta.relayBytes;
    const relayMediaBytes =
      this.#pendingRelayMediaBytes + localMedia.turnRelayBytes;
    this.#pendingP2pMessages = 0;
    this.#pendingP2pBytes = 0;
    this.#pendingMediaBytes = 0;
    this.#pendingRelayMessages = 0;
    this.#pendingRelayBytes = 0;
    this.#pendingRelayMediaBytes = 0;
    if (
      p2pMessages <= 0 &&
      p2pBytes <= 0 &&
      mediaBytes <= 0 &&
      relayMessages <= 0 &&
      relayBytes <= 0 &&
      relayMediaBytes <= 0
    ) {
      return undefined;
    }
    const intervalMs =
      this.#wsKeepaliveIntervalMs > 0
        ? this.#wsKeepaliveIntervalMs
        : this.#statsReportIntervalMs;
    const rankedPeers = this.getConnectivityScores()
      .map((s) => s.clientId)
      .filter((id) => id !== this.#clientId)
      .slice(0, 8);
    return {
      epoch: this.#epoch,
      intervalMs,
      p2pMessages,
      p2pBytes,
      ...(mediaBytes > 0 ? { mediaBytes } : {}),
      ...(relayMessages > 0 ? { relayMessages } : {}),
      ...(relayBytes > 0 ? { relayBytes } : {}),
      ...(relayMediaBytes > 0 ? { relayMediaBytes } : {}),
      activePeers: this.#mesh.getAllPeerEntries().length + 1,
      ...(rankedPeers.length > 0 ? { rankedPeers } : {}),
    };
  }

  async #consumeLocalMediaBytesDelta(): Promise<{
    directBytes: number;
    turnRelayBytes: number;
  }> {
    const [voice, video] = await Promise.all([
      this.#voice.connected
        ? this.#voice.consumeMediaBytesSentBreakdown()
        : Promise.resolve({ directBytes: 0, turnRelayBytes: 0 }),
      this.#video.hasActiveOutbound
        ? this.#video.consumeMediaBytesSentBreakdown()
        : Promise.resolve({ directBytes: 0, turnRelayBytes: 0 }),
    ]);
    return {
      directBytes: voice.directBytes + video.directBytes,
      turnRelayBytes: voice.turnRelayBytes + video.turnRelayBytes,
    };
  }

  async #collectBroadcasterStats(): Promise<StatsReportPayload | undefined> {
    if (this.#left || !this.isBroadcaster) {
      return undefined;
    }
    const localMedia = await this.#consumeLocalMediaBytesDelta();
    return this.#buildBroadcasterStats(localMedia);
  }

  #flushStatsSync(localMedia: {
    directBytes: number;
    turnRelayBytes: number;
  }): void {
    if (this.#left) {
      return;
    }
    if (this.isBroadcaster) {
      const stats = this.#buildBroadcasterStats(localMedia);
      if (stats && this.#ws && this.#ws.readyState === 1) {
        this.#sendWs<PingPayload>({
          v: PROTOCOL_VERSION,
          type: 'ping',
          roomId: this.#room.id,
          payload: {
            clientSendTime: Math.round(this.#clock.performance.now()),
            stats,
          },
        });
      }
      return;
    }

    const localDelta = this.#mesh.consumeP2pTrafficDelta();
    const localRelayMessages = localDelta.relayMessages;
    const localRelayBytes = localDelta.relayBytes;
    const localRelayMediaBytes = localMedia.turnRelayBytes;
    if (
      (localDelta.messages > 0 ||
        localDelta.bytes > 0 ||
        localMedia.directBytes > 0 ||
        localRelayMessages > 0 ||
        localRelayBytes > 0 ||
        localRelayMediaBytes > 0) &&
      this.#broadcasterClientId
    ) {
      this.#mesh.sendTo(this.#broadcasterClientId, 'transient', {
        __lobbyStats: 'p2p',
        messages: localDelta.messages,
        bytes: localDelta.bytes,
        ...(localMedia.directBytes > 0
          ? { mediaBytes: localMedia.directBytes }
          : {}),
        ...(localRelayMessages > 0 ? { relayMessages: localRelayMessages } : {}),
        ...(localRelayBytes > 0 ? { relayBytes: localRelayBytes } : {}),
        ...(localRelayMediaBytes > 0
          ? { relayMediaBytes: localRelayMediaBytes }
          : {}),
      });
    }
  }

  /**
   * Flushes local P2P data and media traffic counters: non-broadcasters forward
   * their deltas to the designated broadcaster over WebRTC, and the broadcaster
   * piggybacks the aggregated room totals onto a room-scoped `ping` message.
   */
  reportStatsNow(): Promise<void> {
    if (this.#left) {
      return Promise.resolve();
    }
    if (!this.#voice.connected && !this.#video.hasActiveOutbound) {
      this.#flushStatsSync({ directBytes: 0, turnRelayBytes: 0 });
      return Promise.resolve();
    }
    return this.#consumeLocalMediaBytesDelta().then((localMedia) => {
      this.#flushStatsSync(localMedia);
    });
  }

  async leave(): Promise<void> {
    if (this.#left) {
      return;
    }
    this.#left = true;
    if (this.#statsTimerId !== null) {
      this.#clock.clearInterval(this.#statsTimerId);
      this.#statsTimerId = null;
    }
    this.#clearWsKeepalive();
    this.#clearTurnRefreshTimer();
    this.#clearBroadcasterConnectWatchdog();
    this.#clearBackgroundHandoffTimer();
    this.#clearAllPeerReconnects();
    if (this.#unsubVisibilityChange) {
      this.#unsubVisibilityChange();
      this.#unsubVisibilityChange = null;
    }
    if (this.#peerPingTimerId !== null) {
      this.#clock.clearInterval(this.#peerPingTimerId);
      this.#peerPingTimerId = null;
    }
    this.#peerPingSliceOffset = 0;
    this.#localRawDeltas.clear();
    this.#remoteRawDeltas.clear();
    this.#remoteRelayedPeers.clear();
    this.#remoteHiddenPeers.clear();
    this.#peerPings.clear();
    this.#peerPingListeners.clear();
    this.#broadcasterCandidateStreak = null;
    if (
      this.#onWindowOnline &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('online', this.#onWindowOnline);
      this.#onWindowOnline = null;
    }
    if (
      this.#onWindowPageShow &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('pageshow', this.#onWindowPageShow);
      this.#onWindowPageShow = null;
    }
    void this.#releaseWakeLock();
    if (this.#cancelReconnectDelay) {
      this.#cancelReconnectDelay();
    } else if (this.#reconnectTimerId !== null) {
      this.#clock.clearTimeout(this.#reconnectTimerId);
      this.#reconnectTimerId = null;
    }
    if (this.#broadcasterAssignWaiter) {
      const resolveWaiter = this.#broadcasterAssignWaiter;
      this.#broadcasterAssignWaiter = null;
      resolveWaiter(null);
    }
    this.#setConnectionStatus('disconnected', undefined, 0);
    for (const listener of Array.from(this.#leaveListeners)) {
      listener();
    }
    this.#leaveListeners.clear();
    this.#memberListeners.clear();
    this.#state.destroy();
    this.#voice.destroy();
    this.#video.destroy();
    this.#mesh.close();
    if (this.#ws && this.#ws.readyState === 1) {
      this.#sendWs({
        v: PROTOCOL_VERSION,
        type: 'room.leave',
        roomId: this.#room.id,
      });
      this.#ws.close(1000, 'Left room');
    } else if (this.#detached && this.#leaveRoomHttp) {
      await this.#leaveRoomHttp().catch(() => {
        // Ignore best-effort HTTP leave errors on teardown.
      });
    }
    this.#ws = null;
    this.#rejectAllPendingRequests('Left room');
    for (const pending of this.#pendingDescRequests.values()) {
      pending.reject(new Error('Left room'));
    }
    this.#pendingDescRequests.clear();
    this.#pendingRemoteDescAcks = [];
  }

  #sendWs<T>(msg: WireMessage<T>): void {
    if (!this.#ws || this.#ws.readyState !== 1) {
      return;
    }
    this.#ws.send(JSON.stringify(msg));
  }

  #sendWsRequest<T>(
    msg: WireMessage<T>,
    timeoutMs?: number
  ): Promise<WireMessage> {
    const id = `r-${++this.#reqCounter}`;
    return new Promise<WireMessage>((resolve, reject) => {
      if (!this.#ws || this.#ws.readyState !== 1) {
        reject(new Error('Server WebSocket is not connected'));
        return;
      }
      let timerId: number | null = null;
      if (timeoutMs && timeoutMs > 0) {
        timerId = this.#clock.setTimeout(() => {
          const entry = this.#pendingRequests.get(id);
          if (!entry) return;
          this.#pendingRequests.delete(id);
          entry.reject(
            new Error(`WebSocket request ${msg.type} timed out after ${timeoutMs}ms`)
          );
        }, timeoutMs);
      }
      this.#pendingRequests.set(id, { resolve, reject, timerId });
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
      if (pending.timerId !== null) {
        this.#clock.clearTimeout(pending.timerId);
      }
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
      case 'turn.credentials': {
        const turn = msg.payload as TurnCredentialsPayload;
        this.#applyServerTurnCredentials(turn);
        return;
      }
      case 'health.ping': {
        const ping = (msg.payload || {}) as HealthPingPayload;
        this.#sendWs<HealthPongPayload>({
          v: PROTOCOL_VERSION,
          type: 'health.pong',
          payload: { probeId: ping.probeId },
        });
        return;
      }
      case 'room.peer_joined': {
        const peer = msg.payload as PeerDirectoryEntry;
        this.#logger.debug('ws room.peer_joined', { clientId: peer.clientId });
        this.#rememberPeerPublicKeys(peer);
        this.#clearPeerReconnect(peer.clientId, true);
        const prevState = this.#mesh.getPeerHandshakeState(peer.clientId);
        this.#mesh.addPeer(peer);
        if (
          prevState !== 'missing' &&
          prevState !== 'ready' &&
          prevState !== 'relayed' &&
          this.#clientId < peer.clientId
        ) {
          this.#mesh.reconnectPeer(peer.clientId);
        }
        const existing = this.#members.get(peer.userId);
        this.#members.set(peer.userId, {
          userId: peer.userId,
          username: peer.username,
          alias: peer.alias,
          preferredColor:
            peer.preferredColor !== undefined
              ? (peer.preferredColor ?? null)
              : (existing?.preferredColor ?? null),
          avatar:
            peer.avatar !== undefined
              ? (peer.avatar ?? null)
              : (existing?.avatar ?? null),
          joinedAt: existing?.joinedAt ?? new Date(this.#timeSync.now()).toISOString(),
          leftAt: null,
        });
        this.#emitMembersChange();
        return;
      }
      case 'room.peer_left': {
        const left = msg.payload as PeerLeftPayload;
        this.#logger.info('ws room.peer_left', { clientId: left.clientId });
        this.#clearPeerReconnect(left.clientId, true);
        this.#mesh.removePeer(left.clientId);
        const existing = this.#members.get(left.userId);
        if (existing && left.leftRoom) {
          const stillConnected = this.#mesh
            .getAllPeerEntries()
            .some((p) => p.userId === left.userId);
          if (!stillConnected) {
            existing.leftAt =
              left.leftAt ?? new Date(this.#timeSync.now()).toISOString();
          }
        }
        this.#emitMembersChange();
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
      case 'room.updated': {
        const updated = (msg.payload as RoomUpdatedPayload)?.room;
        if (updated && updated.id === this.#room.id) {
          const serverDesc = updated.description ?? null;
          if (this.#descriptionHlc === null) {
            this.#descriptionPersistedValue = serverDesc;
            this.#room = updated;
            this.#applyDescriptionValue(serverDesc, null, {
              op: 'sync',
              source: 'remote',
            });
          } else {
            if (serverDesc === this.#descriptionValue) {
              this.#descriptionPersistedValue = serverDesc;
            }
            this.#room = {
              ...updated,
              description: this.#descriptionValue,
            };
          }
        }
        return;
      }
      case 'broadcaster.assigned': {
        const assigned = msg.payload as BroadcasterAssignedPayload;
        this.#logger.info('ws broadcaster.assigned', assigned);
        this.#applyBroadcasterAssignment(assigned, true);
        return;
      }
    }
  }

  #applyBroadcasterAssignment(
    assigned: BroadcasterAssignedPayload,
    fromServerWs: boolean = false
  ): void {
    const prevBroadcaster = this.#broadcasterClientId;
    const prevEpoch = this.#epoch;

    if (
      typeof assigned.roomTime === 'number' &&
      assigned.roomTime > this.now()
    ) {
      this.#timeSync.reset();
      this.#timeSync.seed(assigned.roomTime);
    }

    // Ignore stale or already-applied assignments (e.g. WS broadcaster.assigned
    // arriving after the retiring broadcaster's faster P2P handoff notice).
    if (assigned.broadcasterClientId) {
      if (assigned.epoch < prevEpoch) {
        return;
      }
      if (
        assigned.epoch === prevEpoch &&
        assigned.broadcasterClientId === prevBroadcaster
      ) {
        if (this.#broadcasterAssignWaiter) {
          const resolveWaiter = this.#broadcasterAssignWaiter;
          this.#broadcasterAssignWaiter = null;
          resolveWaiter(assigned.broadcasterClientId);
        }
        return;
      }
    }

    this.#broadcasterClientId = assigned.broadcasterClientId;
    this.#epoch = assigned.epoch;

    // When the retiring broadcaster receives server confirmation of a handoff,
    // immediately notify all mesh peers over P2P so detached `broadcasterOnlyWs`
    // peers (and slow-WS peers) learn the new broadcaster without waiting on WS.
    if (
      fromServerWs &&
      prevBroadcaster === this.#clientId &&
      assigned.broadcasterClientId &&
      assigned.broadcasterClientId !== this.#clientId
    ) {
      this.#mesh.broadcast('ordered', {
        __lobbyBroadcaster: 'handoff',
        broadcasterClientId: assigned.broadcasterClientId,
        epoch: assigned.epoch,
        ...(assigned.handoffLastSeq !== undefined
          ? { handoffLastSeq: assigned.handoffLastSeq }
          : {}),
      });
    }

    if (
      prevBroadcaster !== this.#broadcasterClientId ||
      prevEpoch !== this.#epoch
    ) {
      this.#lastBroadcasterChangeAtMs = this.#clock.performance.now();
      this.#broadcasterCandidateStreak = null;
    }
    if (!assigned.broadcasterClientId) {
      void this.#recoverBroadcasterConnection('broadcaster-changed');
      return;
    }
    if (this.#broadcasterAssignWaiter) {
      const resolveWaiter = this.#broadcasterAssignWaiter;
      this.#broadcasterAssignWaiter = null;
      resolveWaiter(assigned.broadcasterClientId);
      return;
    }
    if (this.#state && !this.#reconnecting) {
      this.#state.onBroadcasterChanged(this.#broadcasterClientId, {
        handoffLastSeq: assigned.handoffLastSeq,
      });
      this.#onDescriptionBroadcasterSync();
    }
    if (
      prevBroadcaster !== this.#broadcasterClientId ||
      prevEpoch !== this.#epoch
    ) {
      for (const listener of this.#broadcasterListeners) {
        listener(this.#broadcasterClientId, this.#epoch);
      }
    }
    if (
      !this.#reconnecting &&
      this.#connectionStatus !== 'connected' &&
      (this.isBroadcaster ||
        this.#mesh.isPeerReady(this.#broadcasterClientId))
    ) {
      this.#setConnectionStatus('connected', undefined, 0);
    }
    if (this.isBroadcaster) {
      this.#clearBroadcasterConnectWatchdog();
      this.#scheduleBackgroundHandoffIfHidden();
    } else {
      this.#clearBackgroundHandoffTimer();
      this.#startBroadcasterConnectWatchdog();
    }
  }
}

function normalizeScopeUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const stripped = parsed.pathname.replace(/\/index\.html?$/i, '/');
    const path =
      stripped === '/'
        ? ''
        : stripped.endsWith('/')
          ? stripped.slice(0, -1)
          : stripped;
    return `${parsed.origin}${path}`;
  } catch {
    return null;
  }
}

export class LobbyClient {
  #serverUrl: string;
  #baseUrl: string | null;
  #fetch: typeof fetch;
  #WebSocket: new (
    url: string,
    protocols?: string | string[]
  ) => WebSocketInterface;
  #RTCPeerConnection: RTCPeerConnectionConstructor;
  #rtcConfiguration?: RTCConfiguration;
  #turnServers?:
    | RTCIceServer[]
    | (() => RTCIceServer[] | Promise<RTCIceServer[]>);
  #turnScope?: Partial<TurnPolicy>;
  #autoTurnRefresh?: boolean;
  #clock: ClockAPI;
  #crypto: Crypto;
  #timeSync: ServerTimeSync;
  #snapshotIntervalMs: number;
  #snapshotEventThreshold: number;
  #autoSnapshotTimer: boolean;
  #statsReportIntervalMs: number;
  #autoStatsReporting: boolean;
  #broadcasterOnlyWs: boolean;
  #reconnectBaseDelayMs: number;
  #reconnectMaxDelayMs: number;
  #maxReconnectAttempts: number;
  #reconnectStepTimeoutMs: number;
  #maxUnpersistedEvents?: number;
  #maxFutureEventualOps?: number;
  #confirmationStallTimeoutMs?: number;
  #eventualAckCoalesceMs?: number;
  #broadcasterConnectWatchdogMs: number;
  #backgroundHandoffDelayMs: number;
  #isDocumentHidden?: () => boolean;
  #onVisibilityChange?: (callback: () => void) => () => void;
  #wsKeepaliveIntervalMs: number;
  #meshDisconnectedGraceMs?: number;
  #meshRelayUpgradeRetryDelaysMs?: readonly number[];
  #keepAwake: boolean;
  #wakeLock?: WakeLockLike;
  #peerPingIntervalMs: number;
  #maxPeerPingBytes: number;
  #mediaConnectTimeoutMs?: number;
  #mediaRetryBaseDelayMs?: number;
  #mediaMaxDirectRetries?: number;
  #autoBroadcasterElection: boolean;
  #broadcasterSwitchCooldownMs: number;
  #broadcasterSwitchConfirmations: number;
  #broadcasterMinRttImprovementRatio: number;
  #broadcasterMinRttImprovementMs: number;
  #logger: LoggerInterface;
  #partialMeshThreshold?: number;
  #partialMeshDegree?: number;
  #persistSession: boolean;
  #sessionStorage?: StorageLike;
  #keyStore?: KeyStoreLike;
  #keyAlgorithm: KeyAlgorithm | 'auto';
  #fallbackKeyStore: KeyStoreLike | null = null;
  #getUserMedia?: (constraints: {
    audio?: boolean | MediaTrackConstraints;
    video?: boolean | MediaTrackConstraints;
  }) => Promise<MediaStreamLike>;
  #getDisplayMedia?: (constraints: {
    audio?: boolean | MediaTrackConstraints;
    video?: boolean | MediaTrackConstraints;
  }) => Promise<MediaStreamLike>;
  #createAudioContext?: () => AudioContextLike;

  #session: AuthTokenResponse | null = null;
  #privateKey: CryptoKey | null = null;
  #activeRooms: Set<LobbyRoom> = new Set();

  constructor(config: LobbyClientConfig) {
    this.#serverUrl = config.serverUrl.replace(/\/$/, '');
    this.#baseUrl = config.baseUrl
      ? normalizeScopeUrl(config.baseUrl)
      : null;
    this.#fetch = config.fetch || globalThis.fetch.bind(globalThis);
    this.#WebSocket =
      config.WebSocket ||
      (globalThis.WebSocket as unknown as new (
        url: string,
        protocols?: string | string[]
      ) => WebSocketInterface);
    this.#RTCPeerConnection =
      config.RTCPeerConnection ||
      (globalThis.RTCPeerConnection as unknown as RTCPeerConnectionConstructor);
    if (config.rtcConfiguration || config.iceServers) {
      this.#rtcConfiguration = {
        ...config.rtcConfiguration,
        ...(config.iceServers ? { iceServers: config.iceServers } : {}),
      };
    }
    this.#turnServers = config.turnServers;
    this.#turnScope = config.turnScope;
    this.#autoTurnRefresh = config.autoTurnRefresh;
    this.#clock = config.clock || defaultClockAPI;
    this.#crypto = config.crypto || globalThis.crypto;
    this.#timeSync = new ServerTimeSync(this.#clock);
    this.#snapshotIntervalMs = config.snapshotIntervalMs ?? 30_000;
    this.#snapshotEventThreshold = config.snapshotEventThreshold ?? 25;
    this.#autoSnapshotTimer = config.autoSnapshotTimer ?? false;
    this.#statsReportIntervalMs = config.statsReportIntervalMs ?? 45_000;
    this.#autoStatsReporting =
      config.autoStatsReporting ?? typeof window !== 'undefined';
    this.#broadcasterOnlyWs = config.broadcasterOnlyWs ?? false;
    this.#reconnectBaseDelayMs = config.reconnectBaseDelayMs ?? 1_000;
    this.#reconnectMaxDelayMs = config.reconnectMaxDelayMs ?? 15_000;
    this.#maxReconnectAttempts = config.maxReconnectAttempts ?? 16;
    this.#reconnectStepTimeoutMs =
      config.reconnectStepTimeoutMs ??
      (typeof window !== 'undefined' ? 8_000 : 0);
    this.#maxUnpersistedEvents = config.maxUnpersistedEvents;
    this.#maxFutureEventualOps = config.maxFutureEventualOps;
    this.#confirmationStallTimeoutMs =
      config.confirmationStallTimeoutMs ??
      (typeof window !== 'undefined' || !config.clock ? 4_000 : 0);
    this.#eventualAckCoalesceMs =
      config.eventualAckCoalesceMs ??
      (typeof window !== 'undefined' || !config.clock ? 16 : 0);
    this.#broadcasterConnectWatchdogMs =
      config.broadcasterConnectWatchdogMs ??
      (typeof window !== 'undefined' ? 5_000 : 0);
    this.#backgroundHandoffDelayMs =
      config.backgroundHandoffDelayMs ??
      (typeof document !== 'undefined' || config.onVisibilityChange
        ? 2_000
        : 0);
    this.#isDocumentHidden = config.isDocumentHidden;
    this.#onVisibilityChange = config.onVisibilityChange;
    this.#wsKeepaliveIntervalMs =
      config.wsKeepaliveIntervalMs ??
      (typeof window !== 'undefined' ? 25_000 : 0);
    this.#meshDisconnectedGraceMs = config.meshDisconnectedGraceMs;
    this.#meshRelayUpgradeRetryDelaysMs = config.meshRelayUpgradeRetryDelaysMs;
    this.#keepAwake = config.keepAwake ?? true;
    this.#wakeLock = config.wakeLock;
    this.#peerPingIntervalMs =
      config.peerPingIntervalMs ??
      (typeof window !== 'undefined' ? 10_000 : 0);
    this.#maxPeerPingBytes =
      config.maxPeerPingBytes ?? DEFAULT_MAX_PEER_PING_BYTES;
    this.#mediaConnectTimeoutMs = config.mediaConnectTimeoutMs;
    this.#mediaRetryBaseDelayMs = config.mediaRetryBaseDelayMs;
    this.#mediaMaxDirectRetries = config.mediaMaxDirectRetries;
    this.#autoBroadcasterElection = config.autoBroadcasterElection ?? true;
    this.#broadcasterSwitchCooldownMs =
      config.broadcasterSwitchCooldownMs ?? 60_000;
    this.#broadcasterSwitchConfirmations =
      config.broadcasterSwitchConfirmations ?? 3;
    this.#broadcasterMinRttImprovementRatio =
      config.broadcasterMinRttImprovementRatio ??
      DEFAULT_BROADCASTER_MIN_RELATIVE_RTT_IMPROVEMENT;
    this.#broadcasterMinRttImprovementMs =
      config.broadcasterMinRttImprovementMs ??
      DEFAULT_BROADCASTER_MIN_ABSOLUTE_RTT_IMPROVEMENT_MS;
    const defaultLogLevel: LogLevel =
      typeof window !== 'undefined' ? 'warn' : 'silent';
    this.#logger =
      config.logger ??
      createLogger(normalizeLogLevel(config.logLevel, defaultLogLevel), 'Lobby');
    this.#partialMeshThreshold = config.partialMeshThreshold;
    this.#partialMeshDegree = config.partialMeshDegree;
    this.#persistSession = config.persistSession ?? false;
    this.#sessionStorage = config.sessionStorage;
    this.#keyStore = config.keyStore;
    this.#keyAlgorithm = config.keyAlgorithm ?? 'auto';
    this.#getUserMedia = config.getUserMedia;
    this.#getDisplayMedia = config.getDisplayMedia;
    this.#createAudioContext = config.createAudioContext;
  }

  get session(): AuthTokenResponse | null {
    return this.#session;
  }

  get timeSync(): ServerTimeSync {
    return this.#timeSync;
  }

  #defaultRedirectUri(): string {
    if (typeof window !== 'undefined' && window.location) {
      const url = new URL(window.location.href);
      url.searchParams.delete('code');
      url.searchParams.delete('state');
      url.searchParams.delete('error');
      return url.toString();
    }
    throw new Error('redirectUri is required outside of a browser environment');
  }

  #resolveScopeBaseUrl(): string | null {
    if (this.#baseUrl) {
      return this.#baseUrl;
    }
    if (typeof window !== 'undefined' && window.location?.href) {
      return normalizeScopeUrl(window.location.href);
    }
    return null;
  }

  #pkceStorageKey(): string {
    const scope = this.#resolveScopeBaseUrl();
    return scope
      ? `lobby:pkce:${this.#serverUrl}:${scope}`
      : `lobby:pkce:${this.#serverUrl}`;
  }

  #sessionStorageKey(): string {
    const scope = this.#resolveScopeBaseUrl();
    return scope
      ? `lobby:session:${this.#serverUrl}:${scope}`
      : `lobby:session:${this.#serverUrl}`;
  }

  #resolveStorage(storage?: StorageLike): StorageLike {
    if (storage) return storage;
    if (typeof sessionStorage !== 'undefined') {
      return sessionStorage;
    }
    throw new Error('storage is required outside of a browser environment');
  }

  #resolveSessionStorage(storage?: StorageLike): StorageLike | null {
    if (storage) return storage;
    if (this.#sessionStorage) return this.#sessionStorage;
    if (typeof localStorage !== 'undefined') {
      return localStorage;
    }
    return null;
  }

  async buildAuthorizeUrl(
    options: AuthorizeUrlOptions
  ): Promise<{
    url: string;
    redirectUri: string;
    codeVerifier: string;
    state: string;
  }> {
    const redirectUri = options.redirectUri || this.#defaultRedirectUri();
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
      redirect_uri: redirectUri,
      scope: options.scopes.join(' '),
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      mode: options.mode || 'redirect',
    });
    const effectiveBaseUrl = options.baseUrl ?? this.#baseUrl;
    if (effectiveBaseUrl) {
      params.set('base_url', effectiveBaseUrl);
    }

    return {
      url: `${this.#serverUrl}/authorize?${params.toString()}`,
      redirectUri,
      codeVerifier,
      state,
    };
  }

  /**
   * Starts a PKCE redirect authorization flow: persists PKCE state to sessionStorage
   * and navigates the browser to the Lobby consent screen.
   */
  async startRedirectAuth(options: RedirectAuthOptions): Promise<string> {
    const storage = this.#resolveStorage(options.storage);
    const { url, redirectUri, codeVerifier, state } =
      await this.buildAuthorizeUrl({ ...options, mode: 'redirect' });
    storage.setItem(
      this.#pkceStorageKey(),
      JSON.stringify({ codeVerifier, state, redirectUri })
    );
    if (options.navigate) {
      options.navigate(url);
    } else if (typeof window !== 'undefined' && window.location) {
      window.location.href = url;
    }
    return url;
  }

  /**
   * Checks the current URL (or provided URL) for a Lobby OAuth redirect callback.
   * Returns `null` if no callback params are present, or exchanges the code and
   * returns the authenticated `AuthTokenResponse`.
   */
  async handleRedirectCallback(
    options: RedirectCallbackOptions = {}
  ): Promise<AuthTokenResponse | null> {
    const rawUrl =
      options.url ??
      (typeof window !== 'undefined' && window.location
        ? window.location.href
        : '');
    if (!rawUrl) {
      return null;
    }
    const parsed = new URL(rawUrl);
    const error = parsed.searchParams.get('error');
    const code = parsed.searchParams.get('code');
    const returnedState = parsed.searchParams.get('state');
    if (!code && !error) {
      return null;
    }

    const storage = this.#resolveStorage(options.storage);
    const storedRaw = storage.getItem(this.#pkceStorageKey());
    storage.removeItem(this.#pkceStorageKey());

    if (error) {
      throw new Error(`Authorization denied: ${error}`);
    }
    if (!storedRaw) {
      throw new Error('Missing stored PKCE state for authorization callback');
    }
    const stored = JSON.parse(storedRaw) as {
      codeVerifier: string;
      state: string;
      redirectUri: string;
    };
    if (returnedState !== stored.state) {
      throw new Error('OAuth state mismatch');
    }

    const auth = await this.exchangeAuthCode({
      code: code!,
      redirectUri: stored.redirectUri,
      codeVerifier: stored.codeVerifier,
    });

    if (
      options.clearQueryParams !== false &&
      typeof window !== 'undefined' &&
      window.history?.replaceState
    ) {
      parsed.searchParams.delete('code');
      parsed.searchParams.delete('state');
      parsed.searchParams.delete('error');
      window.history.replaceState({}, '', parsed.toString());
    }

    return auth;
  }

  /**
   * Authenticates the player via a popup window + `postMessage` flow without
   * reloading the game page.
   */
  async authenticateWithPopup(
    options: PopupAuthOptions
  ): Promise<AuthTokenResponse> {
    const { url, redirectUri, codeVerifier, state } =
      await this.buildAuthorizeUrl({ ...options, mode: 'popup' });
    const expectedOrigin = new URL(this.#serverUrl).origin;
    const target =
      options.messageTarget ??
      (typeof window !== 'undefined' ? window : undefined);
    if (!target) {
      throw new Error('messageTarget is required outside of a browser environment');
    }

    const popup = options.openPopup
      ? options.openPopup(url)
      : typeof window !== 'undefined'
        ? window.open(url, 'lobby-auth', 'width=480,height=640')
        : null;
    if (!popup) {
      throw new Error('Failed to open authorization popup window');
    }

    const code = await new Promise<string>((resolve, reject) => {
      const onMessage = (event: MessageEvent) => {
        if (event.origin !== expectedOrigin) return;
        const data = event.data as {
          type?: string;
          code?: string;
          state?: string;
          error?: string;
        } | null;
        if (!data || data.type !== 'lobby:auth' || data.state !== state) {
          return;
        }
        target.removeEventListener('message', onMessage);
        if (data.error) {
          reject(new Error(`Authorization denied: ${data.error}`));
        } else if (data.code) {
          resolve(data.code);
        } else {
          reject(new Error('Authorization response missing code'));
        }
      };
      target.addEventListener('message', onMessage);
    });

    return this.exchangeAuthCode({ code, redirectUri, codeVerifier });
  }

  #resolveKeyStore(override?: KeyStoreLike): KeyStoreLike {
    if (override) {
      return override;
    }
    if (this.#keyStore) {
      return this.#keyStore;
    }
    if (!this.#fallbackKeyStore) {
      this.#fallbackKeyStore =
        typeof indexedDB !== 'undefined'
          ? new IndexedDBKeyStore()
          : new MemoryKeyStore();
    }
    return this.#fallbackKeyStore;
  }

  async setSession(
    auth: AuthTokenResponse,
    privateKey?: CryptoKey | null,
    keyStore?: KeyStoreLike
  ): Promise<void> {
    this.#session = auth;
    this.#timeSync.seed(auth.serverTime);
    const store = this.#resolveKeyStore(keyStore);
    if (privateKey !== undefined) {
      this.#privateKey = privateKey;
    } else if (auth.key?.kid) {
      this.#privateKey = await store.get(auth.key.kid).catch(() => null);
    } else {
      this.#privateKey = null;
    }
    if (this.#persistSession) {
      this.saveSession();
      if (auth.key?.kid && this.#privateKey) {
        await store.set(auth.key.kid, this.#privateKey).catch(() => {});
      }
    }
  }

  /**
   * Saves the active authenticated session metadata to storage (defaults to `localStorage`)
   * and persists the non-extractable signing key in `keyStore` (defaults to IndexedDB).
   */
  saveSession(storage?: StorageLike, keyStore?: KeyStoreLike): void {
    if (!this.#session) {
      return;
    }
    const target = this.#resolveSessionStorage(storage);
    if (target) {
      target.setItem(this.#sessionStorageKey(), JSON.stringify(this.#session));
    }
    if (this.#session.key?.kid && this.#privateKey) {
      const store = this.#resolveKeyStore(keyStore);
      void store.set(this.#session.key.kid, this.#privateKey).catch(() => {});
    }
  }

  /**
   * Removes any persisted session from storage without revoking on the server.
   */
  clearStoredSession(storage?: StorageLike, keyStore?: KeyStoreLike): void {
    const target = this.#resolveSessionStorage(storage);
    let storedKid: string | null = this.#session?.key?.kid ?? null;
    if (target) {
      if (!storedKid) {
        try {
          const raw = target.getItem(this.#sessionStorageKey());
          if (raw) {
            const parsed = JSON.parse(raw) as Partial<AuthTokenResponse>;
            storedKid = parsed?.key?.kid ?? null;
          }
        } catch {
          // ignore malformed stored session
        }
      }
      target.removeItem(this.#sessionStorageKey());
    }
    if (storedKid) {
      const store = this.#resolveKeyStore(keyStore);
      void store.delete(storedKid).catch(() => {});
    }
  }

  /**
   * Generates a fresh non-extractable signing keypair on the client and registers
   * its public key with Lobby for the active session.
   */
  async registerSigningKey(options?: {
    keyStore?: KeyStoreLike;
  }): Promise<UserKeyBundle> {
    if (!this.#session) {
      throw new Error('LobbyClient is not authenticated');
    }
    const previousKid = this.#session.key?.kid ?? null;
    const keyPair = await generateSigningKeyPair(this.#crypto.subtle, {
      algorithm: this.#keyAlgorithm,
    });
    const response = await this.#fetch(`${this.#serverUrl}/api/keys/register`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.#session.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        algorithm: keyPair.algorithm,
        public_key_jwk: keyPair.publicKeyJwk,
      }),
    });
    if (!response.ok) {
      const err = (await response.json().catch(() => ({}))) as {
        message?: string;
      };
      throw new Error(
        err.message || `Signing key registration failed (${response.status})`
      );
    }
    const body = (await response.json()) as { key: UserKeyBundle };
    const updatedSession: AuthTokenResponse = {
      ...this.#session,
      key: body.key,
    };
    const store = this.#resolveKeyStore(options?.keyStore);
    if (previousKid && previousKid !== body.key.kid) {
      await store.delete(previousKid).catch(() => {});
    }
    await store.set(body.key.kid, keyPair.privateKey).catch(() => {});
    await this.setSession(updatedSession, keyPair.privateKey, store);
    return body.key;
  }

  /**
   * Restores a previously saved session from storage (defaults to `localStorage`)
   * and its non-extractable signing key from `keyStore` (defaults to IndexedDB).
   * Unless `verify: false` is passed, validates the token against the Lobby server,
   * automatically clears stale/revoked sessions, and registers a fresh local signing
   * key if the stored key is missing (e.g. after upgrading from a legacy session or
   * clearing IndexedDB).
   */
  async restoreSession(
    options: RestoreSessionOptions = {}
  ): Promise<AuthTokenResponse | null> {
    const target = this.#resolveSessionStorage(options.storage);
    if (!target) {
      return null;
    }
    const raw = target.getItem(this.#sessionStorageKey());
    if (!raw) {
      return null;
    }

    let saved: AuthTokenResponse;
    try {
      saved = JSON.parse(raw) as AuthTokenResponse;
    } catch {
      target.removeItem(this.#sessionStorageKey());
      return null;
    }
    if (!saved || typeof saved.token !== 'string' || !saved.user) {
      target.removeItem(this.#sessionStorageKey());
      return null;
    }
    // Strip any legacy privateKeyJwk field from pre-migration localStorage entries.
    let hadLegacyPrivateKey = false;
    if (
      saved.key &&
      typeof saved.key === 'object' &&
      'privateKeyJwk' in saved.key
    ) {
      hadLegacyPrivateKey = true;
      const { kid, algorithm, publicKeyJwk, baseUrl } = saved.key;
      saved = {
        ...saved,
        key: { kid, algorithm, publicKeyJwk, ...(baseUrl !== undefined ? { baseUrl } : {}) },
      };
    }

    const expectedScope = this.#resolveScopeBaseUrl();
    if (
      expectedScope &&
      saved.baseUrl &&
      normalizeScopeUrl(saved.baseUrl) !== expectedScope
    ) {
      target.removeItem(this.#sessionStorageKey());
      return null;
    }

    if (options.verify !== false) {
      const scopes = Array.isArray(saved.scopes) ? saved.scopes : [];
      const checkEndpoint = scopes.includes('profile')
        ? '/api/userinfo'
        : '/api/rooms';
      const resp = await this.#fetch(`${this.#serverUrl}${checkEndpoint}`, {
        headers: { Authorization: `Bearer ${saved.token}` },
      });
      if (resp.status === 401 || resp.status === 403) {
        this.clearStoredSession(options.storage, options.keyStore);
        return null;
      }
      if (resp.ok && checkEndpoint === '/api/userinfo') {
        const userInfo = (await resp.json().catch(() => null)) as {
          id?: number;
          username?: string;
          alias?: string;
          preferred_color?: string | null;
          avatar?: AvatarConfig | null;
          user?: {
            id?: number;
            username?: string;
            alias?: string;
            preferred_color?: string | null;
            avatar?: AvatarConfig | null;
          };
        } | null;
        const infoUser = userInfo?.user ?? userInfo;
        if (infoUser && typeof infoUser.id === 'number') {
          saved = {
            ...saved,
            user: {
              id: infoUser.id,
              username: infoUser.username ?? saved.user.username,
              alias: infoUser.alias ?? saved.user.alias,
              preferred_color:
                infoUser.preferred_color !== undefined
                  ? (infoUser.preferred_color ?? null)
                  : (saved.user.preferred_color ?? null),
              avatar:
                infoUser.avatar !== undefined
                  ? (infoUser.avatar ?? null)
                  : (saved.user.avatar ?? null),
            },
          };
        }
      }
    }

    const store = this.#resolveKeyStore(options.keyStore);
    const localPrivateKey = saved.key?.kid
      ? await store.get(saved.key.kid).catch(() => null)
      : null;

    if (!localPrivateKey) {
      if (options.verify === false) {
        await this.setSession(saved, null, store);
        return saved;
      }
      // Seamlessly upgrade legacy sessions or recover after IndexedDB eviction by
      // registering a fresh client-generated non-extractable key on the valid session.
      await this.setSession(saved, null, store);
      try {
        await this.registerSigningKey({ keyStore: store });
      } catch {
        this.#session = null;
        this.#privateKey = null;
        this.clearStoredSession(options.storage, options.keyStore);
        return null;
      }
      if (this.#persistSession || hadLegacyPrivateKey) {
        this.saveSession(options.storage, store);
      }
      return this.#session;
    }

    await this.setSession(saved, localPrivateKey, store);
    if (hadLegacyPrivateKey) {
      this.saveSession(options.storage, store);
    }
    return saved;
  }

  /**
   * Refreshes the signed-in user's profile (`alias`, `preferred_color`, `avatar`)
   * from `/api/userinfo`, updates the cached session, and notifies peers in any
   * currently joined rooms over P2P data channels when appearance changed.
   */
  async refreshProfile(
    options: {
      storage?: StorageLike;
      keyStore?: KeyStoreLike;
      /** Set `false` to skip broadcasting to active rooms over P2P (default `true`). */
      broadcast?: boolean;
    } = {}
  ): Promise<AuthTokenResponse['user'] | null> {
    const current = this.#session;
    if (!current) return null;
    const resp = await this.#fetch(`${this.#serverUrl}/api/userinfo`, {
      headers: { Authorization: `Bearer ${current.token}` },
    });
    if (!resp.ok) {
      return null;
    }
    const userInfo = (await resp.json().catch(() => null)) as {
      id?: number;
      username?: string;
      alias?: string;
      preferred_color?: string | null;
      avatar?: AvatarConfig | null;
      user?: {
        id?: number;
        username?: string;
        alias?: string;
        preferred_color?: string | null;
        avatar?: AvatarConfig | null;
      };
    } | null;
    const infoUser = userInfo?.user ?? userInfo;
    if (!infoUser || typeof infoUser.id !== 'number') {
      return null;
    }
    const nextUser: AuthTokenResponse['user'] = {
      id: infoUser.id,
      username: infoUser.username ?? current.user.username,
      alias: infoUser.alias ?? current.user.alias,
      preferred_color:
        infoUser.preferred_color !== undefined
          ? (infoUser.preferred_color ?? null)
          : (current.user.preferred_color ?? null),
      avatar:
        infoUser.avatar !== undefined
          ? (infoUser.avatar ?? null)
          : (current.user.avatar ?? null),
    };
    const appearanceChanged =
      (current.user.preferred_color ?? null) !==
        (nextUser.preferred_color ?? null) ||
      JSON.stringify(current.user.avatar ?? null) !==
        JSON.stringify(nextUser.avatar ?? null);
    this.#session = { ...current, user: nextUser };
    if (this.#persistSession) {
      this.saveSession(options.storage, options.keyStore);
    }
    if (options.broadcast !== false && appearanceChanged) {
      for (const room of this.#activeRooms) {
        room.notifyProfileUpdated({
          preferredColor: nextUser.preferred_color ?? null,
          avatar: nextUser.avatar ?? null,
        });
      }
    }
    return nextUser;
  }

  /**
   * Logs out the current session: clears local credentials, deletes the stored
   * non-extractable key, and revokes the delegated bearer token on the Lobby
   * server (unless `revokeRemote: false`).
   */
  async logout(options: LogoutOptions = {}): Promise<void> {
    const token = this.#session?.token;
    const kid = this.#session?.key?.kid;
    this.#session = null;
    this.#privateKey = null;
    this.clearStoredSession(options.storage, options.keyStore);
    if (kid) {
      const store = this.#resolveKeyStore(options.keyStore);
      await store.delete(kid).catch(() => {});
    }

    if (token && options.revokeRemote !== false) {
      try {
        await this.#fetch(`${this.#serverUrl}/api/logout`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: '{}',
        });
      } catch {
        // Local session is already cleared; ignore network errors during remote revoke.
      }
    }
  }

  async exchangeAuthCode(params: {
    code: string;
    redirectUri: string;
    codeVerifier?: string;
    keyStore?: KeyStoreLike;
  }): Promise<AuthTokenResponse> {
    const keyPair = await generateSigningKeyPair(this.#crypto.subtle, {
      algorithm: this.#keyAlgorithm,
    });
    const response = await this.#fetch(`${this.#serverUrl}/api/auth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: params.code,
        redirect_uri: params.redirectUri,
        ...(params.codeVerifier ? { code_verifier: params.codeVerifier } : {}),
        algorithm: keyPair.algorithm,
        public_key_jwk: keyPair.publicKeyJwk,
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
    const store = this.#resolveKeyStore(params.keyStore);
    if (auth.key?.kid) {
      await store.set(auth.key.kid, keyPair.privateKey).catch(() => {});
    }
    await this.setSession(auth, keyPair.privateKey, store);
    return auth;
  }

  #requireAuth(): { session: AuthTokenResponse; privateKey: CryptoKey } {
    if (!this.#session || !this.#session.key || !this.#privateKey) {
      throw new Error('LobbyClient is not authenticated with a signing key');
    }
    return { session: this.#session, privateKey: this.#privateKey };
  }

  async listFriends(): Promise<FriendEntry[]> {
    const { session } = this.#requireAuth();
    const response = await this.#fetch(`${this.#serverUrl}/api/friends`, {
      headers: { Authorization: `Bearer ${session.token}` },
    });
    if (!response.ok) {
      const err = (await response.json().catch(() => ({}))) as {
        message?: string;
      };
      throw new Error(
        err.message || `Failed to list friends (${response.status})`
      );
    }
    const body = (await response.json()) as { friends: FriendEntry[] };
    return body.friends;
  }

  async addFriend(input: {
    username?: string;
    userId?: number;
  }): Promise<FriendEntry> {
    const { session } = this.#requireAuth();
    const response = await this.#fetch(`${this.#serverUrl}/api/friends`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      const err = (await response.json().catch(() => ({}))) as {
        message?: string;
      };
      throw new Error(
        err.message || `Failed to add friend (${response.status})`
      );
    }
    const body = (await response.json()) as { friend: FriendEntry };
    return body.friend;
  }

  async removeFriend(userId: number): Promise<boolean> {
    const { session } = this.#requireAuth();
    const response = await this.#fetch(
      `${this.#serverUrl}/api/friends/${encodeURIComponent(String(userId))}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${session.token}` },
      }
    );
    if (response.status === 404) {
      return false;
    }
    if (!response.ok) {
      const err = (await response.json().catch(() => ({}))) as {
        message?: string;
      };
      throw new Error(
        err.message || `Failed to remove friend (${response.status})`
      );
    }
    return true;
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
        ...(options.signingMode ? { signing_mode: options.signingMode } : {}),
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

  async leaveRoom(roomId: number): Promise<void> {
    const { session } = this.#requireAuth();
    const response = await this.#fetch(
      `${this.#serverUrl}/api/rooms/${encodeURIComponent(String(roomId))}/leave`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.token}` },
      }
    );
    if (!response.ok) {
      const err = (await response.json().catch(() => ({}))) as {
        message?: string;
      };
      throw new Error(
        err.message || `Failed to leave room (${response.status})`
      );
    }
  }

  async closeRoom(roomId: number): Promise<RoomSummary> {
    const { session } = this.#requireAuth();
    const response = await this.#fetch(
      `${this.#serverUrl}/api/rooms/${encodeURIComponent(String(roomId))}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${session.token}` },
      }
    );
    if (!response.ok) {
      const err = (await response.json().catch(() => ({}))) as {
        message?: string;
      };
      throw new Error(
        err.message || `Failed to close room (${response.status})`
      );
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

    // Join the room over signaling WebSocket first so the room's active play-time
    // clock is running before we perform the RTT-compensated room time sync.
    // Buffer any room/signaling messages arriving before LobbyRoom attaches its listener.
    const earlyMessages: string[] = [];
    const bufferEarlyMessage = (event: MessageEvent) => {
      earlyMessages.push(event.data as string);
    };
    const joined = await new Promise<RoomJoinedPayload>((resolve, reject) => {
      const onMessage = (event: MessageEvent) => {
        const raw = event.data as string;
        const msg = JSON.parse(raw) as WireMessage;
        if (msg.id !== 'init-join') {
          earlyMessages.push(raw);
          return;
        }
        ws.removeEventListener('message', onMessage);
        ws.removeEventListener('close', onClose);
        if (msg.type === 'error') {
          const err = msg.payload as ErrorPayload;
          reject(new Error(`Failed to join room (${err.code}): ${err.message}`));
          return;
        }
        ws.addEventListener('message', bufferEarlyMessage);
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

    // Each room runs on its own monotonic active play-time clock (starts at 0,
    // advances only while clients are connected). Calibrate via RTT ping/pong.
    const roomTimeSync = new ServerTimeSync(this.#clock);
    if (typeof joined.roomTime === 'number') {
      roomTimeSync.seed(joined.roomTime);
    }
    const pingSendTime = Math.round(this.#clock.performance.now());
    const pong = await new Promise<PongPayload>((resolve, reject) => {
      const onMessage = (event: MessageEvent) => {
        const raw = event.data as string;
        const msg = JSON.parse(raw) as WireMessage;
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
          roomId: joined.room.id,
          payload: { clientSendTime: pingSendTime },
        })
      );
    });
    // Strip the init-ping pong if bufferEarlyMessage also captured it.
    for (let i = earlyMessages.length - 1; i >= 0; i--) {
      try {
        const parsed = JSON.parse(earlyMessages[i]) as WireMessage;
        if (parsed.type === 'pong' && parsed.id === 'init-ping') {
          earlyMessages.splice(i, 1);
        }
      } catch {
        // Ignore non-JSON.
      }
    }
    roomTimeSync.applySample(
      pong.clientSendTime,
      pong.roomTime ?? pong.serverTime,
      Math.round(this.#clock.performance.now())
    );

    const turnSource = options.turnServers ?? this.#turnServers;
    let clientTurnServers: RTCIceServer[] | undefined;
    let clientTurnProvider:
      | (() => RTCIceServer[] | Promise<RTCIceServer[]>)
      | undefined;
    if (typeof turnSource === 'function') {
      clientTurnProvider = turnSource;
      clientTurnServers = await turnSource();
    } else if (Array.isArray(turnSource)) {
      clientTurnServers = turnSource;
    }
    const clientTurnScope = options.turnScope ?? this.#turnScope;

    const room = new LobbyRoom({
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
      timeSync: roomTimeSync,
      RTCPeerConnection: this.#RTCPeerConnection,
      rtcConfiguration: this.#rtcConfiguration,
      clientTurnServers,
      clientTurnProvider,
      clientTurnScope,
      autoTurnRefresh: this.#autoTurnRefresh,
      snapshotIntervalMs: this.#snapshotIntervalMs,
      snapshotEventThreshold: this.#snapshotEventThreshold,
      autoSnapshotTimer: this.#autoSnapshotTimer,
      statsReportIntervalMs: this.#statsReportIntervalMs,
      autoStatsReporting: this.#autoStatsReporting,
      broadcasterOnlyWs: this.#broadcasterOnlyWs,
      reconnectBaseDelayMs: this.#reconnectBaseDelayMs,
      reconnectMaxDelayMs: this.#reconnectMaxDelayMs,
      maxReconnectAttempts: this.#maxReconnectAttempts,
      reconnectStepTimeoutMs: this.#reconnectStepTimeoutMs,
      maxUnpersistedEvents: this.#maxUnpersistedEvents,
      maxFutureEventualOps: this.#maxFutureEventualOps,
      confirmationStallTimeoutMs: this.#confirmationStallTimeoutMs,
      eventualAckCoalesceMs: this.#eventualAckCoalesceMs,
      broadcasterConnectWatchdogMs: this.#broadcasterConnectWatchdogMs,
      backgroundHandoffDelayMs: this.#backgroundHandoffDelayMs,
      isDocumentHidden: this.#isDocumentHidden,
      onVisibilityChange: this.#onVisibilityChange,
      wsKeepaliveIntervalMs: this.#wsKeepaliveIntervalMs,
      meshDisconnectedGraceMs: this.#meshDisconnectedGraceMs,
      meshRelayUpgradeRetryDelaysMs: this.#meshRelayUpgradeRetryDelaysMs,
      keepAwake: options.keepAwake ?? this.#keepAwake,
      wakeLock: this.#wakeLock,
      peerPingIntervalMs: this.#peerPingIntervalMs,
      maxPeerPingBytes: this.#maxPeerPingBytes,
      mediaConnectTimeoutMs: this.#mediaConnectTimeoutMs,
      mediaRetryBaseDelayMs: this.#mediaRetryBaseDelayMs,
      mediaMaxDirectRetries: this.#mediaMaxDirectRetries,
      autoBroadcasterElection: this.#autoBroadcasterElection,
      broadcasterSwitchCooldownMs: this.#broadcasterSwitchCooldownMs,
      broadcasterSwitchConfirmations: this.#broadcasterSwitchConfirmations,
      broadcasterMinRttImprovementRatio:
        this.#broadcasterMinRttImprovementRatio,
      broadcasterMinRttImprovementMs: this.#broadcasterMinRttImprovementMs,
      logger: this.#logger.child ? this.#logger.child('room') : this.#logger,
      partialMeshThreshold: this.#partialMeshThreshold,
      partialMeshDegree: this.#partialMeshDegree,
      getUserMedia: this.#getUserMedia,
      getDisplayMedia: this.#getDisplayMedia,
      createAudioContext: this.#createAudioContext,
      leaveRoomHttp: () => this.leaveRoom(joined.room.id),
      onLeave: () => {
        this.#activeRooms.delete(room);
      },
      earlyMessages,
      detachEarlyBuffer: () => {
        ws.removeEventListener('message', bufferEarlyMessage);
      },
    });
    this.#activeRooms.add(room);
    return room;
  }
}
