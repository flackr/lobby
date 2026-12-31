import {
  bytesToBase64Url,
  importPublicKey,
  signEnvelope,
  verifyEnvelope,
} from '../common/crypto.ts';
import {
  defaultClockAPI,
  type ClockAPI,
  type RTCDataChannelInterface,
  type RTCPeerConnectionConstructor,
  type RTCPeerConnectionInterface,
} from '../common/interfaces.ts';
import { NOOP_LOGGER, type LoggerInterface } from '../common/logger.ts';
import type { PeerDirectoryEntry } from '../common/protocol.ts';
import type { SignedEnvelope } from '../common/types.ts';
import {
  isReportAnyTurnRelayed,
  isReportServerTurnRelayed,
} from './rtc_stats.ts';

export type MeshChannelName = 'ordered' | 'eventual' | 'transient';

const MESH_CHANNELS: readonly {
  name: MeshChannelName;
  init: RTCDataChannelInit;
}[] = [
  { name: 'ordered', init: { ordered: true } },
  { name: 'eventual', init: { ordered: true } },
  { name: 'transient', init: { ordered: false, maxRetransmits: 0 } },
];

const MAX_SEEN_FORWARD_IDS = 2000;

export interface PeerMeshConfig {
  roomId: number;
  localClientId: string;
  localUserId: number;
  localKid: string;
  localPrivateKey: CryptoKey;
  RTCPeerConnection: RTCPeerConnectionConstructor;
  rtcConfiguration?: RTCConfiguration;
  /** Server-issued TURN URLs active for this mesh (used to classify TURN relay stats). */
  serverTurnUrls?: string[];
  crypto: Crypto;
  sendSignal: (
    type: 'signal.offer' | 'signal.answer' | 'signal.ice',
    targetClientId: string,
    data: RTCSessionDescriptionInit | RTCIceCandidateInit
  ) => boolean | void;
  sendRelay?: (
    targetClientId: string,
    channel: MeshChannelName,
    data: unknown
  ) => void;
  canRelay?: () => boolean;
  /** When true (and relay is available), start relaying over WS immediately while negotiating WebRTC P2P in the background. */
  eagerRelay?: boolean;
  /** Clock used for transient ICE `'disconnected'` grace timers (defaults to `defaultClockAPI`). */
  clock?: ClockAPI;
  /**
   * Grace window (ms) to wait for a transiently `'disconnected'` WebRTC peer
   * connection to self-heal back to `'connected'` before tearing it down
   * (default 5000; 0 tears down immediately).
   */
  disconnectedGraceMs?: number;
  /**
   * Backed-off delays (ms) for retrying direct WebRTC upgrades while a peer is
   * running on server WS relay (default `[5000, 15000, 30000, 60000, 120000]`).
   */
  relayUpgradeRetryDelaysMs?: readonly number[];
  logger?: LoggerInterface;
  partialMeshThreshold?: number;
  partialMeshDegree?: number;
}

interface AuthHelloMessage {
  __meshAuth: 'hello';
  clientId: string;
  userId: number;
  nonce: string;
}

interface AuthProofPayload {
  purpose: 'mesh-auth';
  roomId: number;
  fromClientId: string;
  toClientId: string;
  remoteNonce: string;
}

interface AuthProofMessage {
  __meshAuth: 'proof';
  envelope: SignedEnvelope<AuthProofPayload>;
}

interface ForwardEnvelope {
  __meshForward: true;
  msgId: string;
  originClientId: string;
  targetClientId?: string;
  ttl: number;
  data: unknown;
}

interface MeshSignalEnvelope {
  __meshSignal: 'signal.offer' | 'signal.answer' | 'signal.ice';
  data: RTCSessionDescriptionInit | RTCIceCandidateInit;
}

function isMeshSignalEnvelope(data: unknown): data is MeshSignalEnvelope {
  if (!data || typeof data !== 'object' || !('__meshSignal' in data)) {
    return false;
  }
  const type = (data as MeshSignalEnvelope).__meshSignal;
  return (
    type === 'signal.offer' ||
    type === 'signal.answer' ||
    type === 'signal.ice'
  );
}

interface PeerConnectionRecord {
  entry: PeerDirectoryEntry;
  pc: RTCPeerConnectionInterface;
  channels: Partial<Record<MeshChannelName, RTCDataChannelInterface>>;
  pendingIceCandidates: RTCIceCandidateInit[];
  localNonce: string;
  helloSent: boolean;
  verified: boolean;
  viaRelay: boolean;
  usedTurn: boolean;
  usedServerTurn: boolean;
  ready: boolean;
  everReady: boolean;
  everDirectReady: boolean;
  offerPending: boolean;
  remoteSignaled: boolean;
  closed: boolean;
  disconnectGraceTimerId: number | null;
  relayUpgradeTimerId: number | null;
  relayUpgradeAttempts: number;
  outboundQueue: { channel: MeshChannelName; data: unknown }[];
  inboundBuffer: { channel: MeshChannelName; data: unknown }[];
}

export type MeshMessageListener = (
  fromClientId: string,
  channel: MeshChannelName,
  data: unknown
) => void;

export type MeshPeerListener = (entry: PeerDirectoryEntry) => void;
export type MeshPeerLeftListener = (clientId: string) => void;

/**
 * Computes a deterministic, symmetric, k-connected neighbor set for `localClientId`
 * among all sorted room peer IDs (ring + opposite/step chords).
 */
export function computePartialMeshNeighbors(
  allClientIds: string[],
  localClientId: string,
  targetDegree: number
): Set<string> {
  const sorted = Array.from(new Set(allClientIds)).sort();
  const n = sorted.length;
  const idx = sorted.indexOf(localClientId);
  const neighbors = new Set<string>();
  if (idx === -1 || n <= 1) {
    return neighbors;
  }

  const maxNeighbors = Math.min(Math.max(1, targetDegree), n - 1);
  if (maxNeighbors >= n - 1) {
    for (const id of sorted) {
      if (id !== localClientId) neighbors.add(id);
    }
    return neighbors;
  }

  const addSymmetricOffset = (offset: number) => {
    const plus = sorted[(idx + offset) % n];
    const minus = sorted[(idx - offset + n) % n];
    if (plus !== localClientId) neighbors.add(plus);
    if (minus !== localClientId) neighbors.add(minus);
  };

  // Ring edges (offset 1) guarantee 2-connectivity.
  addSymmetricOffset(1);

  // Add symmetric opposite chord when targetDegree >= 3 for low diameter.
  if (maxNeighbors >= 3 && n >= 4) {
    addSymmetricOffset(Math.floor(n / 2));
  }

  // Fill remaining symmetric chords until degree >= maxNeighbors.
  for (let d = 2; d < Math.floor(n / 2) && neighbors.size < maxNeighbors; d++) {
    addSymmetricOffset(d);
  }

  return neighbors;
}

function isStatsTelemetryData(data: unknown): boolean {
  if (!data || typeof data !== 'object') {
    return false;
  }
  if ('__lobbyStats' in data) {
    return true;
  }
  if (
    '__meshForward' in data &&
    (data as ForwardEnvelope).__meshForward === true &&
    (data as ForwardEnvelope).data &&
    typeof (data as ForwardEnvelope).data === 'object' &&
    '__lobbyStats' in ((data as ForwardEnvelope).data as Record<string, unknown>)
  ) {
    return true;
  }
  return false;
}

const DEFAULT_RELAY_UPGRADE_RETRY_DELAYS_MS: readonly number[] = [
  5_000, 15_000, 30_000, 60_000, 120_000,
];

export class PeerMesh {
  #config: PeerMeshConfig;
  #clock: ClockAPI;
  #disconnectedGraceMs: number;
  #relayUpgradeRetryDelaysMs: number[];
  #logger: LoggerInterface;
  #directory: Map<string, PeerDirectoryEntry> = new Map();
  #peers: Map<string, PeerConnectionRecord> = new Map();
  #leftPeers: Set<string> = new Set();
  #pendingOffers: Map<string, RTCSessionDescriptionInit> = new Map();
  #pendingEarlyIce: Map<string, RTCIceCandidateInit[]> = new Map();
  #savedOutboundQueues: Map<
    string,
    { channel: MeshChannelName; data: unknown }[]
  > = new Map();
  #messageListeners: Set<MeshMessageListener> = new Set();
  #peerReadyListeners: Set<MeshPeerListener> = new Set();
  #peerUpgradedListeners: Set<MeshPeerListener> = new Set();
  #peerTransportChangeListeners: Set<MeshPeerListener> = new Set();
  #peerLeftListeners: Set<MeshPeerLeftListener> = new Set();
  #peerDisconnectedListeners: Set<MeshPeerLeftListener> = new Set();
  #authFailedListeners: Set<(clientId: string) => void> = new Set();
  #closeListeners: Set<() => void> = new Set();
  #seenForwardIds: Set<string> = new Set();
  #forwardCounter: number = 0;
  #p2pSentMessages: number = 0;
  #p2pSentBytes: number = 0;
  #turnRelaySentMessages: number = 0;
  #turnRelaySentBytes: number = 0;
  #serverTurnUrls: string[] = [];
  #eagerRelay: boolean = false;
  #encoder: TextEncoder = new TextEncoder();
  #closed: boolean = false;

  constructor(config: PeerMeshConfig) {
    this.#config = config;
    this.#clock = config.clock ?? defaultClockAPI;
    this.#disconnectedGraceMs = config.disconnectedGraceMs ?? 5_000;
    this.#relayUpgradeRetryDelaysMs = config.relayUpgradeRetryDelaysMs
      ? config.relayUpgradeRetryDelaysMs.filter(
          (d) => typeof d === 'number' && Number.isFinite(d) && d > 0
        )
      : typeof window !== 'undefined'
        ? [...DEFAULT_RELAY_UPGRADE_RETRY_DELAYS_MS]
        : [];
    this.#logger = config.logger ?? NOOP_LOGGER;
    this.#eagerRelay = Boolean(config.eagerRelay);
    this.#serverTurnUrls = config.serverTurnUrls
      ? [...config.serverTurnUrls]
      : [];
  }

  #clearDisconnectGraceTimer(record: PeerConnectionRecord): void {
    if (record.disconnectGraceTimerId !== null) {
      this.#clock.clearTimeout(record.disconnectGraceTimerId);
      record.disconnectGraceTimerId = null;
    }
  }

  #clearRelayUpgradeTimer(record: PeerConnectionRecord): void {
    if (record.relayUpgradeTimerId !== null) {
      this.#clock.clearTimeout(record.relayUpgradeTimerId);
      record.relayUpgradeTimerId = null;
    }
  }

  #emitPeerTransportChange(entry: PeerDirectoryEntry): void {
    for (const listener of this.#peerTransportChangeListeners) {
      listener(entry);
    }
  }

  #scheduleRelayUpgradeRetry(record: PeerConnectionRecord): void {
    if (
      this.#closed ||
      record.closed ||
      !record.viaRelay ||
      record.relayUpgradeTimerId !== null ||
      this.#config.localClientId >= record.entry.clientId
    ) {
      return;
    }
    if (record.relayUpgradeAttempts >= this.#relayUpgradeRetryDelaysMs.length) {
      this.#logger.debug(
        'relay upgrade retry budget exhausted; staying on WS relay',
        {
          peerId: record.entry.clientId,
          attempts: record.relayUpgradeAttempts,
        }
      );
      return;
    }
    const delayMs = this.#relayUpgradeRetryDelaysMs[record.relayUpgradeAttempts];
    this.#logger.debug('scheduling direct WebRTC upgrade retry from WS relay', {
      peerId: record.entry.clientId,
      attempt: record.relayUpgradeAttempts + 1,
      delayMs,
    });
    record.relayUpgradeTimerId = this.#clock.setTimeout(() => {
      record.relayUpgradeTimerId = null;
      if (
        this.#closed ||
        record.closed ||
        !record.viaRelay ||
        !this.#directory.has(record.entry.clientId)
      ) {
        return;
      }
      record.relayUpgradeAttempts += 1;
      this.#logger.info('retrying direct WebRTC upgrade from WS relay', {
        peerId: record.entry.clientId,
        attempt: record.relayUpgradeAttempts,
      });
      this.#replacePeerConnectionForUpgrade(record);
      void this.#initiateOffer(record);
    }, delayMs);
  }

  /**
   * Resets relay-upgrade backoff and immediately attempts a direct WebRTC
   * upgrade for any peers currently running on WS relay (useful after the
   * browser comes back online or returns from background).
   */
  retryRelayedUpgrades(): number {
    if (this.#closed) return 0;
    let initiated = 0;
    for (const [clientId, record] of this.#peers) {
      if (
        record.closed ||
        !record.viaRelay ||
        !record.ready ||
        !this.#directory.has(clientId)
      ) {
        continue;
      }
      record.relayUpgradeAttempts = 0;
      if (
        this.#config.localClientId < clientId &&
        !record.offerPending
      ) {
        this.#clearRelayUpgradeTimer(record);
        this.#logger.info(
          'initiating direct WebRTC upgrade retry for WS-relayed peer',
          { peerId: clientId }
        );
        this.#replacePeerConnectionForUpgrade(record);
        void this.#initiateOffer(record);
        initiated += 1;
      }
    }
    return initiated;
  }

  /**
   * Returns `true` when at least one other peer has an active direct
   * DataChannel that can forward WebRTC signaling envelopes to `targetClientId`
   * if the Lobby server WebSocket is unavailable or detached.
   */
  canForwardSignalTo(targetClientId: string): boolean {
    if (this.#closed || !this.#directory.has(targetClientId)) {
      return false;
    }
    for (const [peerId, rec] of this.#peers) {
      if (
        peerId !== targetClientId &&
        !rec.closed &&
        rec.ready &&
        !rec.viaRelay
      ) {
        return true;
      }
    }
    return false;
  }

  #sendSignal(
    type: 'signal.offer' | 'signal.answer' | 'signal.ice',
    targetClientId: string,
    data: RTCSessionDescriptionInit | RTCIceCandidateInit
  ): void {
    const sentViaServer = this.#config.sendSignal(type, targetClientId, data);
    if (sentViaServer === false) {
      this.#forwardSignalViaPeers(type, targetClientId, data);
    }
  }

  #forwardSignalViaPeers(
    type: 'signal.offer' | 'signal.answer' | 'signal.ice',
    targetClientId: string,
    data: RTCSessionDescriptionInit | RTCIceCandidateInit
  ): boolean {
    if (this.#closed || !this.#directory.has(targetClientId)) {
      return false;
    }
    const signalPayload: MeshSignalEnvelope = {
      __meshSignal: type,
      data,
    };
    const envelope = this.#nextForwardEnvelope(signalPayload, targetClientId);
    let sentCount = 0;
    for (const [peerId, rec] of this.#peers) {
      if (
        peerId === targetClientId ||
        rec.closed ||
        !rec.ready ||
        rec.viaRelay
      ) {
        continue;
      }
      this.#sendDirect(rec, 'ordered', envelope);
      sentCount += 1;
    }
    if (sentCount > 0) {
      this.#logger.debug('forwarded mesh signal via peer DataChannels', {
        type,
        targetClientId,
        relayPeers: sentCount,
      });
    }
    return sentCount > 0;
  }

  setEagerRelay(enabled: boolean): void {
    this.#eagerRelay = Boolean(enabled);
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

  onMessage(listener: MeshMessageListener): () => void {
    this.#messageListeners.add(listener);
    return () => this.#messageListeners.delete(listener);
  }

  onPeerReady(listener: MeshPeerListener): () => void {
    this.#peerReadyListeners.add(listener);
    return () => this.#peerReadyListeners.delete(listener);
  }

  onPeerUpgraded(listener: MeshPeerListener): () => void {
    this.#peerUpgradedListeners.add(listener);
    return () => this.#peerUpgradedListeners.delete(listener);
  }

  onPeerTransportChange(listener: MeshPeerListener): () => void {
    this.#peerTransportChangeListeners.add(listener);
    return () => this.#peerTransportChangeListeners.delete(listener);
  }

  onPeerLeft(listener: MeshPeerLeftListener): () => void {
    this.#peerLeftListeners.add(listener);
    return () => this.#peerLeftListeners.delete(listener);
  }

  onPeerDisconnected(listener: MeshPeerLeftListener): () => void {
    this.#peerDisconnectedListeners.add(listener);
    return () => this.#peerDisconnectedListeners.delete(listener);
  }

  onAuthFailed(listener: (clientId: string) => void): () => void {
    this.#authFailedListeners.add(listener);
    return () => this.#authFailedListeners.delete(listener);
  }

  getPeerEntry(clientId: string): PeerDirectoryEntry | undefined {
    return this.#directory.get(clientId);
  }

  getAllPeerEntries(): PeerDirectoryEntry[] {
    return Array.from(this.#directory.values());
  }

  updatePeerProfile(
    userId: number,
    profile: {
      alias?: string;
      preferredColor?: string | null;
      avatar?: PeerDirectoryEntry['avatar'];
    }
  ): boolean {
    let updated = false;
    for (const entry of this.#directory.values()) {
      if (entry.userId !== userId) continue;
      if (profile.alias !== undefined) {
        entry.alias = profile.alias;
      }
      if (profile.preferredColor !== undefined) {
        entry.preferredColor = profile.preferredColor;
      }
      if (profile.avatar !== undefined) {
        entry.avatar = profile.avatar;
      }
      updated = true;
    }
    return updated;
  }

  getDirectPeerIds(): string[] {
    return Array.from(this.#peers.keys());
  }

  getReadyPeerIds(): string[] {
    const ready: string[] = [];
    for (const [clientId, rec] of this.#peers) {
      if (rec.ready && !rec.closed) {
        ready.push(clientId);
      }
    }
    return ready;
  }

  isPeerReady(clientId: string): boolean {
    const rec = this.#peers.get(clientId);
    return Boolean(rec && rec.ready && !rec.closed);
  }

  isPeerRelayed(clientId: string): boolean {
    const rec = this.#peers.get(clientId);
    return Boolean(rec && !rec.closed && rec.viaRelay);
  }

  getRelayedPeerIds(): string[] {
    const relayed: string[] = [];
    for (const [clientId, rec] of this.#peers) {
      if (rec.viaRelay && !rec.closed) {
        relayed.push(clientId);
      }
    }
    return relayed;
  }

  isPeerUsingTurn(clientId: string): boolean {
    const rec = this.#peers.get(clientId);
    return Boolean(rec && !rec.viaRelay && rec.usedTurn);
  }

  isPeerUsingServerTurn(clientId: string): boolean {
    const rec = this.#peers.get(clientId);
    return Boolean(rec && !rec.viaRelay && rec.usedServerTurn);
  }

  /**
   * Reports the current WebRTC handshake stage for `clientId`:
   * - `'ready'` / `'relayed'`: peer is connected and ready for messaging.
   * - `'negotiating'`: remote SDP offer/answer was received; ICE is actively
   *   running and will reach either `'connected'` or WebRTC's native `'failed'` state.
   * - `'waiting-signal'`: peer connection exists but no SDP offer/answer has
   *   been received yet (WebRTC will never transition to `'failed'` on its own).
   * - `'missing'`: no peer connection record exists yet.
   */
  getPeerHandshakeState(
    clientId: string
  ): 'missing' | 'waiting-signal' | 'negotiating' | 'ready' | 'relayed' {
    const rec = this.#peers.get(clientId);
    if (!rec || rec.closed) {
      return 'missing';
    }
    if (rec.ready) {
      return rec.viaRelay ? 'relayed' : 'ready';
    }
    if (rec.remoteSignaled || rec.pc.remoteDescription) {
      return 'negotiating';
    }
    return 'waiting-signal';
  }

  /**
   * Returns and resets the direct WebRTC data-channel messages and UTF-8 bytes
   * sent by this peer since the previous call (excluding internal telemetry),
   * split between direct P2P and server-TURN-relayed connections.
   */
  consumeP2pTrafficDelta(): {
    messages: number;
    bytes: number;
    relayMessages: number;
    relayBytes: number;
  } {
    const delta = {
      messages: this.#p2pSentMessages,
      bytes: this.#p2pSentBytes,
      relayMessages: this.#turnRelaySentMessages,
      relayBytes: this.#turnRelaySentBytes,
    };
    this.#p2pSentMessages = 0;
    this.#p2pSentBytes = 0;
    this.#turnRelaySentMessages = 0;
    this.#turnRelaySentBytes = 0;
    return delta;
  }

  #isPartialMeshMode(): boolean {
    const threshold = this.#config.partialMeshThreshold;
    if (threshold === undefined || !Number.isFinite(threshold)) {
      return false;
    }
    return this.#directory.size + 1 > threshold;
  }

  #getDesiredNeighbors(): Set<string> {
    const allIds = [...this.#directory.keys(), this.#config.localClientId];
    return this.#isPartialMeshMode()
      ? computePartialMeshNeighbors(
          allIds,
          this.#config.localClientId,
          this.#config.partialMeshDegree ?? 3
        )
      : new Set(this.#directory.keys());
  }

  #reconcileConnections(): void {
    if (this.#closed) return;

    const desiredNeighbors = this.#getDesiredNeighbors();

    // Close direct connections that are no longer desired neighbors in partial mesh mode.
    for (const clientId of Array.from(this.#peers.keys())) {
      if (!desiredNeighbors.has(clientId)) {
        const rec = this.#peers.get(clientId)!;
        this.#peers.delete(clientId);
        this.#clearDisconnectGraceTimer(rec);
        if (!rec.closed) {
          rec.closed = true;
          rec.pc.close();
        }
      }
    }

    // Open direct connections to desired neighbors we aren't connected to yet.
    for (const clientId of desiredNeighbors) {
      if (this.#peers.has(clientId)) continue;
      const entry = this.#directory.get(clientId);
      if (!entry) continue;
      const isOfferer = this.#config.localClientId < entry.clientId;
      const record = this.#createPeerRecord(entry);
      const earlyIce = this.#pendingEarlyIce.get(clientId);
      if (earlyIce) {
        this.#pendingEarlyIce.delete(clientId);
        record.pendingIceCandidates.push(...earlyIce);
      }
      if (isOfferer) {
        void this.#initiateOffer(record);
      } else {
        const pendingOffer = this.#pendingOffers.get(clientId);
        if (pendingOffer) {
          this.#pendingOffers.delete(clientId);
          void this.#acceptOffer(record, pendingOffer);
        }
      }
      this.#maybeStartEagerRelay(record);
    }
  }

  /**
   * Resolves once all currently active target neighbor links (or specified peer IDs
   * in full mesh mode) have open authenticated channels or relay fallback ready.
   */
  async waitForPeers(targetClientIds?: string[]): Promise<void> {
    const getTargets = () => {
      if (this.#isPartialMeshMode() || !targetClientIds) {
        return Array.from(this.#peers.keys());
      }
      return targetClientIds.filter(
        (id) => id !== this.#config.localClientId && !this.#leftPeers.has(id)
      );
    };

    const allReady = () => {
      const targets = getTargets();
      return targets.every((id) => this.isPeerReady(id));
    };
    if (allReady() || this.#closed) {
      return;
    }

    await new Promise<void>((resolve) => {
      const check = () => {
        if (allReady() || this.#closed) {
          unsubReady();
          unsubLeft();
          this.#closeListeners.delete(check);
          resolve();
        }
      };
      const unsubReady = this.onPeerReady(check);
      const unsubLeft = this.onPeerLeft(check);
      this.#closeListeners.add(check);
    });
  }

  addPeer(entry: PeerDirectoryEntry): void {
    if (this.#closed || entry.clientId === this.#config.localClientId) {
      return;
    }
    this.#leftPeers.delete(entry.clientId);
    this.#directory.set(entry.clientId, entry);
    const existing = this.#peers.get(entry.clientId);
    if (existing) {
      existing.entry = entry;
      return;
    }
    this.#reconcileConnections();
  }

  removePeer(clientId: string): void {
    this.#leftPeers.add(clientId);
    this.#directory.delete(clientId);
    this.#pendingOffers.delete(clientId);
    this.#pendingEarlyIce.delete(clientId);
    this.#savedOutboundQueues.delete(clientId);
    const record = this.#peers.get(clientId);
    if (record) {
      this.#peers.delete(clientId);
      this.#clearDisconnectGraceTimer(record);
      this.#clearRelayUpgradeTimer(record);
      if (!record.closed) {
        record.closed = true;
        record.pc.close();
      }
    }
    for (const listener of this.#peerLeftListeners) {
      listener(clientId);
    }
    if (!this.#closed && this.#isPartialMeshMode()) {
      this.#reconcileConnections();
    }
  }

  /**
   * Forcibly tears down an existing (possibly half-open / silently black-holed)
   * peer connection record without emitting `onPeerDisconnected` or immediately
   * initiating a new offer, while preserving any queued outbound messages.
   * Callers (such as `LobbyRoom` stall recovery) follow up with recovery/reconnect.
   */
  forceDisconnectPeer(clientId: string): boolean {
    if (this.#closed || clientId === this.#config.localClientId) {
      return false;
    }
    const existing = this.#peers.get(clientId);
    if (!existing) {
      return false;
    }
    this.#clearDisconnectGraceTimer(existing);
    this.#clearRelayUpgradeTimer(existing);
    existing.ready = false;
    this.#saveOutboundQueue(clientId, existing.outboundQueue);
    this.#peers.delete(clientId);
    if (!existing.closed) {
      existing.closed = true;
      try {
        existing.pc.close();
      } catch {
        // Ignore close errors on stalled peer connection.
      }
    }
    return true;
  }

  /**
   * Tears down any existing WebRTC connection to `clientId` and initiates a fresh
   * offer/answer + Web Crypto auth handshake while preserving queued outbound messages.
   */
  reconnectPeer(clientId: string): void {
    if (this.#closed || clientId === this.#config.localClientId) {
      return;
    }
    const entry = this.#directory.get(clientId);
    if (!entry) {
      this.#logger.warn('reconnectPeer skipped: peer not in directory', {
        clientId,
      });
      return;
    }
    this.#logger.info('reconnectPeer: initiating fresh WebRTC offer', {
      clientId,
    });
    const existing = this.#peers.get(clientId);
    if (existing) {
      this.#saveOutboundQueue(clientId, existing.outboundQueue);
      this.#peers.delete(clientId);
      this.#clearDisconnectGraceTimer(existing);
      this.#clearRelayUpgradeTimer(existing);
      if (!existing.closed) {
        existing.closed = true;
        existing.pc.close();
      }
    }
    const record = this.#createPeerRecord(entry);
    void this.#initiateOffer(record);
    this.#maybeStartEagerRelay(record);
  }

  #canRelayNow(): boolean {
    return (
      Boolean(this.#config.sendRelay) &&
      (this.#config.canRelay ? this.#config.canRelay() : true)
    );
  }

  #maybeStartEagerRelay(record: PeerConnectionRecord): void {
    if (
      !this.#eagerRelay ||
      record.closed ||
      record.ready ||
      !this.#canRelayNow()
    ) {
      return;
    }
    record.viaRelay = true;
    this.#promotePeerReady(record);
  }

  /**
   * Transitions a peer whose direct WebRTC handshake has stalled (e.g. unanswered
   * offer or stuck ICE) onto server WebSocket relay fallback if allowed.
   */
  fallbackToRelay(clientId: string): boolean {
    if (this.#closed || clientId === this.#config.localClientId) {
      return false;
    }
    const canRelay =
      Boolean(this.#config.sendRelay) &&
      (this.#config.canRelay ? this.#config.canRelay() : true);
    if (!canRelay) {
      return false;
    }
    let record = this.#peers.get(clientId);
    if (!record) {
      const entry = this.#directory.get(clientId);
      if (!entry) {
        return false;
      }
      record = this.#createPeerRecord(entry);
    }
    if (record.closed || record.ready) {
      return record.ready;
    }
    this.#logger.info('stalled WebRTC handshake; falling back to WS relay', {
      peerId: clientId,
    });
    this.#clearDisconnectGraceTimer(record);
    this.#clearRelayUpgradeTimer(record);
    record.viaRelay = true;
    record.verified = true;
    record.offerPending = false;
    try {
      record.pc.close();
    } catch {
      // Ignore close errors on stalled peer connection.
    }
    this.#promotePeerReady(record);
    this.#emitPeerTransportChange(record.entry);
    this.#scheduleRelayUpgradeRetry(record);
    return true;
  }

  #saveOutboundQueue(
    clientId: string,
    items: { channel: MeshChannelName; data: unknown }[]
  ): void {
    if (items.length === 0) return;
    const existing = this.#savedOutboundQueues.get(clientId) || [];
    existing.push(...items);
    this.#savedOutboundQueues.set(clientId, existing);
  }

  async handleSignal(
    type: 'signal.offer' | 'signal.answer' | 'signal.ice',
    fromClientId: string,
    data: RTCSessionDescriptionInit | RTCIceCandidateInit
  ): Promise<void> {
    if (this.#closed) {
      return;
    }
    if (!this.#getDesiredNeighbors().has(fromClientId)) {
      if (type === 'signal.offer') {
        this.#pendingOffers.set(
          fromClientId,
          data as RTCSessionDescriptionInit
        );
      } else if (type === 'signal.ice') {
        const list = this.#pendingEarlyIce.get(fromClientId) || [];
        list.push(data as RTCIceCandidateInit);
        this.#pendingEarlyIce.set(fromClientId, list);
      }
      return;
    }
    let record = this.#peers.get(fromClientId);
    if (type === 'signal.offer') {
      const entry = this.#directory.get(fromClientId);
      if (!entry) {
        this.#pendingOffers.set(
          fromClientId,
          data as RTCSessionDescriptionInit
        );
        return;
      }
      if (record && !record.closed) {
        // Glare resolution: if both sides sent offers simultaneously, the
        // impolite peer (lower clientId) ignores the incoming offer; otherwise
        // replace any stale/prior PC cleanly so reconnect/upgrade offers always succeed.
        if (record.offerPending && this.#config.localClientId < fromClientId) {
          this.#logger.debug('offer glare: impolite side ignoring offer', {
            fromClientId,
          });
          return;
        }
        if (record.viaRelay) {
          // Keep WS relay active seamlessly while swapping in a fresh RTCPeerConnection
          // to accept the peer's direct WebRTC upgrade offer (preserving any ICE
          // candidates that arrived just ahead of the new offer).
          this.#logger.debug(
            'replacing RTCPeerConnection for incoming WebRTC upgrade offer while on WS relay',
            { fromClientId }
          );
          this.#replacePeerConnectionForUpgrade(record, true);
        } else if (
          record.offerPending ||
          record.everDirectReady ||
          record.pc.remoteDescription
        ) {
          this.#logger.debug(
            'replacing existing peer connection on incoming offer',
            {
              fromClientId,
              offerPending: record.offerPending,
              everDirectReady: record.everDirectReady,
            }
          );
          this.#saveOutboundQueue(fromClientId, record.outboundQueue);
          this.#peers.delete(fromClientId);
          this.#clearDisconnectGraceTimer(record);
          this.#clearRelayUpgradeTimer(record);
          record.closed = true;
          record.pc.close();
          record = this.#createPeerRecord(entry);
        }
      } else if (!record) {
        record = this.#createPeerRecord(entry);
        this.#maybeStartEagerRelay(record);
      }
      await this.#acceptOffer(record, data as RTCSessionDescriptionInit);
      return;
    }

    if (!record) {
      const entry = this.#directory.get(fromClientId);
      if (!entry) return;
      record = this.#createPeerRecord(entry);
    }
    if (record.closed) {
      return;
    }

    if (type === 'signal.answer') {
      const pc = record.pc;
      if (pc.remoteDescription && pc.signalingState === 'stable') {
        return;
      }
      record.offerPending = false;
      try {
        await pc.setRemoteDescription(data as RTCSessionDescriptionInit);
      } catch {
        return;
      }
      if (record.closed || record.pc !== pc) {
        return;
      }
      record.remoteSignaled = true;
      await this.#flushPendingIce(record, pc);
      return;
    }

    if (type === 'signal.ice') {
      const candidate = data as RTCIceCandidateInit;
      const pcActive =
        record.pc.connectionState !== 'closed' &&
        record.pc.connectionState !== 'failed';
      if (pcActive && record.pc.remoteDescription) {
        try {
          await record.pc.addIceCandidate(candidate);
        } catch {
          // Ignore stale or unsupported ICE candidates.
        }
      } else {
        record.pendingIceCandidates.push(candidate);
      }
    }
  }

  async #acceptOffer(
    record: PeerConnectionRecord,
    offer: RTCSessionDescriptionInit
  ): Promise<void> {
    const pc = record.pc;
    if (record.closed || record.pc !== pc) return;
    await pc.setRemoteDescription(offer);
    if (record.closed || record.pc !== pc) return;
    record.remoteSignaled = true;
    await this.#flushPendingIce(record, pc);
    if (record.closed || record.pc !== pc) return;
    const answer = await pc.createAnswer();
    if (record.closed || record.pc !== pc) return;
    await pc.setLocalDescription(answer);
    if (record.closed || record.pc !== pc) return;
    this.#sendSignal('signal.answer', record.entry.clientId, answer);
  }

  handleRelayMessage(
    fromClientId: string,
    channel: MeshChannelName,
    data: unknown
  ): void {
    if (this.#closed) {
      return;
    }
    if (!this.isPeerReady(fromClientId)) {
      this.fallbackToRelay(fromClientId);
    }
    this.#deliverOrForward(fromClientId, channel, data);
  }

  #sendDirect(
    record: PeerConnectionRecord,
    channel: MeshChannelName,
    data: unknown
  ): void {
    if (record.closed) return;
    if (!record.ready) {
      if (channel !== 'transient') {
        record.outboundQueue.push({ channel, data });
      }
      return;
    }
    if (record.viaRelay && this.#config.sendRelay) {
      this.#config.sendRelay(record.entry.clientId, channel, data);
      return;
    }
    const dc = record.channels[channel];
    if (dc && dc.readyState === 'open') {
      const serialized = JSON.stringify(data);
      try {
        dc.send(serialized);
        if (!isStatsTelemetryData(data)) {
          const byteLen = this.#encoder.encode(serialized).byteLength;
          if (record.usedServerTurn) {
            this.#turnRelaySentMessages += 1;
            this.#turnRelaySentBytes += byteLen;
          } else {
            this.#p2pSentMessages += 1;
            this.#p2pSentBytes += byteLen;
          }
        }
        return;
      } catch (err) {
        this.#logger.warn('data channel send failed', {
          peerId: record.entry.clientId,
          channel,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (channel === 'transient') {
      return;
    }
    // Never silently drop non-transient (ordered / eventual) messages:
    // queue them and trigger recovery if the data channel is broken/closing.
    record.outboundQueue.push({ channel, data });
    if (
      !this.#closed &&
      record.everDirectReady &&
      (!dc || dc.readyState !== 'connecting')
    ) {
      const peerId = record.entry.clientId;
      this.#clearDisconnectGraceTimer(record);
      record.ready = false;
      record.closed = true;
      this.#saveOutboundQueue(peerId, record.outboundQueue);
      this.#peers.delete(peerId);
      try {
        record.pc.close();
      } catch {
        // Ignore close errors on broken peer connection.
      }
      for (const listener of this.#peerDisconnectedListeners) {
        listener(peerId);
      }
    }
  }

  #nextForwardEnvelope(
    data: unknown,
    targetClientId?: string
  ): ForwardEnvelope {
    const msgId = `${this.#config.localClientId}:f${++this.#forwardCounter}`;
    this.#recordSeenForwardId(msgId);
    const ttl = Math.max(
      6,
      Math.ceil(Math.log2(Math.max(2, this.#directory.size + 1))) + 4
    );
    return {
      __meshForward: true,
      msgId,
      originClientId: this.#config.localClientId,
      ...(targetClientId ? { targetClientId } : {}),
      ttl,
      data,
    };
  }

  #recordSeenForwardId(msgId: string): void {
    this.#seenForwardIds.add(msgId);
    if (this.#seenForwardIds.size > MAX_SEEN_FORWARD_IDS) {
      const oldest = this.#seenForwardIds.values().next().value;
      if (oldest !== undefined) {
        this.#seenForwardIds.delete(oldest);
      }
    }
  }

  sendTo(
    targetClientId: string,
    channel: MeshChannelName,
    message: unknown
  ): void {
    const direct = this.#peers.get(targetClientId);
    if (direct && !direct.closed) {
      this.#sendDirect(direct, channel, message);
      return;
    }
    // If target is a direct neighbor currently disconnected/reconnecting, queue non-transient messages.
    if (
      this.#directory.has(targetClientId) &&
      this.#getDesiredNeighbors().has(targetClientId)
    ) {
      if (channel !== 'transient') {
        this.#saveOutboundQueue(targetClientId, [{ channel, data: message }]);
      }
      return;
    }
    // Partial mesh multi-hop routing to a non-adjacent peer.
    if (this.#directory.has(targetClientId) && this.#peers.size > 0) {
      const envelope = this.#nextForwardEnvelope(message, targetClientId);
      for (const rec of this.#peers.values()) {
        this.#sendDirect(rec, channel, envelope);
      }
    }
  }

  broadcast(
    channel: MeshChannelName,
    message: unknown,
    excludeClientId?: string
  ): void {
    if (this.#isPartialMeshMode()) {
      const envelope = this.#nextForwardEnvelope(message);
      for (const [clientId, rec] of this.#peers) {
        if (clientId === excludeClientId) continue;
        this.#sendDirect(rec, channel, envelope);
      }
      return;
    }

    for (const [clientId, rec] of this.#peers) {
      if (clientId === excludeClientId) continue;
      this.#sendDirect(rec, channel, message);
    }
  }

  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    for (const rec of this.#peers.values()) {
      this.#clearDisconnectGraceTimer(rec);
      this.#clearRelayUpgradeTimer(rec);
      if (!rec.closed) {
        rec.closed = true;
        rec.pc.close();
      }
    }
    this.#peers.clear();
    this.#directory.clear();
    this.#leftPeers.clear();
    this.#savedOutboundQueues.clear();
    for (const listener of Array.from(this.#closeListeners)) {
      listener();
    }
    this.#closeListeners.clear();
    this.#messageListeners.clear();
    this.#peerReadyListeners.clear();
    this.#peerUpgradedListeners.clear();
    this.#peerTransportChangeListeners.clear();
    this.#peerLeftListeners.clear();
    this.#peerDisconnectedListeners.clear();
    this.#authFailedListeners.clear();
  }

  #deliverOrForward(
    hopClientId: string,
    channel: MeshChannelName,
    parsed: unknown
  ): void {
    if (
      parsed &&
      typeof parsed === 'object' &&
      '__meshForward' in parsed &&
      (parsed as ForwardEnvelope).__meshForward === true
    ) {
      const fwd = parsed as ForwardEnvelope;
      if (this.#seenForwardIds.has(fwd.msgId)) {
        return;
      }
      this.#recordSeenForwardId(fwd.msgId);

      const isForUs =
        !fwd.targetClientId || fwd.targetClientId === this.#config.localClientId;
      const isSignal = isMeshSignalEnvelope(fwd.data);
      if (isForUs) {
        if (isSignal) {
          void this.handleSignal(
            (fwd.data as MeshSignalEnvelope).__meshSignal,
            fwd.originClientId,
            (fwd.data as MeshSignalEnvelope).data
          );
        } else {
          for (const listener of this.#messageListeners) {
            listener(fwd.originClientId, channel, fwd.data);
          }
        }
      }

      const shouldForward =
        (!fwd.targetClientId ||
          fwd.targetClientId !== this.#config.localClientId) &&
        fwd.ttl > 1;
      if (shouldForward) {
        const nextHop: ForwardEnvelope = { ...fwd, ttl: fwd.ttl - 1 };
        for (const [peerId, peerRec] of this.#peers) {
          if (peerId === hopClientId || peerId === fwd.originClientId) {
            continue;
          }
          if (
            isSignal &&
            (peerRec.closed || !peerRec.ready || peerRec.viaRelay)
          ) {
            continue;
          }
          this.#sendDirect(peerRec, channel, nextHop);
        }
      }
      return;
    }

    for (const listener of this.#messageListeners) {
      listener(hopClientId, channel, parsed);
    }
  }

  #createPeerRecord(entry: PeerDirectoryEntry): PeerConnectionRecord {
    const pc = new this.#config.RTCPeerConnection(
      this.#config.rtcConfiguration
    );
    const nonceBytes = this.#config.crypto.getRandomValues(new Uint8Array(16));
    const savedQueue = this.#savedOutboundQueues.get(entry.clientId) || [];
    this.#savedOutboundQueues.delete(entry.clientId);
    const record: PeerConnectionRecord = {
      entry,
      pc,
      channels: {},
      pendingIceCandidates: [],
      localNonce: bytesToBase64Url(nonceBytes),
      helloSent: false,
      verified: false,
      viaRelay: false,
      usedTurn: false,
      usedServerTurn: false,
      ready: false,
      everReady: false,
      everDirectReady: false,
      offerPending: false,
      remoteSignaled: false,
      closed: false,
      disconnectGraceTimerId: null,
      relayUpgradeTimerId: null,
      relayUpgradeAttempts: 0,
      outboundQueue: savedQueue,
      inboundBuffer: [],
    };
    this.#peers.set(entry.clientId, record);
    this.#attachPeerConnection(record, pc);
    return record;
  }

  #replacePeerConnectionForUpgrade(
    record: PeerConnectionRecord,
    preservePendingIce: boolean = false
  ): void {
    this.#clearDisconnectGraceTimer(record);
    this.#clearRelayUpgradeTimer(record);
    const oldPc = record.pc;
    const newPc = new this.#config.RTCPeerConnection(
      this.#config.rtcConfiguration
    );
    const nonceBytes = this.#config.crypto.getRandomValues(new Uint8Array(16));
    record.pc = newPc;
    record.channels = {};
    if (!preservePendingIce) {
      record.pendingIceCandidates = [];
    }
    record.localNonce = bytesToBase64Url(nonceBytes);
    record.helloSent = false;
    record.verified = false;
    record.offerPending = false;
    record.remoteSignaled = false;
    this.#attachPeerConnection(record, newPc);
    try {
      oldPc.close();
    } catch {
      // Ignore close errors on stale peer connection.
    }
  }

  #attachPeerConnection(
    record: PeerConnectionRecord,
    pc: RTCPeerConnectionInterface
  ): void {
    const entry = record.entry;

    pc.addEventListener('icecandidate', (event) => {
      if (event.candidate && !record.closed && record.pc === pc) {
        this.#sendSignal(
          'signal.ice',
          entry.clientId,
          event.candidate.toJSON()
        );
      }
    });

    const handleConnectionState = () => {
      if (record.closed || this.#closed || record.pc !== pc) {
        return;
      }
      const rawState = pc.connectionState;
      const iceState = pc.iceConnectionState;
      const state =
        iceState === 'failed' || iceState === 'disconnected'
          ? iceState
          : rawState;

      this.#logger.debug('pc state change', {
        peerId: entry.clientId,
        connectionState: rawState,
        iceConnectionState: iceState,
        effectiveState: state,
        everReady: record.everReady,
        viaRelay: record.viaRelay,
      });

      if (
        (state === 'connected' ||
          iceState === 'connected' ||
          iceState === 'completed') &&
        !record.viaRelay
      ) {
        if (record.disconnectGraceTimerId !== null) {
          this.#clearDisconnectGraceTimer(record);
          this.#logger.info(
            'direct WebRTC recovered from transient disconnect',
            { peerId: entry.clientId }
          );
        }
        void this.#detectTurnForRecord(record);
      }

      if (state === 'failed') {
        this.#clearDisconnectGraceTimer(record);
        if (record.viaRelay) {
          // Background WebRTC upgrade failed while already running on WS relay ->
          // close the failed peer connection, continue seamlessly on WS relay,
          // and schedule a backed-off retry to upgrade back to direct WebRTC.
          this.#logger.info(
            'background WebRTC upgrade failed; continuing on WS relay',
            { peerId: entry.clientId }
          );
          record.offerPending = false;
          record.pendingIceCandidates = [];
          try {
            pc.close();
          } catch {
            // Ignore close errors on failed peer connection.
          }
          this.#scheduleRelayUpgradeRetry(record);
          return;
        }
        const canRelay = this.#canRelayNow();
        if (!record.everDirectReady && canRelay) {
          // Initial direct WebRTC failed (e.g. symmetric NAT) -> fall back to server WebSocket relay.
          this.#logger.info('direct WebRTC failed; falling back to WS relay', {
            peerId: entry.clientId,
          });
          record.viaRelay = true;
          record.verified = true;
          record.offerPending = false;
          record.pendingIceCandidates = [];
          try {
            pc.close();
          } catch {
            // Ignore close errors on failed peer connection.
          }
          this.#promotePeerReady(record);
          this.#emitPeerTransportChange(record.entry);
          this.#scheduleRelayUpgradeRetry(record);
          return;
        }
        if (!record.viaRelay) {
          this.#logger.warn('established direct WebRTC link failed', {
            peerId: entry.clientId,
            canRelay,
          });
          this.#clearRelayUpgradeTimer(record);
          record.ready = false;
          record.closed = true;
          this.#saveOutboundQueue(entry.clientId, record.outboundQueue);
          this.#peers.delete(entry.clientId);
          pc.close();
          for (const listener of this.#peerDisconnectedListeners) {
            listener(entry.clientId);
          }
        }
        return;
      }

      if (state === 'disconnected' && record.everDirectReady && !record.viaRelay) {
        const teardownDisconnected = () => {
          this.#clearDisconnectGraceTimer(record);
          if (
            record.closed ||
            this.#closed ||
            record.viaRelay ||
            record.pc !== pc
          ) {
            return;
          }
          const curIce = pc.iceConnectionState;
          const curConn = pc.connectionState;
          if (
            curIce === 'connected' ||
            curIce === 'completed' ||
            (curConn === 'connected' && curIce !== 'disconnected' && curIce !== 'failed')
          ) {
            return;
          }
          this.#clearRelayUpgradeTimer(record);
          record.ready = false;
          record.closed = true;
          this.#saveOutboundQueue(entry.clientId, record.outboundQueue);
          this.#peers.delete(entry.clientId);
          pc.close();
          for (const listener of this.#peerDisconnectedListeners) {
            listener(entry.clientId);
          }
        };

        if (this.#disconnectedGraceMs <= 0) {
          teardownDisconnected();
          return;
        }
        if (record.disconnectGraceTimerId === null) {
          this.#logger.debug(
            'direct WebRTC transiently disconnected; waiting grace window',
            {
              peerId: entry.clientId,
              graceMs: this.#disconnectedGraceMs,
            }
          );
          record.disconnectGraceTimerId = this.#clock.setTimeout(
            teardownDisconnected,
            this.#disconnectedGraceMs
          );
        }
        return;
      }

      if (state === 'closed' && !record.viaRelay) {
        this.#clearDisconnectGraceTimer(record);
        this.#clearRelayUpgradeTimer(record);
        record.ready = false;
        record.closed = true;
        this.#saveOutboundQueue(entry.clientId, record.outboundQueue);
        this.#peers.delete(entry.clientId);
        // Do not delete from #directory here: in partial-mesh mode, a non-neighbor
        // link may be pruned while the peer remains in the room.
        for (const listener of this.#peerDisconnectedListeners) {
          listener(entry.clientId);
        }
        for (const listener of this.#peerLeftListeners) {
          listener(entry.clientId);
        }
      }
    };

    pc.addEventListener('connectionstatechange', handleConnectionState);
    pc.addEventListener('iceconnectionstatechange', handleConnectionState);

    pc.addEventListener('datachannel', (event) => {
      if (record.closed || record.pc !== pc) {
        return;
      }
      const channel = event.channel as unknown as RTCDataChannelInterface;
      const label = channel.label as MeshChannelName;
      if (
        label === 'ordered' ||
        label === 'eventual' ||
        label === 'transient'
      ) {
        this.#attachChannel(record, label, channel);
      }
    });
  }

  async #initiateOffer(record: PeerConnectionRecord): Promise<void> {
    const pc = record.pc;
    if (record.closed || record.pc !== pc) return;
    record.offerPending = true;
    for (const def of MESH_CHANNELS) {
      const channel = pc.createDataChannel(def.name, def.init);
      this.#attachChannel(record, def.name, channel);
    }
    const offer = await pc.createOffer();
    if (record.closed || record.pc !== pc) return;
    await pc.setLocalDescription(offer);
    if (record.closed || record.pc !== pc) return;
    this.#sendSignal('signal.offer', record.entry.clientId, offer);
  }

  async #flushPendingIce(
    record: PeerConnectionRecord,
    pc: RTCPeerConnectionInterface = record.pc
  ): Promise<void> {
    const queued = record.pendingIceCandidates.splice(0);
    for (const candidate of queued) {
      if (record.closed || record.pc !== pc) return;
      try {
        await pc.addIceCandidate(candidate);
      } catch {
        // Ignore stale or unsupported ICE candidates so remaining ones are still added.
      }
    }
  }

  #attachChannel(
    record: PeerConnectionRecord,
    name: MeshChannelName,
    channel: RTCDataChannelInterface
  ): void {
    record.channels[name] = channel;

    const handleOpen = () => {
      if (record.closed || record.channels[name] !== channel) return;
      if (name === 'ordered' && !record.helloSent) {
        record.helloSent = true;
        const hello: AuthHelloMessage = {
          __meshAuth: 'hello',
          clientId: this.#config.localClientId,
          userId: this.#config.localUserId,
          nonce: record.localNonce,
        };
        channel.send(JSON.stringify(hello));
      }
      this.#maybePromotePeerReady(record);
    };

    channel.addEventListener('message', (event) => {
      if (record.closed || record.channels[name] !== channel) return;
      let parsed: unknown;
      try {
        const raw =
          typeof event.data === 'string' ? event.data : String(event.data);
        parsed = JSON.parse(raw);
      } catch {
        return;
      }

      if (
        name === 'ordered' &&
        parsed &&
        typeof parsed === 'object' &&
        '__meshAuth' in parsed
      ) {
        void this.#handleAuthMessage(
          record,
          parsed as AuthHelloMessage | AuthProofMessage
        );
        return;
      }

      if (!record.verified || !record.ready) {
        if (name !== 'transient') {
          record.inboundBuffer.push({ channel: name, data: parsed });
        }
        return;
      }

      this.#deliverOrForward(record.entry.clientId, name, parsed);
    });

    channel.addEventListener('close', () => {
      if (
        record.closed ||
        this.#closed ||
        record.viaRelay ||
        !record.everDirectReady ||
        record.channels[name] !== channel
      ) {
        return;
      }
      if (name === 'ordered' || name === 'eventual') {
        this.#logger.warn('data channel closed unexpectedly', {
          peerId: record.entry.clientId,
          channel: name,
        });
        this.#clearDisconnectGraceTimer(record);
        this.#clearRelayUpgradeTimer(record);
        record.ready = false;
        record.closed = true;
        this.#saveOutboundQueue(record.entry.clientId, record.outboundQueue);
        this.#peers.delete(record.entry.clientId);
        record.pc.close();
        for (const listener of this.#peerDisconnectedListeners) {
          listener(record.entry.clientId);
        }
      }
    });

    if (channel.readyState === 'open') {
      handleOpen();
    } else {
      channel.addEventListener('open', handleOpen, { once: true });
    }
  }

  async #handleAuthMessage(
    record: PeerConnectionRecord,
    msg: AuthHelloMessage | AuthProofMessage
  ): Promise<void> {
    if (record.closed) {
      return;
    }

    if (msg.__meshAuth === 'hello') {
      if (
        msg.clientId !== record.entry.clientId ||
        msg.userId !== record.entry.userId
      ) {
        this.#failPeerAuth(record);
        return;
      }
      const payload: AuthProofPayload = {
        purpose: 'mesh-auth',
        roomId: this.#config.roomId,
        fromClientId: this.#config.localClientId,
        toClientId: record.entry.clientId,
        remoteNonce: msg.nonce,
      };
      const envelope = await signEnvelope(
        this.#config.localUserId,
        this.#config.localKid,
        payload,
        this.#config.localPrivateKey,
        this.#config.crypto.subtle
      );
      const proof: AuthProofMessage = {
        __meshAuth: 'proof',
        envelope,
      };
      const ordered = record.channels.ordered;
      if (ordered && ordered.readyState === 'open') {
        ordered.send(JSON.stringify(proof));
      }
      return;
    }

    if (msg.__meshAuth === 'proof') {
      const env = msg.envelope;
      const p = env?.payload;
      if (
        !env ||
        !p ||
        p.purpose !== 'mesh-auth' ||
        p.roomId !== this.#config.roomId ||
        p.fromClientId !== record.entry.clientId ||
        p.toClientId !== this.#config.localClientId ||
        p.remoteNonce !== record.localNonce ||
        env.senderId !== record.entry.userId
      ) {
        this.#failPeerAuth(record);
        return;
      }

      const matchingKey = record.entry.publicKeys.find(
        (k) => k.kid === env.kid && k.revoked_at === null && !k.retired_at
      );
      if (!matchingKey) {
        this.#failPeerAuth(record);
        return;
      }

      try {
        const publicKey = await importPublicKey(
          matchingKey.public_key_jwk,
          this.#config.crypto.subtle,
          matchingKey.algorithm
        );
        const valid = await verifyEnvelope(
          env,
          publicKey,
          record.entry.userId,
          this.#config.crypto.subtle
        );
        if (!valid) {
          this.#failPeerAuth(record);
          return;
        }
      } catch {
        this.#failPeerAuth(record);
        return;
      }

      record.verified = true;
      this.#maybePromotePeerReady(record);
    }
  }

  #failPeerAuth(record: PeerConnectionRecord): void {
    const clientId = record.entry.clientId;
    for (const listener of this.#authFailedListeners) {
      listener(clientId);
    }
    this.removePeer(clientId);
  }

  #maybePromotePeerReady(record: PeerConnectionRecord): void {
    if (record.closed || !record.verified) {
      return;
    }
    const orderedOpen = record.channels.ordered?.readyState === 'open';
    const eventualOpen = record.channels.eventual?.readyState === 'open';
    const transientOpen = record.channels.transient?.readyState === 'open';
    if (!orderedOpen || !eventualOpen || !transientOpen) {
      return;
    }
    if (!record.ready) {
      this.#promotePeerReady(record);
      return;
    }
    if (record.viaRelay) {
      this.#upgradePeerToDirect(record);
    }
  }

  #upgradePeerToDirect(record: PeerConnectionRecord): void {
    if (record.closed || !record.viaRelay) {
      return;
    }
    this.#clearRelayUpgradeTimer(record);
    record.relayUpgradeAttempts = 0;
    record.viaRelay = false;
    record.everDirectReady = true;
    record.offerPending = false;
    void this.#detectTurnForRecord(record);
    this.#logger.info('peer mesh upgraded from WS relay to direct WebRTC', {
      peerId: record.entry.clientId,
    });

    const outbound = record.outboundQueue.splice(0);
    for (const item of outbound) {
      this.#sendDirect(record, item.channel, item.data);
    }

    for (const listener of this.#peerUpgradedListeners) {
      listener(record.entry);
    }
    this.#emitPeerTransportChange(record.entry);

    const inbound = record.inboundBuffer.splice(0);
    for (const item of inbound) {
      this.#deliverOrForward(record.entry.clientId, item.channel, item.data);
    }
  }

  async #detectTurnForRecord(record: PeerConnectionRecord): Promise<void> {
    const pc = record.pc;
    if (
      record.closed ||
      record.viaRelay ||
      typeof pc.getStats !== 'function'
    ) {
      return;
    }
    try {
      const report = await pc.getStats();
      if (record.closed || record.viaRelay || record.pc !== pc) {
        return;
      }
      const prevTurn = record.usedTurn;
      const prevServerTurn = record.usedServerTurn;
      const entries = Array.from(report);
      record.usedTurn = isReportAnyTurnRelayed(entries);
      record.usedServerTurn =
        record.usedTurn &&
        isReportServerTurnRelayed(entries, this.#serverTurnUrls);
      if (
        record.usedTurn !== prevTurn ||
        record.usedServerTurn !== prevServerTurn
      ) {
        this.#emitPeerTransportChange(record.entry);
      }
    } catch {
      // Ignore getStats errors on closing peer connections.
    }
  }

  #promotePeerReady(record: PeerConnectionRecord): void {
    if (record.ready || record.closed) {
      return;
    }
    record.ready = true;
    record.everReady = true;
    if (!record.viaRelay) {
      record.everDirectReady = true;
      record.offerPending = false;
      void this.#detectTurnForRecord(record);
    }
    this.#logger.info('peer mesh ready', {
      peerId: record.entry.clientId,
      viaRelay: record.viaRelay,
    });

    const outbound = record.outboundQueue.splice(0);
    for (const item of outbound) {
      this.#sendDirect(record, item.channel, item.data);
    }

    for (const listener of this.#peerReadyListeners) {
      listener(record.entry);
    }

    const inbound = record.inboundBuffer.splice(0);
    for (const item of inbound) {
      this.#deliverOrForward(record.entry.clientId, item.channel, item.data);
    }
  }
}
