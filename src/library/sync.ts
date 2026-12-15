import {
  importPublicKey,
  signEnvelope,
  verifyEnvelope,
} from '../common/crypto.ts';
import {
  compareHlc,
  HybridLogicalClock,
  type HlcTimestamp,
} from '../common/hlc.ts';
import type { ClockAPI } from '../common/interfaces.ts';
import type {
  CommittedEventItem,
  PeerDirectoryEntry,
} from '../common/protocol.ts';
import type {
  PersistenceMode,
  RoomEventRecord,
  SignedEnvelope,
  UserPublicKey,
} from '../common/types.ts';
import type { MeshChannelName, PeerMesh } from './mesh.ts';

export type ConsistencyMode = 'ordered' | 'eventual' | 'transient';

export interface MutationOptions {
  consistency?: ConsistencyMode;
}

export interface VersionStamp {
  seq: number;
  hlc: HlcTimestamp;
}

export type StateOpKind = 'set' | 'push' | 'add' | 'delete';
export type StateChangeOp = StateOpKind | 'snapshot' | 'sync';

export interface StateChange {
  op: StateChangeOp;
  path: string[];
  relativePath: string[];
  source: 'local' | 'remote' | 'snapshot' | 'replay';
  consistency?: ConsistencyMode;
  seq?: number;
  fromUserId?: number;
  fromClientId?: string;
  item?: unknown;
  delta?: number;
  value?: unknown;
}

export type StateChangeMeta = Omit<StateChange, 'path' | 'relativePath'>;

export interface AddOpRecord {
  delta: number;
  stamp: VersionStamp;
}

export interface PushOpRecord {
  item: unknown;
  stamp: VersionStamp;
  ordered: boolean;
}

export interface SerializedTreeNode {
  orderedSeq: number;
  writeStamp: VersionStamp | null;
  kind: 'empty' | 'deleted' | 'object' | 'primitive' | 'list';
  children?: Record<string, SerializedTreeNode>;
  baseValue?: unknown;
  adds?: Record<string, AddOpRecord>;
  baseItems?: unknown[];
  pushes?: Record<string, PushOpRecord>;
}

export interface SerializedSharedState {
  lastSeq: number;
  hlcWatermark: HlcTimestamp;
  tree: SerializedTreeNode;
}

interface TransientOverlay {
  stamp: VersionStamp;
  deleted: boolean;
  value: unknown;
}

interface StateTreeNode {
  orderedSeq: number;
  maxOrderedSeq: number;
  writeStamp: VersionStamp | null;
  kind: 'empty' | 'deleted' | 'object' | 'primitive' | 'list';
  children?: Map<string, StateTreeNode>;
  baseValue?: unknown;
  adds?: Record<string, AddOpRecord>;
  baseItems?: unknown[];
  pushes?: Record<string, PushOpRecord>;
  transient?: TransientOverlay;
}

export interface StateOpPayload {
  opId: string;
  op: StateOpKind;
  path: string[];
  value?: unknown;
  item?: unknown;
  delta?: number;
  baseSeq: number;
  hlc: HlcTimestamp;
}

interface OrderedEventWire {
  kind: 'ordered.event';
  epoch: number;
  seq: number;
  hlc: HlcTimestamp;
  envelope: SignedEnvelope<StateOpPayload>;
}

interface OrderedProposeWire {
  kind: 'ordered.propose';
  envelope: SignedEnvelope<StateOpPayload>;
}

interface OrderedPersistedWire {
  kind: 'ordered.persisted';
  epoch: number;
  lastSeq: number;
}

interface OrderedRejectedWire {
  kind: 'ordered.rejected';
  opId: string;
  reason: string;
}

interface EventualOpWire {
  kind: 'eventual.op';
  envelope: SignedEnvelope<StateOpPayload>;
}

interface TransientOpWire {
  kind: 'transient.op';
  op: StateOpPayload;
  fromClientId: string;
  fromUserId: number;
}

interface CrdtSyncWire {
  kind: 'crdt.sync';
  tree: SerializedTreeNode;
}

interface SnapshotRequestWire {
  kind: 'sync.snapshot_request';
}

interface SnapshotResponseWire {
  kind: 'sync.snapshot_response';
  snapshot: SerializedSharedState;
}

type SyncWireMessage =
  | OrderedEventWire
  | OrderedProposeWire
  | OrderedPersistedWire
  | OrderedRejectedWire
  | EventualOpWire
  | TransientOpWire
  | CrdtSyncWire
  | SnapshotRequestWire
  | SnapshotResponseWire;

interface PendingOrderedConfirmation {
  opId: string;
  envelope: SignedEnvelope<StateOpPayload>;
  appliedSeq: number | null;
  resolve: () => void;
  reject: (err: Error) => void;
}

export interface SharedStateHost {
  roomId: number;
  persistenceMode: PersistenceMode;
  localClientId: string;
  localUserId: number;
  localKid: string;
  localPrivateKey: CryptoKey;
  localPublicKeys: UserPublicKey[];
  clock: ClockAPI;
  crypto: Crypto;
  hlc: HybridLogicalClock;
  mesh: PeerMesh;
  getBroadcasterClientId: () => string | null;
  getEpoch: () => number;
  commitEventsToServer: (
    epoch: number,
    events: CommittedEventItem[]
  ) => Promise<{ epoch: number; lastSeq: number }>;
  commitSnapshotToServer: (
    epoch: number,
    lastSeq: number,
    state: SerializedSharedState,
    hlcWatermark: HlcTimestamp
  ) => Promise<{ epoch: number; lastSeq: number }>;
  snapshotIntervalMs?: number;
  snapshotEventThreshold?: number;
  autoSnapshotTimer?: boolean;
}

type ReservedStateKeys =
  | 'get'
  | 'set'
  | 'push'
  | 'add'
  | 'delete'
  | 'on'
  | 'at'
  | 'ordered'
  | 'eventual'
  | 'transient'
  | 'ready'
  | 'lastSeq'
  | 'persistedSeq'
  | 'flush'
  | 'setDefaults'
  | 'commitSnapshot'
  | 'exportSnapshot'
  | 'destroy'
  | 'then'
  | 'catch'
  | 'finally'
  | 'toJSON';

export type StateNodeMethods<T> = {
  get(): T;
  set(value: T, options?: MutationOptions): Promise<void>;
  push(
    item: T extends readonly (infer U)[] ? U : unknown,
    options?: MutationOptions
  ): Promise<void>;
  add(delta: number, options?: MutationOptions): Promise<void>;
  delete(options?: MutationOptions): Promise<void>;
  on(
    listener: (node: StateNode<T>, change: StateChange) => void
  ): () => void;
  at(key: string): StateNode<T extends Record<string, infer V> ? V : unknown>;
  readonly ordered: StateNode<T>;
  readonly eventual: StateNode<T>;
  readonly transient: StateNode<T>;
};

type StateChildren<T> =
  T extends readonly unknown[]
    ? unknown
    : T extends Record<string, unknown>
      ? string extends keyof T
        ? { [key: string]: StateNode<T[string]> }
        : {
            [K in Exclude<keyof T & string, ReservedStateKeys>]: StateNode<
              T[K]
            >;
          }
      : { [key: string]: StateNode<unknown> };

export type StateNode<T = Record<string, unknown>> = StateNodeMethods<T> &
  StateChildren<T>;

export type SharedStateRoot<T = Record<string, unknown>> = StateNode<T> & {
  readonly ready: Promise<void>;
  readonly lastSeq: number;
  readonly persistedSeq: number;
  flush(): Promise<void>;
  setDefaults(defaults: Record<string, unknown>): void;
  commitSnapshot(): Promise<void>;
  exportSnapshot(): SerializedSharedState;
  destroy(): void;
};

export function compareVersion(a: VersionStamp, b: VersionStamp): number {
  if (a.seq !== b.seq) {
    return a.seq - b.seq;
  }
  return compareHlc(a.hlc, b.hlc);
}

function cloneValue<T>(value: T): T {
  if (value === undefined) return value;
  return structuredClone(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) {
    return true;
  }
  // Support plain objects created across realms (e.g. structuredClone / Jest VM / iframes).
  return Object.getPrototypeOf(proto) === null;
}

function encodePath(path: readonly string[]): string {
  return JSON.stringify(path);
}

function decodePath(encoded: string): string[] {
  return JSON.parse(encoded) as string[];
}

function isPrefixPath(
  prefix: readonly string[],
  full: readonly string[]
): boolean {
  if (prefix.length > full.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i] !== full[i]) return false;
  }
  return true;
}

function createEmptyNode(): StateTreeNode {
  return {
    orderedSeq: 0,
    maxOrderedSeq: 0,
    writeStamp: null,
    kind: 'empty',
  };
}

function recomputeMaxOrderedSeq(node: StateTreeNode): number {
  let maxSeq = node.orderedSeq;
  if (node.children) {
    for (const child of node.children.values()) {
      if (child.maxOrderedSeq > maxSeq) {
        maxSeq = child.maxOrderedSeq;
      }
    }
  }
  node.maxOrderedSeq = maxSeq;
  return maxSeq;
}

function serializeTreeNode(node: StateTreeNode): SerializedTreeNode {
  const out: SerializedTreeNode = {
    orderedSeq: node.orderedSeq,
    writeStamp: node.writeStamp
      ? { seq: node.writeStamp.seq, hlc: { ...node.writeStamp.hlc } }
      : null,
    kind: node.kind,
  };
  if (node.kind === 'object' && node.children) {
    const children: Record<string, SerializedTreeNode> = {};
    for (const [key, child] of node.children) {
      if (
        child.kind === 'empty' &&
        child.orderedSeq === 0 &&
        child.maxOrderedSeq === 0 &&
        child.writeStamp === null
      ) {
        continue;
      }
      children[key] = serializeTreeNode(child);
    }
    out.children = children;
  } else if (node.kind === 'primitive') {
    out.baseValue = cloneValue(node.baseValue);
    if (node.adds && Object.keys(node.adds).length > 0) {
      out.adds = cloneValue(node.adds);
    }
  } else if (node.kind === 'list') {
    out.baseItems = cloneValue(node.baseItems ?? []);
    if (node.pushes && Object.keys(node.pushes).length > 0) {
      out.pushes = cloneValue(node.pushes);
    }
  }
  return out;
}

function deserializeTreeNode(raw: SerializedTreeNode): StateTreeNode {
  const node: StateTreeNode = {
    orderedSeq: raw.orderedSeq || 0,
    maxOrderedSeq: raw.orderedSeq || 0,
    writeStamp: raw.writeStamp
      ? { seq: raw.writeStamp.seq, hlc: { ...raw.writeStamp.hlc } }
      : null,
    kind: raw.kind || 'empty',
  };
  if (raw.kind === 'object') {
    const children = new Map<string, StateTreeNode>();
    if (raw.children) {
      for (const [key, childRaw] of Object.entries(raw.children)) {
        children.set(key, deserializeTreeNode(childRaw));
      }
    }
    node.children = children;
  } else if (raw.kind === 'primitive') {
    node.baseValue = cloneValue(raw.baseValue);
    if (raw.adds) {
      node.adds = cloneValue(raw.adds);
    }
  } else if (raw.kind === 'list') {
    node.baseItems = cloneValue(raw.baseItems ?? []);
    if (raw.pushes) {
      node.pushes = cloneValue(raw.pushes);
    }
  }
  recomputeMaxOrderedSeq(node);
  return node;
}

function readDefaultAt(
  defaults: Record<string, unknown>,
  path: readonly string[]
): unknown {
  let cursor: unknown = defaults;
  for (const segment of path) {
    if (!isPlainObject(cursor) || !(segment in cursor)) {
      return undefined;
    }
    cursor = cursor[segment];
  }
  return cloneValue(cursor);
}

function clearTransientSubtree(
  node: StateTreeNode,
  minStamp: VersionStamp,
  orderedSeqCutoff?: number
): void {
  if (node.transient) {
    const staleByOrdered =
      orderedSeqCutoff !== undefined && node.transient.stamp.seq < orderedSeqCutoff;
    const staleByStamp = compareVersion(node.transient.stamp, minStamp) <= 0;
    if (staleByOrdered || staleByStamp) {
      delete node.transient;
    }
  }
  if (node.children) {
    for (const child of node.children.values()) {
      clearTransientSubtree(child, minStamp, orderedSeqCutoff);
    }
  }
}

export class SharedState {
  #host: SharedStateHost;
  #root: StateTreeNode = createEmptyNode();
  #defaults: Record<string, unknown> = {};
  #lastSeq: number = 0;
  #persistedSeq: number = 0;
  #eventsSinceSnapshot: number = 0;
  #opCounter: number = 0;
  #appliedOrderedOps: Set<string> = new Set();
  #committedOrderedEvents: Map<string, OrderedEventWire> = new Map();
  #appliedEventualOps: Set<string> = new Set();
  #pendingConfirmations: Map<string, PendingOrderedConfirmation> = new Map();
  #pendingEventualOps: EventualOpWire[] = [];
  #reconnecting: boolean = false;
  #outboundQueue: Promise<void> = Promise.resolve();
  #broadcasterProposalChain: Promise<void> = Promise.resolve();
  #broadcasterCommitChain: Promise<void> = Promise.resolve();
  #listeners: Map<
    string,
    Set<(node: StateNode<unknown>, change: StateChange) => void>
  > = new Map();
  #publicKeyCache: Map<string, CryptoKey> = new Map();
  #unsubMesh: (() => void)[] = [];
  #snapshotTimerId: number | null = null;
  #destroyed: boolean = false;
  #pendingInbound: Set<Promise<void>> = new Set();
  #readyPromise: Promise<void>;
  #resolveReady!: () => void;
  #isReady: boolean = false;
  #proxy: SharedStateRoot<Record<string, unknown>>;

  constructor(
    host: SharedStateHost,
    initialServerHydration?: {
      snapshot: RoomEventRecord | null;
      events: RoomEventRecord[];
    },
    defaults?: Record<string, unknown>
  ) {
    this.#host = host;
    this.#root.kind = 'object';
    this.#root.children = new Map();
    if (defaults) {
      this.#defaults = cloneValue(defaults);
    }

    this.#readyPromise = new Promise<void>((resolve) => {
      this.#resolveReady = resolve;
    });

    this.#unsubMesh.push(
      host.mesh.onMessage((fromClientId, channel, data) => {
        const task = this.#handleMeshMessage(fromClientId, channel, data).finally(
          () => {
            this.#pendingInbound.delete(task);
          }
        );
        this.#pendingInbound.add(task);
      }),
      host.mesh.onPeerReady((peer) => {
        this.#handlePeerReady(peer);
      })
    );

    if (host.persistenceMode === 'persisted') {
      if (initialServerHydration) {
        this.#hydrateFromServerRecords(
          initialServerHydration.snapshot,
          initialServerHydration.events
        );
      }
      this.#markReady();
    } else {
      const broadcasterId = host.getBroadcasterClientId();
      if (!broadcasterId || broadcasterId === host.localClientId) {
        this.#markReady();
      } else {
        const req: SnapshotRequestWire = { kind: 'sync.snapshot_request' };
        host.mesh.sendTo(broadcasterId, 'ordered', req);
      }
    }

    this.#proxy = this.#createNodeProxy(
      [],
      'eventual',
      true
    ) as SharedStateRoot<Record<string, unknown>>;
  }

  get proxy(): SharedStateRoot<Record<string, unknown>> {
    return this.#proxy;
  }

  get ready(): Promise<void> {
    return this.#readyPromise;
  }

  get lastSeq(): number {
    return this.#lastSeq;
  }

  get persistedSeq(): number {
    return this.#persistedSeq;
  }

  setDefaults(defaults: Record<string, unknown>): void {
    this.#defaults = {
      ...this.#defaults,
      ...cloneValue(defaults),
    };
  }

  async flush(): Promise<void> {
    await this.#outboundQueue;
    while (this.#pendingInbound.size > 0) {
      await Promise.all(Array.from(this.#pendingInbound));
    }
    await this.#broadcasterProposalChain;
    await this.#broadcasterCommitChain;
  }

  #getCommittedValue(path: readonly string[]): unknown {
    let cursor: StateTreeNode = this.#root;
    const defaultVal = readDefaultAt(this.#defaults, path);
    for (const seg of path) {
      if (cursor.kind !== 'object' || !cursor.children) {
        return cursor.kind === 'deleted' ? undefined : defaultVal;
      }
      const next = cursor.children.get(seg);
      if (!next) {
        return defaultVal;
      }
      cursor = next;
    }
    return this.#materializeNode(cursor, defaultVal, true);
  }

  #validateOpType(
    path: readonly string[],
    op: StateOpKind,
    includeTransient: boolean
  ): string | null {
    if (op !== 'push' && op !== 'add') {
      return null;
    }
    const current = includeTransient
      ? this.getAt(path)
      : this.#getCommittedValue(path);
    if (op === 'push' && current !== undefined && !Array.isArray(current)) {
      return `Cannot push to non-array at path "${path.join('.')}"`;
    }
    if (
      op === 'add' &&
      current !== undefined &&
      typeof current !== 'number'
    ) {
      return `Cannot add to non-number at path "${path.join('.')}"`;
    }
    return null;
  }

  getAt(path: readonly string[]): unknown {
    const resolved = this.#findNode(path);
    const defaultVal = readDefaultAt(this.#defaults, path);
    if (!resolved) {
      return defaultVal;
    }
    const { node, ancestorTransient } = resolved;
    // If an ancestor has a newer transient overlay than this node's own state,
    // read through that ancestor's transient value.
    if (ancestorTransient) {
      if (ancestorTransient.deleted) {
        return undefined;
      }
      let cursor: unknown = ancestorTransient.value;
      for (const seg of ancestorTransient.remainingPath) {
        if (!isPlainObject(cursor) || !(seg in cursor)) {
          return undefined;
        }
        cursor = cursor[seg];
      }
      return cloneValue(cursor);
    }
    return this.#materializeNode(node, defaultVal);
  }

  onAt(
    path: readonly string[],
    listener: (node: StateNode<unknown>, change: StateChange) => void
  ): () => void {
    const key = encodePath(path);
    let set = this.#listeners.get(key);
    if (!set) {
      set = new Set();
      this.#listeners.set(key, set);
    }
    set.add(listener);
    return () => {
      const listeners = this.#listeners.get(key);
      if (listeners) {
        listeners.delete(listener);
        if (listeners.size === 0) {
          this.#listeners.delete(key);
        }
      }
    };
  }

  mutate(
    op: StateOpKind,
    path: readonly string[],
    payload: { value?: unknown; item?: unknown; delta?: number },
    consistency: ConsistencyMode = 'eventual'
  ): Promise<void> {
    if (this.#destroyed) {
      return Promise.reject(new Error('SharedState has been destroyed'));
    }

    const opId = this.#nextOpId();
    const hlc = this.#host.hlc.tick();
    const stateOp: StateOpPayload = {
      opId,
      op,
      path: [...path],
      ...(payload.value !== undefined
        ? { value: cloneValue(payload.value) }
        : {}),
      ...(payload.item !== undefined ? { item: cloneValue(payload.item) } : {}),
      ...(payload.delta !== undefined ? { delta: payload.delta } : {}),
      baseSeq: this.#lastSeq,
      hlc,
    };

    if (consistency === 'ordered') {
      return this.#submitOrderedOp(stateOp);
    }

    if (consistency === 'transient') {
      const typeErr = this.#validateOpType(path, op, true);
      if (typeErr) {
        return Promise.reject(new TypeError(typeErr));
      }
      const applied = this.#applyTransientOp(stateOp, {
        op,
        source: 'local',
        consistency: 'transient',
        fromUserId: this.#host.localUserId,
        fromClientId: this.#host.localClientId,
        ...(stateOp.item !== undefined ? { item: stateOp.item } : {}),
        ...(stateOp.delta !== undefined ? { delta: stateOp.delta } : {}),
        ...(stateOp.value !== undefined ? { value: stateOp.value } : {}),
      });
      if (applied) {
        const wire: TransientOpWire = {
          kind: 'transient.op',
          op: stateOp,
          fromClientId: this.#host.localClientId,
          fromUserId: this.#host.localUserId,
        };
        this.#host.mesh.broadcast('transient', wire);
      }
      return Promise.resolve();
    }

    // Eventual consistency: validate and apply locally synchronously so un-awaited
    // chained calls (e.g. set([]) followed by push(...)) see the updated structure
    // immediately, while signing & broadcasting preserve strict FIFO order.
    const typeErr = this.#validateOpType(path, op, false);
    if (typeErr) {
      return Promise.reject(new TypeError(typeErr));
    }
    this.#applyEventualOp(stateOp, {
      op,
      source: 'local',
      consistency: 'eventual',
      fromUserId: this.#host.localUserId,
      fromClientId: this.#host.localClientId,
      ...(stateOp.item !== undefined ? { item: stateOp.item } : {}),
      ...(stateOp.delta !== undefined ? { delta: stateOp.delta } : {}),
      ...(stateOp.value !== undefined ? { value: stateOp.value } : {}),
    });

    const sendTask = this.#outboundQueue.then(async () => {
      if (this.#destroyed) return;
      const envelope = await signEnvelope(
        this.#host.localUserId,
        this.#host.localKid,
        stateOp,
        this.#host.localPrivateKey,
        this.#host.crypto.subtle
      );
      if (this.#destroyed) return;
      const wire: EventualOpWire = { kind: 'eventual.op', envelope };
      if (this.#reconnecting) {
        this.#pendingEventualOps.push(wire);
        return;
      }
      this.#host.mesh.broadcast('eventual', wire);
    });
    this.#outboundQueue = sendTask.catch(() => {});
    return sendTask;
  }

  exportSnapshot(): SerializedSharedState {
    return {
      lastSeq: this.#lastSeq,
      hlcWatermark: this.#host.hlc.watermark(),
      tree: serializeTreeNode(this.#root),
    };
  }

  async commitSnapshot(): Promise<void> {
    if (this.#destroyed || this.#host.persistenceMode !== 'persisted') {
      return;
    }
    const broadcasterId = this.#host.getBroadcasterClientId();
    if (broadcasterId !== this.#host.localClientId) {
      return;
    }
    const snapshot = this.exportSnapshot();
    await this.#host.commitSnapshotToServer(
      this.#host.getEpoch(),
      snapshot.lastSeq,
      snapshot,
      snapshot.hlcWatermark
    );
    this.#eventsSinceSnapshot = 0;
  }

  /**
   * Pauses or resumes outbound state dispatch while the room is recovering its
   * broadcaster connection. While reconnecting, ordered proposals and eventual
   * mutations are cached locally and flushed once recovery completes.
   */
  setReconnecting(reconnecting: boolean): void {
    if (this.#destroyed) return;
    this.#reconnecting = reconnecting;
    if (!reconnecting) {
      this.#flushPendingEventualOps();
    }
  }

  /**
   * Merges server snapshot/events received during a reconnect rejoin without
   * clobbering local cached eventual edits.
   */
  applyServerHydration(
    snapshot: RoomEventRecord | null,
    events: RoomEventRecord[]
  ): void {
    if (this.#destroyed) return;
    this.#hydrateFromServerRecords(snapshot, events, this.#isReady);
  }

  #flushPendingEventualOps(): void {
    const queued = this.#pendingEventualOps.splice(0);
    for (const wire of queued) {
      this.#host.mesh.broadcast('eventual', wire);
    }
  }

  onBroadcasterChanged(
    newBroadcasterClientId: string | null,
    options: { resync?: boolean } = {}
  ): void {
    if (this.#destroyed) return;

    this.#syncSnapshotTimer();

    if (
      !this.#isReady &&
      this.#host.persistenceMode === 'p2p_only' &&
      newBroadcasterClientId === this.#host.localClientId
    ) {
      this.#markReady();
    } else if (
      (!this.#isReady || options.resync) &&
      this.#host.persistenceMode === 'p2p_only' &&
      newBroadcasterClientId &&
      newBroadcasterClientId !== this.#host.localClientId
    ) {
      const req: SnapshotRequestWire = { kind: 'sync.snapshot_request' };
      this.#host.mesh.sendTo(newBroadcasterClientId, 'ordered', req);
    }

    if (this.#reconnecting) {
      return;
    }

    this.#flushPendingEventualOps();
    if (options.resync) {
      const syncMsg: CrdtSyncWire = {
        kind: 'crdt.sync',
        tree: serializeTreeNode(this.#root),
      };
      this.#host.mesh.broadcast('eventual', syncMsg);
    }

    for (const pending of this.#pendingConfirmations.values()) {
      if (pending.appliedSeq !== null) {
        if (this.#host.persistenceMode === 'p2p_only') {
          this.#pendingConfirmations.delete(pending.opId);
          pending.resolve();
        }
        continue;
      }
      if (
        !newBroadcasterClientId ||
        newBroadcasterClientId === this.#host.localClientId
      ) {
        this.#enqueueBroadcasterProposal(
          pending.envelope,
          this.#host.localClientId
        );
      } else {
        const msg: OrderedProposeWire = {
          kind: 'ordered.propose',
          envelope: pending.envelope,
        };
        this.#host.mesh.sendTo(newBroadcasterClientId, 'ordered', msg);
      }
    }
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#stopSnapshotTimer();
    for (const unsub of this.#unsubMesh) {
      unsub();
    }
    this.#unsubMesh = [];
    for (const pending of this.#pendingConfirmations.values()) {
      pending.reject(new Error('SharedState destroyed'));
    }
    this.#pendingConfirmations.clear();
    this.#pendingEventualOps = [];
    this.#committedOrderedEvents.clear();
    this.#listeners.clear();
    this.#markReady();
  }

  // --- Proxy Node Factory ---

  #createNodeProxy(
    path: readonly string[],
    defaultConsistency: ConsistencyMode,
    isRoot: boolean
  ): StateNode<unknown> {
    const target: Record<string, unknown> = {};

    return new Proxy(target, {
      get: (_target, prop) => {
        if (typeof prop === 'symbol') {
          return undefined;
        }
        if (prop === 'then' || prop === 'catch' || prop === 'finally') {
          return undefined;
        }
        if (prop === 'toJSON') {
          return () => this.getAt(path);
        }

        // Root-only properties/methods
        if (isRoot) {
          switch (prop) {
            case 'ready':
              return this.ready;
            case 'lastSeq':
              return this.lastSeq;
            case 'persistedSeq':
              return this.persistedSeq;
            case 'flush':
              return () => this.flush();
            case 'setDefaults':
              return (defaults: Record<string, unknown>) =>
                this.setDefaults(defaults);
            case 'commitSnapshot':
              return () => this.commitSnapshot();
            case 'exportSnapshot':
              return () => this.exportSnapshot();
            case 'destroy':
              return () => this.destroy();
          }
        }

        // Standard StateNode methods
        switch (prop) {
          case 'get':
            return () => this.getAt(path);
          case 'set':
            return (value: unknown, options?: MutationOptions) =>
              this.mutate(
                'set',
                path,
                { value },
                options?.consistency ?? defaultConsistency
              );
          case 'push':
            return (item: unknown, options?: MutationOptions) =>
              this.mutate(
                'push',
                path,
                { item },
                options?.consistency ?? defaultConsistency
              );
          case 'add':
            return (delta: number, options?: MutationOptions) =>
              this.mutate(
                'add',
                path,
                { delta },
                options?.consistency ?? defaultConsistency
              );
          case 'delete':
            return (options?: MutationOptions) =>
              this.mutate(
                'delete',
                path,
                {},
                options?.consistency ?? defaultConsistency
              );
          case 'on':
            return (
              listener: (node: StateNode<unknown>, change: StateChange) => void
            ) => this.onAt(path, listener);
          case 'at':
            return (key: string) =>
              this.#createNodeProxy(
                [...path, String(key)],
                defaultConsistency,
                false
              );
          case 'ordered':
            return this.#createNodeProxy(path, 'ordered', isRoot);
          case 'eventual':
            return this.#createNodeProxy(path, 'eventual', isRoot);
          case 'transient':
            return this.#createNodeProxy(path, 'transient', isRoot);
        }

        // Any other property navigates to the child key
        return this.#createNodeProxy([...path, prop], defaultConsistency, false);
      },
    }) as unknown as StateNode<unknown>;
  }

  // --- Tree Navigation & Causal Validation ---

  #findNode(path: readonly string[]): {
    node: StateTreeNode;
    ancestorTransient?: {
      deleted: boolean;
      value: unknown;
      remainingPath: string[];
    };
  } | null {
    let cursor: StateTreeNode = this.#root;
    let bestAncestorTransient:
      | {
          stamp: VersionStamp;
          deleted: boolean;
          value: unknown;
          remainingPath: string[];
        }
      | undefined;

    for (let i = 0; i < path.length; i++) {
      if (cursor.transient) {
        if (
          !bestAncestorTransient ||
          compareVersion(cursor.transient.stamp, bestAncestorTransient.stamp) > 0
        ) {
          bestAncestorTransient = {
            stamp: cursor.transient.stamp,
            deleted: cursor.transient.deleted,
            value: cursor.transient.value,
            remainingPath: path.slice(i) as string[],
          };
        }
      }
      if (cursor.kind !== 'object' || !cursor.children) {
        if (bestAncestorTransient) {
          return { node: createEmptyNode(), ancestorTransient: bestAncestorTransient };
        }
        return null;
      }
      const next = cursor.children.get(path[i]);
      if (!next) {
        if (bestAncestorTransient) {
          return { node: createEmptyNode(), ancestorTransient: bestAncestorTransient };
        }
        return null;
      }
      cursor = next;
    }

    if (
      bestAncestorTransient &&
      cursor.writeStamp &&
      compareVersion(bestAncestorTransient.stamp, cursor.writeStamp) <= 0
    ) {
      bestAncestorTransient = undefined;
    }
    if (
      bestAncestorTransient &&
      cursor.transient &&
      compareVersion(bestAncestorTransient.stamp, cursor.transient.stamp) <= 0
    ) {
      bestAncestorTransient = undefined;
    }

    return {
      node: cursor,
      ancestorTransient: bestAncestorTransient
        ? {
            deleted: bestAncestorTransient.deleted,
            value: bestAncestorTransient.value,
            remainingPath: bestAncestorTransient.remainingPath,
          }
        : undefined,
    };
  }

  #inspectAncestors(path: readonly string[]): {
    effectiveOrderedSeq: number;
    effectiveWriteStamp: VersionStamp | null;
    effectiveTransientStamp: VersionStamp | null;
    existingNode: StateTreeNode | null;
  } {
    let cursor: StateTreeNode | undefined = this.#root;
    let effectiveOrderedSeq = this.#root.orderedSeq;
    let effectiveWriteStamp = this.#root.writeStamp;
    let effectiveTransientStamp = this.#root.transient?.stamp ?? null;

    for (const seg of path) {
      if (!cursor || cursor.kind !== 'object' || !cursor.children) {
        cursor = undefined;
        break;
      }
      cursor = cursor.children.get(seg);
      if (!cursor) {
        break;
      }
      if (cursor.orderedSeq > effectiveOrderedSeq) {
        effectiveOrderedSeq = cursor.orderedSeq;
      }
      if (
        cursor.writeStamp &&
        (!effectiveWriteStamp ||
          compareVersion(cursor.writeStamp, effectiveWriteStamp) > 0)
      ) {
        effectiveWriteStamp = cursor.writeStamp;
      }
      if (
        cursor.transient &&
        (!effectiveTransientStamp ||
          compareVersion(cursor.transient.stamp, effectiveTransientStamp) > 0)
      ) {
        effectiveTransientStamp = cursor.transient.stamp;
      }
    }

    return {
      effectiveOrderedSeq,
      effectiveWriteStamp,
      effectiveTransientStamp,
      existingNode: cursor ?? null,
    };
  }

  #ensurePathNodes(path: readonly string[]): StateTreeNode[] {
    const chain: StateTreeNode[] = [this.#root];
    let cursor = this.#root;
    for (const seg of path) {
      if (cursor.kind !== 'object' || !cursor.children) {
        cursor.kind = 'object';
        cursor.children = new Map();
        delete cursor.baseValue;
        delete cursor.adds;
        delete cursor.baseItems;
        delete cursor.pushes;
      }
      let next = cursor.children.get(seg);
      if (!next) {
        next = createEmptyNode();
        cursor.children.set(seg, next);
      }
      chain.push(next);
      cursor = next;
    }
    return chain;
  }

  #updateMaxOrderedSeqUp(chain: StateTreeNode[]): void {
    for (let i = chain.length - 1; i >= 0; i--) {
      recomputeMaxOrderedSeq(chain[i]);
    }
  }

  #populateNodeFromValue(
    node: StateTreeNode,
    value: unknown,
    stamp: VersionStamp,
    isOrdered: boolean
  ): void {
    clearTransientSubtree(node, stamp, isOrdered ? stamp.seq : undefined);
    node.writeStamp = stamp;
    if (isOrdered && stamp.seq > node.orderedSeq) {
      node.orderedSeq = stamp.seq;
    }

    if (isPlainObject(value)) {
      const existingChildren =
        node.kind === 'object' && node.children ? node.children : new Map<string, StateTreeNode>();
      const nextChildren = new Map<string, StateTreeNode>();

      // Preserve any existing children that already have a strictly newer writeStamp.
      for (const [k, existingChild] of existingChildren) {
        if (
          existingChild.writeStamp &&
          compareVersion(existingChild.writeStamp, stamp) > 0
        ) {
          nextChildren.set(k, existingChild);
        }
      }

      for (const [k, v] of Object.entries(value)) {
        const existingChild = nextChildren.get(k);
        if (
          existingChild &&
          existingChild.writeStamp &&
          compareVersion(existingChild.writeStamp, stamp) > 0
        ) {
          continue;
        }
        const child = createEmptyNode();
        this.#populateNodeFromValue(child, v, stamp, isOrdered);
        nextChildren.set(k, child);
      }

      node.kind = 'object';
      node.children = nextChildren;
      delete node.baseValue;
      delete node.adds;
      delete node.baseItems;
      delete node.pushes;
    } else if (Array.isArray(value)) {
      // Keep any pushes strictly newer than this set stamp (for out-of-order eventual convergence).
      const survivingPushes: Record<string, PushOpRecord> = {};
      if (node.pushes) {
        for (const [id, rec] of Object.entries(node.pushes)) {
          if (compareVersion(rec.stamp, stamp) > 0) {
            survivingPushes[id] = rec;
          }
        }
      }
      node.kind = 'list';
      node.baseItems = cloneValue(value);
      node.pushes = survivingPushes;
      delete node.children;
      delete node.baseValue;
      delete node.adds;
    } else {
      // Primitive (number, string, boolean, null)
      const survivingAdds: Record<string, AddOpRecord> = {};
      if (node.adds) {
        for (const [id, rec] of Object.entries(node.adds)) {
          if (compareVersion(rec.stamp, stamp) > 0) {
            survivingAdds[id] = rec;
          }
        }
      }
      node.kind = 'primitive';
      node.baseValue = cloneValue(value);
      node.adds = survivingAdds;
      delete node.children;
      delete node.baseItems;
      delete node.pushes;
    }

    recomputeMaxOrderedSeq(node);
  }

  #materializeNode(
    node: StateTreeNode,
    defaultVal: unknown,
    ignoreTransient: boolean = false
  ): unknown {
    // Check live transient overlay on this node (always newer than writeStamp when present).
    if (!ignoreTransient && node.transient) {
      if (node.transient.deleted) {
        return undefined;
      }
      return cloneValue(node.transient.value);
    }

    if (node.kind === 'deleted') {
      return undefined;
    }
    if (node.kind === 'empty') {
      return defaultVal;
    }
    if (node.kind === 'primitive') {
      const adds = node.adds ? Object.values(node.adds) : [];
      if (adds.length > 0) {
        let sum = typeof node.baseValue === 'number' ? node.baseValue : 0;
        for (const rec of adds) {
          sum += rec.delta;
        }
        return sum;
      }
      return cloneValue(node.baseValue);
    }
    if (node.kind === 'list') {
      const base = cloneValue(node.baseItems ?? []);
      const pushes = node.pushes ? Object.entries(node.pushes) : [];
      if (pushes.length > 0) {
        pushes.sort(([idA, a], [idB, b]) => {
          const cmp = compareVersion(a.stamp, b.stamp);
          if (cmp !== 0) return cmp;
          return idA < idB ? -1 : idA > idB ? 1 : 0;
        });
        for (const [, rec] of pushes) {
          base.push(cloneValue(rec.item));
        }
      }
      return base;
    }

    // node.kind === 'object'
    const out: Record<string, unknown> = isPlainObject(defaultVal)
      ? cloneValue(defaultVal)
      : {};
    if (node.children) {
      for (const [key, child] of node.children) {
        const childDefault = isPlainObject(defaultVal)
          ? defaultVal[key]
          : undefined;
        const val = this.#materializeNode(child, childDefault, ignoreTransient);
        if (val === undefined) {
          delete out[key];
        } else {
          out[key] = val;
        }
      }
    }
    return out;
  }

  // --- Applying Mutations (Ordered, Eventual, Transient) ---

  #applyCommittedOp(
    op: StateOpPayload,
    stamp: VersionStamp,
    isOrdered: boolean,
    meta: StateChangeMeta
  ): boolean {
    const { effectiveOrderedSeq, effectiveWriteStamp, existingNode } =
      this.#inspectAncestors(op.path);

    if (!isOrdered) {
      if (stamp.seq < effectiveOrderedSeq) {
        return false;
      }
      if (
        (op.op === 'set' || op.op === 'delete') &&
        existingNode &&
        stamp.seq < existingNode.maxOrderedSeq
      ) {
        return false;
      }
    }

    if (op.op === 'set') {
      if (
        !isOrdered &&
        effectiveWriteStamp &&
        compareVersion(stamp, effectiveWriteStamp) <= 0
      ) {
        return false;
      }
      const chain = this.#ensurePathNodes(op.path);
      const node = chain[chain.length - 1];
      this.#populateNodeFromValue(node, op.value, stamp, isOrdered);
      this.#updateMaxOrderedSeqUp(chain);
      this.#notifyChange(op.path, meta, true);
      return true;
    }

    if (op.op === 'delete') {
      if (
        !isOrdered &&
        effectiveWriteStamp &&
        compareVersion(stamp, effectiveWriteStamp) <= 0
      ) {
        return false;
      }
      const chain = this.#ensurePathNodes(op.path);
      const node = chain[chain.length - 1];
      clearTransientSubtree(node, stamp, isOrdered ? stamp.seq : undefined);
      node.kind = 'deleted';
      node.writeStamp = stamp;
      if (isOrdered && stamp.seq > node.orderedSeq) {
        node.orderedSeq = stamp.seq;
      }
      delete node.children;
      delete node.baseValue;
      delete node.adds;
      delete node.baseItems;
      delete node.pushes;
      this.#updateMaxOrderedSeqUp(chain);
      this.#notifyChange(op.path, meta, true);
      return true;
    }

    if (op.op === 'add') {
      const delta = typeof op.delta === 'number' ? op.delta : 0;
      if (
        !isOrdered &&
        effectiveWriteStamp &&
        compareVersion(stamp, effectiveWriteStamp) <= 0
      ) {
        return false;
      }
      if (this.#validateOpType(op.path, 'add', false) !== null) {
        return false;
      }
      const chain = this.#ensurePathNodes(op.path);
      const node = chain[chain.length - 1];
      if (node.adds && node.adds[op.opId]) {
        return false;
      }
      clearTransientSubtree(node, stamp, isOrdered ? stamp.seq : undefined);
      if (node.kind !== 'primitive') {
        const defaultNum = readDefaultAt(this.#defaults, op.path);
        node.kind = 'primitive';
        node.baseValue = typeof defaultNum === 'number' ? defaultNum : 0;
        delete node.children;
        delete node.baseItems;
        delete node.pushes;
      }
      if (!node.adds) {
        node.adds = {};
      }
      node.adds[op.opId] = { delta, stamp };
      if (isOrdered && stamp.seq > node.orderedSeq) {
        node.orderedSeq = stamp.seq;
      }
      this.#updateMaxOrderedSeqUp(chain);
      this.#notifyChange(op.path, meta, false);
      return true;
    }

    if (op.op === 'push') {
      if (
        !isOrdered &&
        effectiveWriteStamp &&
        compareVersion(stamp, effectiveWriteStamp) <= 0
      ) {
        return false;
      }
      if (this.#validateOpType(op.path, 'push', false) !== null) {
        return false;
      }
      const chain = this.#ensurePathNodes(op.path);
      const node = chain[chain.length - 1];
      if (node.pushes && node.pushes[op.opId]) {
        return false;
      }
      clearTransientSubtree(node, stamp, isOrdered ? stamp.seq : undefined);
      if (node.kind !== 'list') {
        const defaultArr = readDefaultAt(this.#defaults, op.path);
        node.kind = 'list';
        node.baseItems = Array.isArray(defaultArr) ? cloneValue(defaultArr) : [];
        delete node.children;
        delete node.baseValue;
        delete node.adds;
      }
      if (!node.pushes) {
        node.pushes = {};
      }
      node.pushes[op.opId] = {
        item: cloneValue(op.item),
        stamp,
        ordered: isOrdered,
      };
      if (isOrdered && stamp.seq > node.orderedSeq) {
        node.orderedSeq = stamp.seq;
      }
      this.#updateMaxOrderedSeqUp(chain);
      this.#notifyChange(op.path, meta, false);
      return true;
    }

    return false;
  }

  #applyEventualOp(op: StateOpPayload, meta: StateChangeMeta): boolean {
    if (this.#appliedEventualOps.has(op.opId)) {
      return false;
    }
    this.#appliedEventualOps.add(op.opId);
    this.#host.hlc.receive(op.hlc);
    const stamp: VersionStamp = { seq: op.baseSeq, hlc: op.hlc };
    return this.#applyCommittedOp(op, stamp, false, meta);
  }

  #applyTransientOp(op: StateOpPayload, meta: StateChangeMeta): boolean {
    this.#host.hlc.receive(op.hlc);
    const stamp: VersionStamp = { seq: op.baseSeq, hlc: op.hlc };
    const {
      effectiveOrderedSeq,
      effectiveWriteStamp,
      effectiveTransientStamp,
      existingNode,
    } = this.#inspectAncestors(op.path);

    // Reject if stale relative to any ordered update on this path or its ancestors.
    if (stamp.seq < effectiveOrderedSeq) {
      return false;
    }
    if (
      (op.op === 'set' || op.op === 'delete') &&
      existingNode &&
      stamp.seq < existingNode.maxOrderedSeq
    ) {
      return false;
    }
    // Reject if older than the latest committed write on this path or ancestors.
    if (
      effectiveWriteStamp &&
      compareVersion(stamp, effectiveWriteStamp) <= 0
    ) {
      return false;
    }
    // Reject if older than a newer transient packet that already arrived (out-of-order UDP protection).
    if (
      effectiveTransientStamp &&
      compareVersion(stamp, effectiveTransientStamp) <= 0
    ) {
      return false;
    }

    const chain = this.#ensurePathNodes(op.path);
    const node = chain[chain.length - 1];

    if (op.op === 'delete') {
      clearTransientSubtree(node, stamp);
      node.transient = { stamp, deleted: true, value: undefined };
      this.#notifyChange(op.path, meta, true);
      return true;
    }

    if (op.op === 'set') {
      clearTransientSubtree(node, stamp);
      node.transient = { stamp, deleted: false, value: cloneValue(op.value) };
      this.#notifyChange(op.path, meta, true);
      return true;
    }

    if (op.op === 'add') {
      if (this.#validateOpType(op.path, 'add', true) !== null) {
        return false;
      }
      const current = this.getAt(op.path);
      const nextVal =
        (typeof current === 'number' ? current : 0) + (op.delta ?? 0);
      node.transient = { stamp, deleted: false, value: nextVal };
      this.#notifyChange(op.path, meta, false);
      return true;
    }

    if (op.op === 'push') {
      if (this.#validateOpType(op.path, 'push', true) !== null) {
        return false;
      }
      const current = this.getAt(op.path);
      const nextList = Array.isArray(current) ? cloneValue(current) : [];
      nextList.push(cloneValue(op.item));
      node.transient = { stamp, deleted: false, value: nextList };
      this.#notifyChange(op.path, meta, false);
      return true;
    }

    return false;
  }

  // --- Ordered Submission & Broadcaster Flow ---

  #submitOrderedOp(op: StateOpPayload): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const sendTask = this.#outboundQueue.then(async () => {
        if (this.#destroyed) {
          reject(new Error('SharedState destroyed'));
          return;
        }
        const envelope = await signEnvelope(
          this.#host.localUserId,
          this.#host.localKid,
          op,
          this.#host.localPrivateKey,
          this.#host.crypto.subtle
        );
        if (this.#destroyed) {
          reject(new Error('SharedState destroyed'));
          return;
        }
        this.#pendingConfirmations.set(op.opId, {
          opId: op.opId,
          envelope,
          appliedSeq: null,
          resolve,
          reject,
        });
        if (this.#reconnecting) {
          // Cached in #pendingConfirmations until broadcaster recovery completes.
          return;
        }
        const broadcasterId = this.#host.getBroadcasterClientId();
        if (!broadcasterId || broadcasterId === this.#host.localClientId) {
          this.#enqueueBroadcasterProposal(envelope, this.#host.localClientId);
        } else {
          const msg: OrderedProposeWire = {
            kind: 'ordered.propose',
            envelope,
          };
          this.#host.mesh.sendTo(broadcasterId, 'ordered', msg);
        }
      });
      this.#outboundQueue = sendTask.catch((err) => {
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  #enqueueBroadcasterProposal(
    envelope: SignedEnvelope<StateOpPayload>,
    proposerClientId: string
  ): void {
    const task = this.#broadcasterProposalChain
      .then(() => this.#broadcasterProcessProposal(envelope, proposerClientId))
      .catch(() => {});
    this.#broadcasterProposalChain = task;
  }

  async #broadcasterProcessProposal(
    envelope: SignedEnvelope<StateOpPayload>,
    proposerClientId: string
  ): Promise<void> {
    if (this.#destroyed) return;
    if (this.#host.getBroadcasterClientId() !== this.#host.localClientId) {
      return;
    }

    const valid = await this.#verifyOriginatorEnvelope(envelope);
    if (!valid || this.#destroyed) {
      return;
    }

    if (this.#appliedOrderedOps.has(envelope.payload.opId)) {
      const prior = this.#committedOrderedEvents.get(envelope.payload.opId);
      if (prior && proposerClientId !== this.#host.localClientId) {
        this.#host.mesh.sendTo(proposerClientId, 'ordered', prior);
        if (
          this.#host.persistenceMode === 'persisted' &&
          this.#persistedSeq >= prior.seq
        ) {
          const persistedMsg: OrderedPersistedWire = {
            kind: 'ordered.persisted',
            epoch: prior.epoch,
            lastSeq: this.#persistedSeq,
          };
          this.#host.mesh.sendTo(proposerClientId, 'ordered', persistedMsg);
        }
      }
      return;
    }

    // Validate operation type against current committed state before assigning seq.
    const op = envelope.payload;
    const typeErr = this.#validateOpType(op.path, op.op, false);
    if (typeErr) {
      const pending = this.#pendingConfirmations.get(op.opId);
      if (pending) {
        this.#pendingConfirmations.delete(op.opId);
        pending.reject(new TypeError(typeErr));
      } else if (proposerClientId !== this.#host.localClientId) {
        const rej: OrderedRejectedWire = {
          kind: 'ordered.rejected',
          opId: op.opId,
          reason: typeErr,
        };
        this.#host.mesh.sendTo(proposerClientId, 'ordered', rej);
      }
      return;
    }

    const seq = this.#lastSeq + 1;
    const epoch = this.#host.getEpoch();
    this.#host.hlc.receive(op.hlc);
    const orderedHlc = this.#host.hlc.tick();

    const eventWire: OrderedEventWire = {
      kind: 'ordered.event',
      epoch,
      seq,
      hlc: orderedHlc,
      envelope,
    };

    const isLocal = envelope.senderId === this.#host.localUserId;
    this.#applyOrderedEvent(eventWire, {
      op: op.op,
      source: isLocal ? 'local' : 'remote',
      consistency: 'ordered',
      seq,
      fromUserId: envelope.senderId,
      fromClientId: proposerClientId,
      ...(op.item !== undefined ? { item: cloneValue(op.item) } : {}),
      ...(op.delta !== undefined ? { delta: op.delta } : {}),
      ...(op.value !== undefined ? { value: cloneValue(op.value) } : {}),
    });

    this.#committedOrderedEvents.set(op.opId, eventWire);
    if (this.#committedOrderedEvents.size > 500) {
      const oldest = this.#committedOrderedEvents.keys().next().value;
      if (oldest !== undefined) {
        this.#committedOrderedEvents.delete(oldest);
      }
    }
    this.#host.mesh.broadcast('ordered', eventWire);

    if (this.#host.persistenceMode === 'persisted') {
      this.#broadcasterCommitChain = this.#broadcasterCommitChain
        .then(async () => {
          if (
            this.#destroyed ||
            this.#host.getBroadcasterClientId() !== this.#host.localClientId
          ) {
            return;
          }
          const committed = await this.#host.commitEventsToServer(epoch, [
            {
              seq,
              senderId: envelope.senderId,
              kid: envelope.kid,
              eventType: 'action',
              payload: envelope.payload,
              signature: envelope.signature,
            },
          ]);
          this.#persistedSeq = Math.max(this.#persistedSeq, committed.lastSeq);
          this.#resolvePersistedConfirmations();
          const persistedMsg: OrderedPersistedWire = {
            kind: 'ordered.persisted',
            epoch,
            lastSeq: this.#persistedSeq,
          };
          this.#host.mesh.broadcast('ordered', persistedMsg);

          this.#eventsSinceSnapshot++;
          const threshold = this.#host.snapshotEventThreshold ?? 25;
          if (threshold > 0 && this.#eventsSinceSnapshot >= threshold) {
            await this.commitSnapshot();
          }
        })
        .catch(() => {
          // Stale epoch errors are ignored; new broadcaster takes over.
        });
      await this.#broadcasterCommitChain;
    }
  }

  #applyOrderedEvent(event: OrderedEventWire, meta: StateChangeMeta): void {
    const op = event.envelope.payload;
    if (this.#appliedOrderedOps.has(op.opId)) {
      return;
    }
    this.#appliedOrderedOps.add(op.opId);
    if (event.seq > this.#lastSeq) {
      this.#lastSeq = event.seq;
    }
    this.#host.hlc.receive(event.hlc);
    const stamp: VersionStamp = { seq: event.seq, hlc: event.hlc };

    this.#applyCommittedOp(op, stamp, true, meta);

    const pending = this.#pendingConfirmations.get(op.opId);
    if (pending) {
      pending.appliedSeq = event.seq;
      if (this.#host.persistenceMode === 'p2p_only') {
        this.#pendingConfirmations.delete(op.opId);
        pending.resolve();
      } else {
        this.#resolvePersistedConfirmations();
      }
    }
  }

  #resolvePersistedConfirmations(): void {
    for (const [opId, pending] of this.#pendingConfirmations) {
      if (
        pending.appliedSeq !== null &&
        pending.appliedSeq <= this.#persistedSeq
      ) {
        this.#pendingConfirmations.delete(opId);
        pending.resolve();
      }
    }
  }

  // --- Hydration & Tree Merging ---

  #hydrateFromServerRecords(
    snapshot: RoomEventRecord | null,
    events: RoomEventRecord[],
    merge: boolean = false
  ): void {
    if (snapshot && snapshot.event_data) {
      const data = snapshot.event_data as {
        lastSeq?: number;
        state?: SerializedSharedState;
      };
      if (data.state) {
        if (merge) {
          this.#mergeSnapshot(data.state, 'snapshot');
        } else {
          this.#applySnapshot(data.state, 'snapshot');
        }
      } else if (typeof data.lastSeq === 'number') {
        this.#lastSeq = Math.max(this.#lastSeq, data.lastSeq);
        this.#persistedSeq = Math.max(this.#persistedSeq, data.lastSeq);
      }
    }

    for (const ev of events) {
      const data = ev.event_data as {
        epoch?: number;
        seq?: number;
        kid?: string;
        payload?: StateOpPayload;
        signature?: string;
      } | null;
      if (
        !data ||
        !data.payload ||
        typeof data.seq !== 'number' ||
        !data.kid ||
        !data.signature
      ) {
        continue;
      }
      const envelope: SignedEnvelope<StateOpPayload> = {
        senderId: ev.user_id,
        kid: data.kid,
        payload: data.payload,
        signature: data.signature,
      };
      this.#applyOrderedEvent(
        {
          kind: 'ordered.event',
          epoch: data.epoch ?? 0,
          seq: data.seq,
          hlc: data.payload.hlc,
          envelope,
        },
        {
          op: data.payload.op,
          source: 'replay',
          consistency: 'ordered',
          seq: data.seq,
          fromUserId: ev.user_id,
          ...(data.payload.item !== undefined
            ? { item: cloneValue(data.payload.item) }
            : {}),
          ...(data.payload.delta !== undefined
            ? { delta: data.payload.delta }
            : {}),
          ...(data.payload.value !== undefined
            ? { value: cloneValue(data.payload.value) }
            : {}),
        }
      );
      this.#persistedSeq = Math.max(this.#persistedSeq, data.seq);
    }
  }

  #applySnapshot(
    snapshot: SerializedSharedState,
    source: 'snapshot' | 'remote'
  ): void {
    this.#lastSeq = Math.max(this.#lastSeq, snapshot.lastSeq);
    if (this.#host.persistenceMode === 'persisted') {
      this.#persistedSeq = Math.max(this.#persistedSeq, snapshot.lastSeq);
    }
    if (snapshot.hlcWatermark) {
      this.#host.hlc.importWatermark(snapshot.hlcWatermark);
    }
    if (snapshot.tree) {
      this.#root = deserializeTreeNode(snapshot.tree);
      if (this.#root.kind !== 'object') {
        this.#root.kind = 'object';
        this.#root.children = new Map();
      }
    }
    this.#notifyChange(
      [],
      { op: 'snapshot', source, seq: snapshot.lastSeq },
      true
    );
  }

  #mergeSnapshot(
    snapshot: SerializedSharedState,
    source: 'snapshot' | 'remote'
  ): void {
    this.#lastSeq = Math.max(this.#lastSeq, snapshot.lastSeq);
    if (this.#host.persistenceMode === 'persisted') {
      this.#persistedSeq = Math.max(this.#persistedSeq, snapshot.lastSeq);
    }
    if (snapshot.hlcWatermark) {
      this.#host.hlc.importWatermark(snapshot.hlcWatermark);
    }
    if (snapshot.tree) {
      const changedPaths: string[][] = [];
      this.#mergeSerializedTree(this.#root, snapshot.tree, [], changedPaths);
      for (const p of changedPaths) {
        this.#notifyChange(
          p,
          { op: 'snapshot', source, seq: snapshot.lastSeq },
          false
        );
      }
    }
  }

  #mergeSerializedTree(
    local: StateTreeNode,
    remote: SerializedTreeNode,
    path: string[],
    changedPaths: string[][]
  ): void {
    if (remote.orderedSeq > local.orderedSeq) {
      local.orderedSeq = remote.orderedSeq;
    }

    const remoteWinsWrite =
      remote.writeStamp &&
      (!local.writeStamp ||
        compareVersion(remote.writeStamp, local.writeStamp) > 0);

    if (remoteWinsWrite) {
      const stamp = {
        seq: remote.writeStamp!.seq,
        hlc: { ...remote.writeStamp!.hlc },
      };
      clearTransientSubtree(local, stamp, remote.orderedSeq || undefined);
      local.writeStamp = stamp;

      if (remote.kind === 'deleted') {
        local.kind = 'deleted';
        delete local.children;
        delete local.baseValue;
        delete local.adds;
        delete local.baseItems;
        delete local.pushes;
        changedPaths.push(path);
        recomputeMaxOrderedSeq(local);
        return;
      }

      if (remote.kind === 'primitive') {
        local.kind = 'primitive';
        local.baseValue = cloneValue(remote.baseValue);
        local.adds = {};
        if (remote.adds) {
          for (const [id, rec] of Object.entries(remote.adds)) {
            if (compareVersion(rec.stamp, stamp) > 0) {
              local.adds[id] = cloneValue(rec);
            }
          }
        }
        delete local.children;
        delete local.baseItems;
        delete local.pushes;
        changedPaths.push(path);
        recomputeMaxOrderedSeq(local);
        return;
      }

      if (remote.kind === 'list') {
        local.kind = 'list';
        local.baseItems = cloneValue(remote.baseItems ?? []);
        local.pushes = {};
        if (remote.pushes) {
          for (const [id, rec] of Object.entries(remote.pushes)) {
            if (compareVersion(rec.stamp, stamp) > 0) {
              local.pushes[id] = cloneValue(rec);
            }
          }
        }
        delete local.children;
        delete local.baseValue;
        delete local.adds;
        changedPaths.push(path);
        recomputeMaxOrderedSeq(local);
        return;
      }

      if (remote.kind === 'object') {
        if (local.kind !== 'object' || !local.children) {
          local.kind = 'object';
          local.children = new Map();
          delete local.baseValue;
          delete local.adds;
          delete local.baseItems;
          delete local.pushes;
        } else {
          // Prune local children that are absent in remote and older than the winning object write.
          for (const [k, existingChild] of Array.from(local.children.entries())) {
            if (remote.children && k in remote.children) continue;
            if (
              !existingChild.writeStamp ||
              compareVersion(existingChild.writeStamp, stamp) <= 0
            ) {
              local.children.delete(k);
            }
          }
        }
        changedPaths.push(path);
        // Fall through to merge object children below.
      }
    }

    // Same or older writeStamp: merge additive/commutative records and object children.
    if (remote.kind === 'object' && remote.children) {
      if (local.kind === 'empty') {
        local.kind = 'object';
        local.children = new Map();
      }
      if (local.kind === 'object' && local.children) {
        for (const [key, remoteChild] of Object.entries(remote.children)) {
          let localChild = local.children.get(key);
          if (!localChild) {
            localChild = createEmptyNode();
            local.children.set(key, localChild);
          }
          this.#mergeSerializedTree(
            localChild,
            remoteChild,
            [...path, key],
            changedPaths
          );
        }
      }
    } else if (remote.kind === 'primitive' && remote.adds) {
      if (local.kind === 'empty') {
        local.kind = 'primitive';
        local.baseValue = cloneValue(remote.baseValue ?? 0);
      }
      if (local.kind === 'primitive') {
        if (!local.adds) local.adds = {};
        let added = false;
        for (const [id, rec] of Object.entries(remote.adds)) {
          if (local.adds[id]) continue;
          if (
            local.writeStamp &&
            compareVersion(rec.stamp, local.writeStamp) <= 0
          ) {
            continue;
          }
          if (rec.stamp.seq < local.orderedSeq) continue;
          local.adds[id] = cloneValue(rec);
          added = true;
        }
        if (added) {
          changedPaths.push(path);
        }
      }
    } else if (remote.kind === 'list' && remote.pushes) {
      if (local.kind === 'empty') {
        local.kind = 'list';
        local.baseItems = cloneValue(remote.baseItems ?? []);
      }
      if (local.kind === 'list') {
        if (!local.pushes) local.pushes = {};
        let pushed = false;
        for (const [id, rec] of Object.entries(remote.pushes)) {
          if (local.pushes[id]) continue;
          if (
            local.writeStamp &&
            compareVersion(rec.stamp, local.writeStamp) <= 0
          ) {
            continue;
          }
          if (rec.stamp.seq < local.orderedSeq) continue;
          local.pushes[id] = cloneValue(rec);
          pushed = true;
        }
        if (pushed) {
          changedPaths.push(path);
        }
      }
    }

    recomputeMaxOrderedSeq(local);
  }

  // --- Wire Handling & Crypto Verification ---

  async #handleMeshMessage(
    fromClientId: string,
    _channel: MeshChannelName,
    data: unknown
  ): Promise<void> {
    if (
      this.#destroyed ||
      !data ||
      typeof data !== 'object' ||
      !('kind' in data)
    ) {
      return;
    }
    const msg = data as SyncWireMessage;

    switch (msg.kind) {
      case 'ordered.propose': {
        this.#enqueueBroadcasterProposal(msg.envelope, fromClientId);
        await this.#broadcasterProposalChain;
        return;
      }
      case 'ordered.rejected': {
        const pending = this.#pendingConfirmations.get(msg.opId);
        if (pending) {
          this.#pendingConfirmations.delete(msg.opId);
          pending.reject(new TypeError(msg.reason));
        }
        return;
      }
      case 'ordered.event': {
        const valid = await this.#verifyOriginatorEnvelope(msg.envelope);
        if (!valid || this.#destroyed) return;
        const op = msg.envelope.payload;
        this.#applyOrderedEvent(msg, {
          op: op.op,
          source:
            msg.envelope.senderId === this.#host.localUserId
              ? 'local'
              : 'remote',
          consistency: 'ordered',
          seq: msg.seq,
          fromUserId: msg.envelope.senderId,
          fromClientId,
          ...(op.item !== undefined ? { item: cloneValue(op.item) } : {}),
          ...(op.delta !== undefined ? { delta: op.delta } : {}),
          ...(op.value !== undefined ? { value: cloneValue(op.value) } : {}),
        });
        return;
      }
      case 'ordered.persisted': {
        if (msg.lastSeq > this.#persistedSeq) {
          this.#persistedSeq = msg.lastSeq;
          this.#resolvePersistedConfirmations();
        }
        return;
      }
      case 'eventual.op': {
        const valid = await this.#verifyOriginatorEnvelope(msg.envelope);
        if (!valid || this.#destroyed) return;
        const op = msg.envelope.payload;
        this.#applyEventualOp(op, {
          op: op.op,
          source: 'remote',
          consistency: 'eventual',
          fromUserId: msg.envelope.senderId,
          fromClientId,
          ...(op.item !== undefined ? { item: cloneValue(op.item) } : {}),
          ...(op.delta !== undefined ? { delta: op.delta } : {}),
          ...(op.value !== undefined ? { value: cloneValue(op.value) } : {}),
        });
        return;
      }
      case 'transient.op': {
        const op = msg.op;
        this.#applyTransientOp(op, {
          op: op.op,
          source: 'remote',
          consistency: 'transient',
          fromUserId: msg.fromUserId,
          fromClientId: msg.fromClientId || fromClientId,
          ...(op.item !== undefined ? { item: cloneValue(op.item) } : {}),
          ...(op.delta !== undefined ? { delta: op.delta } : {}),
          ...(op.value !== undefined ? { value: cloneValue(op.value) } : {}),
        });
        return;
      }
      case 'crdt.sync': {
        const changedPaths: string[][] = [];
        this.#mergeSerializedTree(this.#root, msg.tree, [], changedPaths);
        for (const p of changedPaths) {
          this.#notifyChange(
            p,
            {
              op: 'sync',
              source: 'remote',
              consistency: 'eventual',
              fromClientId,
            },
            false
          );
        }
        return;
      }
      case 'sync.snapshot_request': {
        const resp: SnapshotResponseWire = {
          kind: 'sync.snapshot_response',
          snapshot: this.exportSnapshot(),
        };
        this.#host.mesh.sendTo(fromClientId, 'ordered', resp);
        return;
      }
      case 'sync.snapshot_response': {
        if (this.#isReady) {
          this.#mergeSnapshot(msg.snapshot, 'snapshot');
        } else {
          this.#applySnapshot(msg.snapshot, 'snapshot');
          this.#markReady();
        }
        return;
      }
    }
  }

  #handlePeerReady(peer: PeerDirectoryEntry): void {
    const syncMsg: CrdtSyncWire = {
      kind: 'crdt.sync',
      tree: serializeTreeNode(this.#root),
    };
    this.#host.mesh.sendTo(peer.clientId, 'eventual', syncMsg);

    if (!this.#isReady && this.#host.persistenceMode === 'p2p_only') {
      const broadcasterId = this.#host.getBroadcasterClientId();
      if (broadcasterId && broadcasterId !== this.#host.localClientId) {
        const req: SnapshotRequestWire = { kind: 'sync.snapshot_request' };
        this.#host.mesh.sendTo(broadcasterId, 'ordered', req);
      }
    }
  }

  async #verifyOriginatorEnvelope<T>(
    envelope: SignedEnvelope<T>
  ): Promise<boolean> {
    if (!envelope || typeof envelope.senderId !== 'number' || !envelope.kid) {
      return false;
    }

    const cacheKey = `${envelope.senderId}:${envelope.kid}`;
    let publicKey = this.#publicKeyCache.get(cacheKey);
    if (!publicKey) {
      let keyRecord: UserPublicKey | undefined;
      if (envelope.senderId === this.#host.localUserId) {
        keyRecord = this.#host.localPublicKeys.find(
          (k) => k.kid === envelope.kid && k.revoked_at === null
        );
      }
      if (!keyRecord) {
        for (const entry of this.#host.mesh.getAllPeerEntries()) {
          if (entry.userId !== envelope.senderId) continue;
          const found = entry.publicKeys.find(
            (k) => k.kid === envelope.kid && k.revoked_at === null
          );
          if (found) {
            keyRecord = found;
            break;
          }
        }
      }
      if (!keyRecord) {
        return false;
      }
      publicKey = await importPublicKey(
        keyRecord.public_key_jwk,
        this.#host.crypto.subtle
      );
      this.#publicKeyCache.set(cacheKey, publicKey);
    }

    return verifyEnvelope(
      envelope,
      publicKey,
      envelope.senderId,
      this.#host.crypto.subtle
    );
  }

  // --- Notifications & Timers ---

  #notifyChange(
    changedPath: readonly string[],
    meta: StateChangeMeta,
    includeDescendants: boolean
  ): void {
    if (this.#listeners.size === 0) return;

    const notified = new Set<string>();
    // Notify the changed path and every ancestor (including root []).
    for (let len = changedPath.length; len >= 0; len--) {
      const prefixKey = encodePath(changedPath.slice(0, len));
      if (this.#listeners.has(prefixKey)) {
        notified.add(prefixKey);
      }
    }

    // If a subtree was replaced/deleted/hydrated, also notify listeners on descendants.
    if (includeDescendants) {
      for (const listenerKey of this.#listeners.keys()) {
        if (notified.has(listenerKey)) continue;
        const listenerPath = decodePath(listenerKey);
        if (isPrefixPath(changedPath, listenerPath)) {
          notified.add(listenerKey);
        }
      }
    }

    for (const key of notified) {
      const listeners = this.#listeners.get(key);
      if (!listeners || listeners.size === 0) continue;
      const listenerPath = decodePath(key);
      const node =
        listenerPath.length === 0
          ? this.#proxy
          : this.#createNodeProxy(listenerPath, 'eventual', false);
      const relativePath = isPrefixPath(listenerPath, changedPath)
        ? (changedPath.slice(listenerPath.length) as string[])
        : [];
      const change: StateChange = {
        ...meta,
        path: [...changedPath],
        relativePath,
      };
      for (const listener of Array.from(listeners)) {
        listener(node, change);
      }
    }
  }

  #markReady(): void {
    if (this.#isReady) return;
    this.#isReady = true;
    this.#syncSnapshotTimer();
    this.#resolveReady();
  }

  #syncSnapshotTimer(): void {
    this.#stopSnapshotTimer();
    if (
      this.#destroyed ||
      !this.#host.autoSnapshotTimer ||
      this.#host.persistenceMode !== 'persisted' ||
      this.#host.getBroadcasterClientId() !== this.#host.localClientId
    ) {
      return;
    }
    const intervalMs = this.#host.snapshotIntervalMs ?? 30_000;
    if (intervalMs <= 0) return;
    this.#snapshotTimerId = this.#host.clock.setInterval(() => {
      if (this.#eventsSinceSnapshot > 0) {
        void this.commitSnapshot();
      }
    }, intervalMs);
  }

  #stopSnapshotTimer(): void {
    if (this.#snapshotTimerId !== null) {
      this.#host.clock.clearInterval(this.#snapshotTimerId);
      this.#snapshotTimerId = null;
    }
  }

  #nextOpId(): string {
    return `${this.#host.localClientId}:${++this.#opCounter}`;
  }
}
