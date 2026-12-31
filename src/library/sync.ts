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
  SigningMode,
  UserPublicKey,
} from '../common/types.ts';
import type { MeshChannelName, PeerMesh } from './mesh.ts';

export type ConsistencyMode = 'ordered' | 'eventual' | 'transient';

export type RoomDisconnectErrorCode =
  | 'ROOM_DISCONNECTED'
  | 'ROOM_LEFT'
  | 'ROOM_DESTROYED';

/**
 * Thrown when a pending or newly submitted `ordered` or `eventual` state
 * mutation cannot complete because the room disconnected, closed, or was left.
 */
export class RoomDisconnectedError extends Error {
  readonly code: RoomDisconnectErrorCode;

  constructor(
    message: string,
    code: RoomDisconnectErrorCode = 'ROOM_DISCONNECTED'
  ) {
    super(message);
    this.name = 'RoomDisconnectedError';
    this.code = code;
  }
}

export type StateConflictErrorCode =
  | 'VERSION_CONFLICT'
  | 'ANCESTOR_MODIFIED'
  | 'ORDERED_SUPERSEDED'
  | 'STATE_DIVERGED';

/**
 * Thrown when an `ordered` or `eventual` state mutation is rejected because
 * the underlying target or ancestor state changed before the write could apply
 * (e.g. `{ ifUnmodified: true }` mismatch, parent object replaced/deleted,
 * newer ordered write superseded an eventual op, or split-brain divergence).
 */
export class StateConflictError extends Error {
  readonly code: StateConflictErrorCode;

  constructor(
    message: string,
    code: StateConflictErrorCode = 'VERSION_CONFLICT'
  ) {
    super(message);
    this.name = 'StateConflictError';
    this.code = code;
  }
}

export interface MutationOptions {
  consistency?: ConsistencyMode;
  /**
   * When `true` (supported in `ordered` mode only), the broadcaster rejects the
   * mutation if the target node was modified since the version observed by this
   * client at call time.
   */
  ifUnmodified?: boolean;
}

export interface AddMutationOptions extends MutationOptions {
  /** Optional inclusive lower clamp (supported in `ordered` mode only). */
  min?: number;
  /** Optional inclusive upper clamp (supported in `ordered` mode only). */
  max?: number;
}

export interface VersionStamp {
  seq: number;
  hlc: HlcTimestamp;
}

export interface ExpectedNodeVersion {
  orderedSeq: number;
  maxOrderedSeq: number;
  lastModStamp: VersionStamp | null;
}

export type StateOpKind =
  | 'set'
  | 'delete'
  | 'add'
  | 'setMax'
  | 'setMin'
  | 'toggle'
  | 'push'
  | 'list.insert'
  | 'list.remove'
  | 'list.setItem'
  | 'list.move'
  | 'list.pop'
  | 'list.shift'
  | 'set.add'
  | 'set.remove'
  | 'set.clear'
  | 'batch';

export type StateChangeOp = StateOpKind | 'patch' | 'transaction' | 'snapshot' | 'sync';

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

export interface BoundRecord {
  value: number;
  stamp: VersionStamp;
}

export interface ListPositionRecord {
  posId: string;
  itemId: string;
  afterPosId: string | null;
  atTail?: boolean;
  insertStamp: VersionStamp;
}

export interface ListItemMeta {
  value: unknown;
  valueStamp: VersionStamp;
  activePosId: string;
  moveStamp: VersionStamp;
  deleted?: boolean;
  deleteStamp?: VersionStamp;
}

export interface SetEntryRecord {
  value: unknown;
  tags: Record<string, VersionStamp>;
}

/** Legacy list push format kept for deserializing older snapshots cleanly. */
export interface PushOpRecord {
  item: unknown;
  stamp: VersionStamp;
  ordered: boolean;
}

export interface SerializedTreeNode {
  orderedSeq: number;
  writeStamp: VersionStamp | null;
  parentStamp?: VersionStamp | null;
  lastModStamp?: VersionStamp | null;
  kind: 'empty' | 'deleted' | 'object' | 'primitive' | 'list' | 'set';
  children?: Record<string, SerializedTreeNode>;
  baseValue?: unknown;
  adds?: Record<string, AddOpRecord>;
  boundMax?: BoundRecord;
  boundMin?: BoundRecord;
  positions?: Record<string, ListPositionRecord>;
  itemMeta?: Record<string, ListItemMeta>;
  /** Legacy fields (migrated transparently on deserialize). */
  baseItems?: unknown[];
  pushes?: Record<string, PushOpRecord>;
  setEntries?: Record<string, SetEntryRecord>;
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
  parentStamp?: VersionStamp | null;
  lastModStamp: VersionStamp | null;
  kind: 'empty' | 'deleted' | 'object' | 'primitive' | 'list' | 'set';
  children?: Map<string, StateTreeNode>;
  baseValue?: unknown;
  adds?: Record<string, AddOpRecord>;
  boundMax?: BoundRecord;
  boundMin?: BoundRecord;
  positions?: Record<string, ListPositionRecord>;
  itemMeta?: Record<string, ListItemMeta>;
  setEntries?: Record<string, SetEntryRecord>;
  transient?: TransientOverlay;
}

interface EncodedSetWireValue {
  __lobbySet: unknown[];
}

export interface StateOpPayload {
  opId: string;
  op: StateOpKind;
  path: string[];
  value?: unknown;
  item?: unknown;
  delta?: number;
  min?: number;
  max?: number;
  itemId?: string;
  afterItemId?: string | null;
  afterPosId?: string | null;
  atTail?: boolean;
  observedTags?: string[];
  observedByKey?: Record<string, string[]>;
  ops?: StateOpPayload[];
  expectedVersion?: ExpectedNodeVersion;
  /**
   * Max `writeStamp` observed across strict ancestors of `path` at call time
   * (`null` if no ancestor had an explicit write stamp). Used to prevent stale
   * child mutations from applying onto a concurrently replaced/deleted parent.
   */
  parentStamp?: VersionStamp | null;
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
  code?: StateConflictErrorCode;
}

interface OrderedAlreadyCommittedWire {
  kind: 'ordered.already_committed';
  opId: string;
  seq: number;
  persistedSeq: number;
}

interface EventualOpWire {
  kind: 'eventual.op';
  envelope: SignedEnvelope<StateOpPayload>;
  evSeq?: number;
  minPendingEvSeq?: number;
}

interface EventualAckRejection {
  opId: string;
  status: 'conflict' | 'type_error' | 'rejected';
  reason?: string;
  code?: StateConflictErrorCode;
}

interface EventualAckWire {
  kind: 'eventual.ack';
  upToSeq: number;
  rejected?: EventualAckRejection[];
  lastSeq?: number;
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

interface HandoffSnapshotWire {
  kind: 'sync.handoff_snapshot';
  epoch: number;
  snapshot: SerializedSharedState;
}

type SyncWireMessage =
  | OrderedEventWire
  | OrderedProposeWire
  | OrderedPersistedWire
  | OrderedRejectedWire
  | OrderedAlreadyCommittedWire
  | EventualOpWire
  | EventualAckWire
  | TransientOpWire
  | CrdtSyncWire
  | SnapshotRequestWire
  | SnapshotResponseWire
  | HandoffSnapshotWire;

interface PendingOrderedConfirmation {
  opId: string;
  envelope: SignedEnvelope<StateOpPayload>;
  appliedSeq: number | null;
  appliedResult: unknown;
  sentAt: number;
  resolve: (value?: unknown) => void;
  reject: (err: Error) => void;
}

interface PendingEventualConfirmation {
  opId: string;
  evSeq: number;
  wire: EventualOpWire;
  needsBroadcast: boolean;
  sentAt: number;
  resolve: () => void;
  reject: (err: Error) => void;
}

interface SenderEventualAckState {
  contiguousSeq: number;
  lastSentUpToSeq: number;
  completedAhead: Set<number>;
  pendingRejections: EventualAckRejection[];
  flushScheduled: boolean;
  flushTimerId: number | null;
}

interface ValidationFailure {
  kind: 'conflict' | 'type';
  code?: StateConflictErrorCode;
  message: string;
}

export interface SharedStateHost {
  roomId: number;
  persistenceMode: PersistenceMode;
  /** Per-message signing policy enforced for this room (`'all' | 'ordered' | 'none'`, default `'all'`). */
  signingMode?: SigningMode;
  localClientId: string;
  localUserId: number;
  localKid: string;
  localPrivateKey: CryptoKey;
  localPublicKeys: UserPublicKey[];
  getKnownUserPublicKeys?: (userId: number) => readonly UserPublicKey[];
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
  isServerWsConnected?: () => boolean;
  onPersistenceDesync?: () => void;
  /**
   * Called when one or more pending ordered/eventual confirmations remain
   * unacknowledged past `confirmationStallTimeoutMs` while supposedly connected,
   * allowing the room layer to tear down a stalled half-open link or trigger
   * broadcaster recovery/failover without spamming the same reliable channel.
   */
  onBroadcasterStalled?: (broadcasterClientId: string | null) => void;
  confirmationStallTimeoutMs?: number;
  eventualAckCoalesceMs?: number;
  maxUnpersistedEvents?: number;
  maxFutureEventualOps?: number;
  snapshotIntervalMs?: number;
  snapshotEventThreshold?: number;
  autoSnapshotTimer?: boolean;
}

type ReservedStateKeys =
  | 'get'
  | 'set'
  | 'patch'
  | 'push'
  | 'unshift'
  | 'insertAfter'
  | 'insertBefore'
  | 'insertAt'
  | 'remove'
  | 'removeAt'
  | 'setItem'
  | 'setAt'
  | 'moveAfter'
  | 'moveAt'
  | 'pop'
  | 'shift'
  | 'clear'
  | 'has'
  | 'add'
  | 'setMax'
  | 'setMin'
  | 'toggle'
  | 'delete'
  | 'transaction'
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

type ListElem<T> = T extends readonly (infer U)[] ? U : unknown;
type SetOrListElem<T> = T extends Set<infer S>
  ? S
  : T extends readonly (infer U)[]
    ? U
    : unknown;

export type StateNodeMethods<T> = {
  get(): T;
  set(value: T, options?: MutationOptions): Promise<void>;
  patch(partial: unknown, options?: MutationOptions): Promise<void>;
  push(item: ListElem<T>, options?: MutationOptions): Promise<void>;
  unshift(item: ListElem<T>, options?: MutationOptions): Promise<void>;
  insertAfter(
    anchorItem: ListElem<T> | null,
    item: ListElem<T>,
    options?: MutationOptions
  ): Promise<void>;
  insertBefore(
    anchorItem: ListElem<T> | null,
    item: ListElem<T>,
    options?: MutationOptions
  ): Promise<void>;
  insertAt(
    index: number,
    item: ListElem<T>,
    options?: MutationOptions
  ): Promise<void>;
  remove(item: SetOrListElem<T>, options?: MutationOptions): Promise<void>;
  removeAt(index: number, options?: MutationOptions): Promise<void>;
  setItem(
    item: ListElem<T>,
    nextValue: ListElem<T>,
    options?: MutationOptions
  ): Promise<void>;
  setAt(
    index: number,
    nextValue: ListElem<T>,
    options?: MutationOptions
  ): Promise<void>;
  moveAfter(
    item: ListElem<T>,
    anchorItem: ListElem<T> | null,
    options?: MutationOptions
  ): Promise<void>;
  moveAt(
    fromIndex: number,
    toIndex: number,
    options?: MutationOptions
  ): Promise<void>;
  pop(options?: MutationOptions): Promise<ListElem<T> | undefined>;
  shift(options?: MutationOptions): Promise<ListElem<T> | undefined>;
  clear(options?: MutationOptions): Promise<void>;
  has(item: SetOrListElem<T>): boolean;
  add(
    deltaOrItem: T extends Set<infer S> ? S : number,
    options?: AddMutationOptions
  ): Promise<void>;
  setMax(value: number, options?: MutationOptions): Promise<void>;
  setMin(value: number, options?: MutationOptions): Promise<void>;
  toggle(options?: MutationOptions): Promise<void>;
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
    : T extends Set<unknown>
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
  readonly ordered: SharedStateRoot<T>;
  readonly eventual: SharedStateRoot<T>;
  readonly transient: SharedStateRoot<T>;
  transaction(fn: (tx: StateNode<T>) => void): Promise<void>;
  flush(): Promise<void>;
  setDefaults(defaults: Record<string, unknown>): void;
  commitSnapshot(): Promise<void>;
  exportSnapshot(): SerializedSharedState;
  destroy(): void;
};

const ZERO_STAMP: VersionStamp = {
  seq: 0,
  hlc: { physical: 0, counter: 0, peerId: '' },
};

export function compareVersion(a: VersionStamp, b: VersionStamp): number {
  if (a.seq !== b.seq) {
    return a.seq - b.seq;
  }
  return compareHlc(a.hlc, b.hlc);
}

function maxStamp(
  a: VersionStamp | null | undefined,
  b: VersionStamp | null | undefined
): VersionStamp | null {
  if (!a) return b ? { seq: b.seq, hlc: { ...b.hlc } } : null;
  if (!b) return { seq: a.seq, hlc: { ...a.hlc } };
  const winner = compareVersion(a, b) >= 0 ? a : b;
  return { seq: winner.seq, hlc: { ...winner.hlc } };
}

function stampsEqual(
  a: VersionStamp | null | undefined,
  b: VersionStamp | null | undefined
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return compareVersion(a, b) === 0;
}

function cloneStamp(
  stamp: VersionStamp | null | undefined
): VersionStamp | null {
  if (!stamp) return null;
  return { seq: stamp.seq, hlc: { ...stamp.hlc } };
}

/**
 * Returns true if `node` (an existing child/descendant) was written against an
 * ancestor version at least as new as `ancestorStamp`, so an out-of-order
 * ancestor object replacement at `ancestorStamp` may preserve it.
 */
function isNodeCompatibleWithAncestorStamp(
  node: StateTreeNode,
  ancestorStamp: VersionStamp
): boolean {
  if (node.parentStamp === undefined) {
    // Legacy nodes without parentStamp fall back to comparing writeStamp/lastModStamp.
    return true;
  }
  return (
    node.parentStamp !== null &&
    compareVersion(node.parentStamp, ancestorStamp) >= 0
  );
}

/**
 * Prunes any child/descendant nodes that predate or targeted an older parent
 * version than `ancestorStamp`, returning true if anything in `node` should
 * survive an object replacement at `ancestorStamp`.
 */
function pruneIncompatibleSubtree(
  node: StateTreeNode,
  ancestorStamp: VersionStamp
): boolean {
  const hasNewerDirectWrite =
    node.writeStamp !== null &&
    compareVersion(node.writeStamp, ancestorStamp) > 0 &&
    isNodeCompatibleWithAncestorStamp(node, ancestorStamp);
  if (hasNewerDirectWrite) {
    return true;
  }
  if (
    node.kind === 'object' &&
    node.children &&
    node.lastModStamp !== null &&
    compareVersion(node.lastModStamp, ancestorStamp) > 0
  ) {
    let anyKept = false;
    for (const [k, child] of Array.from(node.children.entries())) {
      if (pruneIncompatibleSubtree(child, ancestorStamp)) {
        anyKept = true;
      } else {
        node.children.delete(k);
      }
    }
    if (anyKept) {
      recomputeNodeTracking(node);
      return true;
    }
  }
  return false;
}

function isSet(value: unknown): value is Set<unknown> {
  return (
    value instanceof Set ||
    Object.prototype.toString.call(value) === '[object Set]'
  );
}

function isMap(value: unknown): value is Map<unknown, unknown> {
  return (
    value instanceof Map ||
    Object.prototype.toString.call(value) === '[object Map]'
  );
}

function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (isSet(value)) {
    const out = new Set<unknown>();
    for (const entry of value) {
      out.add(cloneValue(entry));
    }
    return out as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneValue(item)) as unknown as T;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = cloneValue(v);
    }
    return out as unknown as T;
  }
  return structuredClone(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    isSet(value) ||
    isMap(value)
  ) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) {
    return true;
  }
  // Support plain objects created across realms (e.g. structuredClone / Jest VM / iframes).
  return Object.getPrototypeOf(proto) === null;
}

function isEncodedSetWire(value: unknown): value is EncodedSetWireValue {
  return (
    isPlainObject(value) &&
    Object.keys(value).length === 1 &&
    Array.isArray(value.__lobbySet)
  );
}

function encodeWireValue(value: unknown): unknown {
  if (isSet(value)) {
    return {
      __lobbySet: Array.from(value, (entry) => encodeWireValue(entry)),
    } satisfies EncodedSetWireValue;
  }
  if (Array.isArray(value)) {
    return value.map((item) => encodeWireValue(item));
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = encodeWireValue(v);
      }
    }
    return out;
  }
  return cloneValue(value);
}

function decodeWireValue(value: unknown): unknown {
  if (isEncodedSetWire(value)) {
    return new Set(value.__lobbySet.map((entry) => decodeWireValue(entry)));
  }
  if (Array.isArray(value)) {
    return value.map((item) => decodeWireValue(item));
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = decodeWireValue(v);
    }
    return out;
  }
  return cloneValue(value);
}

function canonicalKey(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'number') {
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (isSet(value)) {
    const items = Array.from(value, (v) => canonicalKey(v)).sort();
    return `Set[${items.join(',')}]`;
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalKey(v)).join(',')}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalKey(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (isSet(a) && isSet(b)) {
    if (a.size !== b.size) return false;
    const keysA = new Set(Array.from(a, (v) => canonicalKey(v)));
    for (const v of b) {
      if (!keysA.has(canonicalKey(v))) return false;
    }
    return true;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
    const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!(k in b) || !deepEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

function isNumericIndexPatch(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  if (keys.length === 0) return false;
  return keys.every((k) => /^(0|[1-9]\d*)$/.test(k));
}

/**
 * Generates a minimal recursive patch transforming `prev` into `next` for use
 * with `node.patch(patch)`.
 *
 * - Removed keys in plain objects are represented with value `undefined`.
 * - Unchanged keys/subtrees are omitted.
 * - Same-length arrays with index edits emit a sparse numeric-index patch
 *   (`{ 1: newVal }`); arrays whose length changed preserve object references
 *   so `node.patch(...)` can diff surviving elements by their internal IDs.
 * - Returns `undefined` if `prev` and `next` are deeply equal.
 */
export function createPatch(prev: unknown, next: unknown): unknown {
  if (deepEqual(prev, next)) {
    return undefined;
  }
  if (isPlainObject(prev) && isPlainObject(next)) {
    const out: Record<string, unknown> = {};
    let changed = false;
    for (const k of Object.keys(prev)) {
      if (prev[k] === undefined) continue;
      if (!(k in next) || next[k] === undefined) {
        out[k] = undefined;
        changed = true;
      }
    }
    for (const k of Object.keys(next)) {
      const nextVal = next[k];
      if (nextVal === undefined) continue;
      if (!(k in prev) || prev[k] === undefined) {
        out[k] = nextVal;
        changed = true;
      } else {
        const sub = createPatch(prev[k], nextVal);
        if (sub !== undefined || !deepEqual(prev[k], nextVal)) {
          out[k] = sub;
          changed = true;
        }
      }
    }
    return changed ? out : undefined;
  }
  if (Array.isArray(prev) && Array.isArray(next)) {
    if (prev.length === next.length) {
      const sparse: Record<string, unknown> = {};
      let changed = false;
      for (let i = 0; i < next.length; i++) {
        if (!deepEqual(prev[i], next[i])) {
          sparse[String(i)] = next[i];
          changed = true;
        }
      }
      return changed ? sparse : undefined;
    }
    // Preserve original object references in `next` so `node.patch()` can match
    // surviving items via the internal WeakMap element IDs.
    return next.slice();
  }
  return next;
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
    lastModStamp: null,
    kind: 'empty',
  };
}

function clearNodePayload(node: StateTreeNode): void {
  delete node.children;
  delete node.baseValue;
  delete node.adds;
  delete node.boundMax;
  delete node.boundMin;
  delete node.positions;
  delete node.itemMeta;
  delete node.setEntries;
}

function recomputeNodeTracking(node: StateTreeNode): void {
  let maxSeq = node.orderedSeq;
  let modStamp = maxStamp(node.writeStamp, node.lastModStamp);
  if (node.children) {
    for (const child of node.children.values()) {
      if (child.maxOrderedSeq > maxSeq) {
        maxSeq = child.maxOrderedSeq;
      }
      modStamp = maxStamp(modStamp, child.lastModStamp);
    }
  }
  node.maxOrderedSeq = maxSeq;
  node.lastModStamp = modStamp;
}

function buildListFromArray(
  items: unknown[],
  prefixId: string,
  stamp: VersionStamp
): {
  positions: Record<string, ListPositionRecord>;
  itemMeta: Record<string, ListItemMeta>;
} {
  const positions: Record<string, ListPositionRecord> = {};
  const itemMeta: Record<string, ListItemMeta> = {};
  let prevPosId: string | null = null;
  for (let i = 0; i < items.length; i++) {
    const id = `${prefixId}:${i}`;
    positions[id] = {
      posId: id,
      itemId: id,
      afterPosId: prevPosId,
      atTail: true,
      insertStamp: { seq: stamp.seq, hlc: { ...stamp.hlc } },
    };
    itemMeta[id] = {
      value: cloneValue(items[i]),
      valueStamp: { seq: stamp.seq, hlc: { ...stamp.hlc } },
      activePosId: id,
      moveStamp: { seq: stamp.seq, hlc: { ...stamp.hlc } },
    };
    prevPosId = id;
  }
  return { positions, itemMeta };
}

function buildSetEntriesFromIterable(
  items: Iterable<unknown>,
  prefixTag: string,
  stamp: VersionStamp
): Record<string, SetEntryRecord> {
  const entries: Record<string, SetEntryRecord> = {};
  let idx = 0;
  for (const val of items) {
    const decoded = decodeWireValue(val);
    const key = canonicalKey(decoded);
    if (!entries[key]) {
      entries[key] = {
        value: cloneValue(decoded),
        tags: {},
      };
    }
    entries[key].tags[`${prefixTag}:${idx++}`] = {
      seq: stamp.seq,
      hlc: { ...stamp.hlc },
    };
  }
  return entries;
}

function materializeListRecords(
  positions: Record<string, ListPositionRecord>,
  itemMeta: Record<string, ListItemMeta>
): Array<{ itemId: string; posId: string; value: unknown }> {
  const childrenByAfter = new Map<string | null, ListPositionRecord[]>();
  const allPos = Object.values(positions);

  for (const pos of allPos) {
    const parentKey =
      pos.afterPosId !== null && pos.afterPosId in positions
        ? pos.afterPosId
        : null;
    let bucket = childrenByAfter.get(parentKey);
    if (!bucket) {
      bucket = [];
      childrenByAfter.set(parentKey, bucket);
    }
    bucket.push(pos);
  }

  for (const bucket of childrenByAfter.values()) {
    bucket.sort((a, b) => {
      const aTail = Boolean(a.atTail);
      const bTail = Boolean(b.atTail);
      if (aTail !== bTail) {
        // Explicit head/middle inserts come before tail appends anchored to the same node.
        return aTail ? 1 : -1;
      }
      if (aTail) {
        // Tail appends sort oldest-first so sequential/concurrent pushes preserve chronological order.
        const cmp = compareVersion(a.insertStamp, b.insertStamp);
        if (cmp !== 0) return cmp;
        return a.posId < b.posId ? -1 : a.posId > b.posId ? 1 : 0;
      }
      // Head/middle inserts sort newest-first (classic RGA) so unshift/insertAfter place newer items directly after anchor.
      const cmp = compareVersion(b.insertStamp, a.insertStamp);
      if (cmp !== 0) return cmp;
      return b.posId < a.posId ? -1 : b.posId > a.posId ? 1 : 0;
    });
  }

  const result: Array<{ itemId: string; posId: string; value: unknown }> = [];
  const visited = new Set<string>();

  const dfs = (afterKey: string | null) => {
    const children = childrenByAfter.get(afterKey);
    if (!children) return;
    for (const pos of children) {
      if (visited.has(pos.posId)) continue;
      visited.add(pos.posId);
      const meta = itemMeta[pos.itemId];
      if (meta && !meta.deleted && meta.activePosId === pos.posId) {
        result.push({
          itemId: pos.itemId,
          posId: pos.posId,
          value: meta.value,
        });
      }
      dfs(pos.posId);
    }
  };

  dfs(null);
  return result;
}

function serializeTreeNode(node: StateTreeNode): SerializedTreeNode {
  const out: SerializedTreeNode = {
    orderedSeq: node.orderedSeq,
    writeStamp: node.writeStamp
      ? { seq: node.writeStamp.seq, hlc: { ...node.writeStamp.hlc } }
      : null,
    ...(node.parentStamp !== undefined
      ? { parentStamp: cloneStamp(node.parentStamp) }
      : {}),
    ...(node.lastModStamp
      ? {
          lastModStamp: {
            seq: node.lastModStamp.seq,
            hlc: { ...node.lastModStamp.hlc },
          },
        }
      : {}),
    kind: node.kind,
  };
  if (node.kind === 'object' && node.children) {
    const children: Record<string, SerializedTreeNode> = {};
    for (const [key, child] of node.children) {
      if (
        child.kind === 'empty' &&
        child.orderedSeq === 0 &&
        child.maxOrderedSeq === 0 &&
        child.writeStamp === null &&
        child.lastModStamp === null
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
    if (node.boundMax) {
      out.boundMax = cloneValue(node.boundMax);
    }
    if (node.boundMin) {
      out.boundMin = cloneValue(node.boundMin);
    }
  } else if (node.kind === 'list') {
    out.positions = cloneValue(node.positions ?? {});
    out.itemMeta = cloneValue(node.itemMeta ?? {});
  } else if (node.kind === 'set') {
    out.setEntries = cloneValue(node.setEntries ?? {});
  }
  return out;
}

function deserializeTreeNode(raw: SerializedTreeNode): StateTreeNode {
  const writeStamp = raw.writeStamp
    ? { seq: raw.writeStamp.seq, hlc: { ...raw.writeStamp.hlc } }
    : null;
  const lastModStamp = raw.lastModStamp
    ? { seq: raw.lastModStamp.seq, hlc: { ...raw.lastModStamp.hlc } }
    : writeStamp
      ? { seq: writeStamp.seq, hlc: { ...writeStamp.hlc } }
      : null;
  const node: StateTreeNode = {
    orderedSeq: raw.orderedSeq || 0,
    maxOrderedSeq: raw.orderedSeq || 0,
    writeStamp,
    ...(raw.parentStamp !== undefined
      ? { parentStamp: cloneStamp(raw.parentStamp) }
      : {}),
    lastModStamp,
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
    if (raw.boundMax) {
      node.boundMax = cloneValue(raw.boundMax);
    }
    if (raw.boundMin) {
      node.boundMin = cloneValue(raw.boundMin);
    }
  } else if (raw.kind === 'list') {
    if (raw.positions && raw.itemMeta) {
      node.positions = cloneValue(raw.positions);
      node.itemMeta = cloneValue(raw.itemMeta);
    } else {
      // Transparent migration from legacy { baseItems, pushes } snapshots.
      const baseStamp = writeStamp ?? ZERO_STAMP;
      const { positions, itemMeta } = buildListFromArray(
        raw.baseItems ?? [],
        'legacy',
        baseStamp
      );
      let tailPosId: string | null =
        (raw.baseItems ?? []).length > 0
          ? `legacy:${(raw.baseItems ?? []).length - 1}`
          : null;
      if (raw.pushes) {
        const sortedPushes = Object.entries(raw.pushes).sort(
          ([idA, a], [idB, b]) => {
            const cmp = compareVersion(a.stamp, b.stamp);
            if (cmp !== 0) return cmp;
            return idA < idB ? -1 : idA > idB ? 1 : 0;
          }
        );
        for (const [pushId, rec] of sortedPushes) {
          positions[pushId] = {
            posId: pushId,
            itemId: pushId,
            afterPosId: tailPosId,
            atTail: true,
            insertStamp: cloneValue(rec.stamp),
          };
          itemMeta[pushId] = {
            value: cloneValue(rec.item),
            valueStamp: cloneValue(rec.stamp),
            activePosId: pushId,
            moveStamp: cloneValue(rec.stamp),
          };
          tailPosId = pushId;
        }
      }
      node.positions = positions;
      node.itemMeta = itemMeta;
    }
  } else if (raw.kind === 'set') {
    node.setEntries = cloneValue(raw.setEntries ?? {});
  }
  recomputeNodeTracking(node);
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
      orderedSeqCutoff !== undefined &&
      node.transient.stamp.seq < orderedSeqCutoff;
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

const MAX_FUTURE_EVENTUAL_OPS = 2_000;
const MAX_FUTURE_TRANSIENT_OPS = 500;
const FUTURE_OP_STALL_TIMEOUT_MS = 1_000;
const DEFAULT_CONFIRMATION_STALL_TIMEOUT_MS = 4_000;
const DEFAULT_EVENTUAL_ACK_COALESCE_MS = 16;
const MAX_PROCESSED_EVENTUAL_ACKS = 2_000;

interface FutureTransientBucket {
  latestByPath: Map<string, { op: StateOpPayload; meta: StateChangeMeta }>;
  ordered: Array<{ op: StateOpPayload; meta: StateChangeMeta }>;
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
  #unpersistedEvents: Map<number, OrderedEventWire> = new Map();
  #recentOrderedSeqHistory: Map<number, { epoch: number; opId: string }> =
    new Map();
  #highestSeenEpoch: number = 0;
  #transferTargetClientId: string | null = null;
  #awaitingHandoffSeq: number | null = null;
  #handoffWaitTimerId: number | null = null;
  #deferredTransferProposals: Array<{
    envelope: SignedEnvelope<StateOpPayload>;
    proposerClientId: string;
  }> = [];
  #awaitingAuthoritativeSnapshot: boolean = false;
  #authoritativeSnapshotSourceClientId: string | null = null;
  #postSnapshotOrderedEvents: Array<{
    event: OrderedEventWire;
    fromClientId: string;
  }> = [];
  #futureEpochOrderedEvents: Array<{
    event: OrderedEventWire;
    fromClientId: string;
  }> = [];
  #unpersistedOverflowed: boolean = false;
  #maxUnpersistedEvents: number = 500;
  #maxFutureEventualOps: number = MAX_FUTURE_EVENTUAL_OPS;
  #persistenceBlocked: boolean = false;
  #flushScheduled: boolean = false;
  #appliedEventualOps: Set<string> = new Set();
  #futureEventualOps: Map<
    number,
    Array<{
      op: StateOpPayload;
      meta: StateChangeMeta;
      evSeq?: number;
      minPendingEvSeq?: number;
    }>
  > = new Map();
  #futureEventualOpIds: Set<string> = new Set();
  #futureEventualOpCount: number = 0;
  #overflowedEventualPeers: Map<string, number> = new Map();
  #futureTransientOps: Map<number, FutureTransientBucket> = new Map();
  #futureTransientOpCount: number = 0;
  #futureOpStallTimerId: number | null = null;
  #futureOpFallbackPeerId: string | null = null;
  #pendingConfirmations: Map<string, PendingOrderedConfirmation> = new Map();
  #pendingEventualConfirmations: Map<string, PendingEventualConfirmation> =
    new Map();
  #eventualSeqCounter: number = 0;
  #senderEventualAckStates: Map<string, SenderEventualAckState> = new Map();
  #processedEventualAcks: Map<
    string,
    {
      status: 'ok' | EventualAckRejection['status'];
      reason?: string;
      code?: StateConflictErrorCode;
    }
  > = new Map();
  #confirmationStallTimeoutMs: number = DEFAULT_CONFIRMATION_STALL_TIMEOUT_MS;
  #eventualAckCoalesceMs: number = DEFAULT_EVENTUAL_ACK_COALESCE_MS;
  #confirmationWatchdogTimerId: number | null = null;
  #lastStallEscalationAt: number = -Infinity;
  #reconnecting: boolean = false;
  #disconnected: boolean = false;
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
  #listItemIds: WeakMap<object, string> = new WeakMap();
  #activeTransactionOps: StateOpPayload[] | null = null;

  constructor(
    host: SharedStateHost,
    initialServerHydration?: {
      snapshot: RoomEventRecord | null;
      events: RoomEventRecord[];
    },
    defaults?: Record<string, unknown>
  ) {
    this.#host = host;
    this.#highestSeenEpoch = Math.max(0, host.getEpoch());
    this.#maxUnpersistedEvents = Math.max(1, host.maxUnpersistedEvents ?? 500);
    this.#maxFutureEventualOps = Math.max(
      1,
      host.maxFutureEventualOps ?? MAX_FUTURE_EVENTUAL_OPS
    );
    this.#confirmationStallTimeoutMs =
      host.confirmationStallTimeoutMs === undefined
        ? DEFAULT_CONFIRMATION_STALL_TIMEOUT_MS
        : Math.max(0, host.confirmationStallTimeoutMs);
    this.#eventualAckCoalesceMs =
      host.eventualAckCoalesceMs === undefined
        ? DEFAULT_EVENTUAL_ACK_COALESCE_MS
        : Math.max(0, host.eventualAckCoalesceMs);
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
      }),
      host.mesh.onPeerLeft((leftClientId) => {
        this.#clearSenderEventualAckState(leftClientId);
      })
    );

    if (host.persistenceMode === 'persisted') {
      if (initialServerHydration) {
        this.#hydrateFromServerRecords(
          initialServerHydration.snapshot,
          initialServerHydration.events
        );
      }
      // If broadcasterClientId is null (server is waiting in a post-restart
      // grace period for the previous broadcaster), wait for broadcaster
      // assignment and snapshot catch-up before marking ready.
      if (host.getBroadcasterClientId() !== null) {
        this.#markReady();
      }
    } else {
      const broadcasterId = host.getBroadcasterClientId();
      if (broadcasterId === host.localClientId) {
        this.#markReady();
      } else if (broadcasterId) {
        const req: SnapshotRequestWire = { kind: 'sync.snapshot_request' };
        host.mesh.sendTo(broadcasterId, 'ordered', req);
      }
      // If broadcasterId is null (server waiting in restart grace period for
      // the previous broadcaster), stay unready until onBroadcasterChanged().
    }

    // Sync CRDT state to any peers already ready (e.g. via eager WS relay).
    for (const readyPeerId of host.mesh.getReadyPeerIds()) {
      const syncMsg: CrdtSyncWire = {
        kind: 'crdt.sync',
        tree: serializeTreeNode(this.#root),
      };
      host.mesh.sendTo(readyPeerId, 'eventual', syncMsg);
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

  #getCommittedListEntries(
    path: readonly string[]
  ): Array<{ itemId: string; posId: string; value: unknown }> {
    const resolved = this.#findNode(path);
    const node = resolved && !resolved.ancestorTransient ? resolved.node : null;
    if (node && node.kind === 'list') {
      return materializeListRecords(node.positions ?? {}, node.itemMeta ?? {});
    }
    if (node && node.kind !== 'empty') {
      return [];
    }
    const defaultVal = readDefaultAt(this.#defaults, path);
    if (Array.isArray(defaultVal)) {
      return defaultVal.map((value, idx) => ({
        itemId: `default:${idx}`,
        posId: `default:${idx}`,
        value,
      }));
    }
    return [];
  }

  #getCommittedSetEntries(
    path: readonly string[]
  ): Record<string, SetEntryRecord> {
    const resolved = this.#findNode(path);
    const node = resolved && !resolved.ancestorTransient ? resolved.node : null;
    if (node && node.kind === 'set') {
      return node.setEntries ?? {};
    }
    if (node && node.kind !== 'empty') {
      return {};
    }
    const defaultVal = readDefaultAt(this.#defaults, path);
    if (isSet(defaultVal)) {
      return buildSetEntriesFromIterable(defaultVal, 'default', ZERO_STAMP);
    }
    return {};
  }

  #isSetNode(path: readonly string[]): boolean {
    const current = this.#getCommittedValue(path);
    return isSet(current);
  }

  #captureExpectedVersion(path: readonly string[]): ExpectedNodeVersion {
    const { effectiveOrderedSeq, effectiveLastModStamp, existingNode } =
      this.#inspectAncestors(path);
    return {
      orderedSeq: effectiveOrderedSeq,
      maxOrderedSeq: existingNode
        ? Math.max(effectiveOrderedSeq, existingNode.maxOrderedSeq)
        : effectiveOrderedSeq,
      lastModStamp: effectiveLastModStamp
        ? {
            seq: effectiveLastModStamp.seq,
            hlc: { ...effectiveLastModStamp.hlc },
          }
        : null,
    };
  }

  #checkExpectedVersion(
    path: readonly string[],
    expected: ExpectedNodeVersion
  ): string | null {
    const current = this.#captureExpectedVersion(path);
    if (
      current.orderedSeq !== expected.orderedSeq ||
      current.maxOrderedSeq !== expected.maxOrderedSeq ||
      !stampsEqual(current.lastModStamp, expected.lastModStamp)
    ) {
      return `Conflict: node at path "${path.join('.')}" was modified`;
    }
    return null;
  }

  #registerItemId(item: unknown, itemId: string): void {
    if (typeof item === 'object' && item !== null) {
      this.#listItemIds.set(item, itemId);
    }
  }

  #resolveListItemId(
    path: readonly string[],
    item: unknown
  ): { itemId: string; posId: string | null } | null {
    const entries = this.#getCommittedListEntries(path);
    if (typeof item === 'object' && item !== null) {
      const trackedId = this.#listItemIds.get(item);
      if (trackedId) {
        const liveMatch = entries.find((e) => e.itemId === trackedId);
        if (liveMatch) {
          return { itemId: liveMatch.itemId, posId: liveMatch.posId };
        }
        // Item may have been concurrently deleted/tombstoned: keep anchor ID valid for insertAfter!
        const resolved = this.#findNode(path);
        const node = resolved?.node;
        if (node?.kind === 'list' && node.itemMeta && trackedId in node.itemMeta) {
          return {
            itemId: trackedId,
            posId: node.itemMeta[trackedId].activePosId,
          };
        }
        return { itemId: trackedId, posId: trackedId };
      }
    }
    const found = entries.find((e) => deepEqual(e.value, item));
    if (found) {
      return { itemId: found.itemId, posId: found.posId };
    }
    return null;
  }

  #validateOp(op: StateOpPayload, includeTransient: boolean): string | null {
    if (op.expectedVersion) {
      const verErr = this.#checkExpectedVersion(op.path, op.expectedVersion);
      if (verErr) return verErr;
    }

    const current = includeTransient
      ? this.getAt(op.path)
      : this.#getCommittedValue(op.path);

    switch (op.op) {
      case 'push':
      case 'list.insert':
      case 'list.remove':
      case 'list.setItem':
      case 'list.move':
      case 'list.pop':
      case 'list.shift':
        if (current !== undefined && !Array.isArray(current)) {
          return `Cannot perform ${op.op} on non-array at path "${op.path.join('.')}"`;
        }
        return null;
      case 'add':
      case 'setMax':
      case 'setMin':
        if (current !== undefined && typeof current !== 'number') {
          return `Cannot perform ${op.op} on non-number at path "${op.path.join('.')}"`;
        }
        return null;
      case 'toggle':
        if (current !== undefined && typeof current !== 'boolean') {
          return `Cannot toggle non-boolean at path "${op.path.join('.')}"`;
        }
        return null;
      case 'set.add':
      case 'set.remove':
      case 'set.clear':
        if (current !== undefined && !isSet(current)) {
          return `Cannot perform ${op.op} on non-Set at path "${op.path.join('.')}"`;
        }
        return null;
      default:
        return null;
    }
  }

  getAt(path: readonly string[]): unknown {
    const resolved = this.#findNode(path);
    const defaultVal = readDefaultAt(this.#defaults, path);
    if (!resolved) {
      if (Array.isArray(defaultVal)) {
        for (let i = 0; i < defaultVal.length; i++) {
          this.#registerItemId(defaultVal[i], `default:${i}`);
        }
      }
      return defaultVal;
    }
    const { node, ancestorTransient } = resolved;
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

  hasAt(path: readonly string[], item: unknown): boolean {
    const current = this.getAt(path);
    if (isSet(current)) {
      const targetKey = canonicalKey(item);
      for (const v of current) {
        if (canonicalKey(v) === targetKey) return true;
      }
      return false;
    }
    if (Array.isArray(current)) {
      if (typeof item === 'object' && item !== null) {
        const trackedId = this.#listItemIds.get(item);
        if (trackedId) {
          return this.#getCommittedListEntries(path).some(
            (e) => e.itemId === trackedId
          );
        }
      }
      return current.some((v) => deepEqual(v, item));
    }
    return false;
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

  #makeBaseOp(
    op: StateOpKind,
    path: readonly string[],
    extra: Partial<StateOpPayload>,
    options?: MutationOptions
  ): StateOpPayload {
    const opId = this.#nextOpId();
    const hlc = this.#host.hlc.tick();
    const parentInfo =
      path.length > 0 ? this.#inspectStrictAncestors(path) : null;
    return {
      opId,
      op,
      path: [...path],
      ...extra,
      ...(options?.ifUnmodified
        ? { expectedVersion: this.#captureExpectedVersion(path) }
        : {}),
      ...(parentInfo ? { parentStamp: parentInfo.ancestorWriteStamp } : {}),
      baseSeq: this.#lastSeq,
      hlc,
    };
  }

  #dispatchOp<R = void>(
    stateOp: StateOpPayload,
    consistency: ConsistencyMode,
    options?: MutationOptions
  ): Promise<R> {
    if (this.#destroyed) {
      return Promise.reject(
        new RoomDisconnectedError(
          'SharedState has been destroyed',
          'ROOM_DESTROYED'
        )
      );
    }

    if (this.#activeTransactionOps) {
      this.#activeTransactionOps.push(stateOp);
      return Promise.resolve(undefined as R);
    }

    if (this.#disconnected) {
      return Promise.reject(
        new RoomDisconnectedError('Room is disconnected', 'ROOM_DISCONNECTED')
      );
    }

    if (options?.ifUnmodified && consistency !== 'ordered') {
      return Promise.reject(
        new TypeError('ifUnmodified is only supported in ordered consistency mode')
      );
    }

    if (consistency === 'ordered') {
      return this.#submitOrderedOp(stateOp) as Promise<R>;
    }

    if (consistency === 'transient') {
      const typeErr = this.#validateOp(stateOp, true);
      if (typeErr) {
        return Promise.reject(new TypeError(typeErr));
      }
      const applied = this.#applyTransientOp(stateOp, {
        op: stateOp.op,
        source: 'local',
        consistency: 'transient',
        fromUserId: this.#host.localUserId,
        fromClientId: this.#host.localClientId,
        ...(stateOp.item !== undefined ? { item: cloneValue(stateOp.item) } : {}),
        ...(stateOp.delta !== undefined ? { delta: stateOp.delta } : {}),
        ...(stateOp.value !== undefined
          ? { value: decodeWireValue(stateOp.value) }
          : {}),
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
      return Promise.resolve(undefined as R);
    }

    // Eventual consistency: validate & apply locally synchronously so un-awaited
    // chained calls see the updated structure immediately, while the returned
    // promise stays pending until at least the active broadcaster receives and
    // accepts the op (or rejects on conflict / terminal disconnect).
    const typeErr = this.#validateOp(stateOp, false);
    if (typeErr) {
      return Promise.reject(new TypeError(typeErr));
    }
    this.#applyEventualOp(stateOp, {
      op: stateOp.op,
      source: 'local',
      consistency: 'eventual',
      fromUserId: this.#host.localUserId,
      fromClientId: this.#host.localClientId,
      ...(stateOp.item !== undefined ? { item: cloneValue(stateOp.item) } : {}),
      ...(stateOp.delta !== undefined ? { delta: stateOp.delta } : {}),
      ...(stateOp.value !== undefined
        ? { value: decodeWireValue(stateOp.value) }
        : {}),
    });

    return new Promise<R>((resolve, reject) => {
      const sendTask = this.#outboundQueue.then(async () => {
        if (this.#destroyed) {
          reject(
            new RoomDisconnectedError(
              'SharedState has been destroyed',
              'ROOM_DESTROYED'
            )
          );
          return;
        }
        if (this.#disconnected) {
          reject(
            new RoomDisconnectedError(
              'Room is disconnected',
              'ROOM_DISCONNECTED'
            )
          );
          return;
        }
        const envelope: SignedEnvelope<StateOpPayload> = this.#shouldSign(
          'eventual'
        )
          ? await signEnvelope(
              this.#host.localUserId,
              this.#host.localKid,
              stateOp,
              this.#host.localPrivateKey,
              this.#host.crypto.subtle
            )
          : {
              senderId: this.#host.localUserId,
              payload: stateOp,
            };
        if (this.#destroyed) {
          reject(
            new RoomDisconnectedError(
              'SharedState has been destroyed',
              'ROOM_DESTROYED'
            )
          );
          return;
        }
        if (this.#disconnected) {
          reject(
            new RoomDisconnectedError(
              'Room is disconnected',
              'ROOM_DISCONNECTED'
            )
          );
          return;
        }
        const broadcasterId = this.#host.getBroadcasterClientId();
        const isLocalBroadcaster =
          broadcasterId === this.#host.localClientId &&
          !this.#reconnecting &&
          this.#transferTargetClientId === null &&
          this.#awaitingHandoffSeq === null;
        if (isLocalBroadcaster) {
          const wire: EventualOpWire = { kind: 'eventual.op', envelope };
          this.#host.mesh.broadcast('eventual', wire);
          resolve(undefined as R);
          return;
        }
        const evSeq = ++this.#eventualSeqCounter;
        const minPendingEvSeq = this.#minPendingEventualSeq(evSeq);
        const wire: EventualOpWire = {
          kind: 'eventual.op',
          envelope,
          evSeq,
          minPendingEvSeq,
        };
        const needsBroadcast =
          this.#reconnecting ||
          !broadcasterId ||
          this.#transferTargetClientId !== null;
        this.#pendingEventualConfirmations.set(stateOp.opId, {
          opId: stateOp.opId,
          evSeq,
          wire,
          needsBroadcast,
          sentAt: this.#host.clock.performance.now(),
          resolve: () => resolve(undefined as R),
          reject,
        });
        if (!needsBroadcast) {
          this.#host.mesh.broadcast('eventual', wire);
        }
        this.#ensureConfirmationWatchdog();
      });
      this.#outboundQueue = sendTask.catch((err) => {
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  mutate(
    op: StateOpKind,
    path: readonly string[],
    payload: { value?: unknown; item?: unknown; delta?: number },
    consistency: ConsistencyMode = 'eventual',
    options?: MutationOptions
  ): Promise<void> {
    if (op === 'push') {
      return this.#mutateListPush(path, payload.item, consistency, options);
    }
    const extra: Partial<StateOpPayload> = {};
    if (payload.value !== undefined) {
      extra.value = encodeWireValue(payload.value);
    }
    if (payload.item !== undefined) {
      extra.item = cloneValue(payload.item);
    }
    if (payload.delta !== undefined) {
      extra.delta = payload.delta;
    }
    const stateOp = this.#makeBaseOp(op, path, extra, options);
    return this.#dispatchOp<void>(stateOp, consistency, options);
  }

  #mutateAdd(
    path: readonly string[],
    deltaOrItem: unknown,
    consistency: ConsistencyMode,
    options?: AddMutationOptions
  ): Promise<void> {
    if (this.#isSetNode(path)) {
      if (consistency === 'transient') {
        return Promise.reject(
          new TypeError('Set add is not supported in transient consistency mode')
        );
      }
      const stateOp = this.#makeBaseOp(
        'set.add',
        path,
        { item: encodeWireValue(deltaOrItem) },
        options
      );
      return this.#dispatchOp<void>(stateOp, consistency, options);
    }

    if (typeof deltaOrItem !== 'number' || !Number.isFinite(deltaOrItem)) {
      return Promise.reject(
        new TypeError(`Expected finite number for add() at path "${path.join('.')}"`)
      );
    }
    const hasClamp = options?.min !== undefined || options?.max !== undefined;
    if (hasClamp && consistency !== 'ordered') {
      return Promise.reject(
        new TypeError('Clamped add({ min, max }) is only supported in ordered mode')
      );
    }
    const stateOp = this.#makeBaseOp(
      'add',
      path,
      {
        delta: deltaOrItem,
        ...(options?.min !== undefined ? { min: options.min } : {}),
        ...(options?.max !== undefined ? { max: options.max } : {}),
      },
      options
    );
    return this.#dispatchOp<void>(stateOp, consistency, options);
  }

  #mutateBound(
    kind: 'setMax' | 'setMin',
    path: readonly string[],
    value: number,
    consistency: ConsistencyMode,
    options?: MutationOptions
  ): Promise<void> {
    if (consistency === 'transient') {
      return Promise.reject(
        new TypeError(`${kind}() is not supported in transient consistency mode`)
      );
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return Promise.reject(
        new TypeError(`Expected finite number for ${kind}() at path "${path.join('.')}"`)
      );
    }
    const stateOp = this.#makeBaseOp(kind, path, { value }, options);
    return this.#dispatchOp<void>(stateOp, consistency, options);
  }

  #mutateToggle(
    path: readonly string[],
    consistency: ConsistencyMode,
    options?: MutationOptions
  ): Promise<void> {
    if (consistency !== 'ordered') {
      return Promise.reject(
        new TypeError('toggle() is only supported in ordered consistency mode')
      );
    }
    const stateOp = this.#makeBaseOp('toggle', path, {}, options);
    return this.#dispatchOp<void>(stateOp, consistency, options);
  }

  #mutateListPush(
    path: readonly string[],
    item: unknown,
    consistency: ConsistencyMode,
    options?: MutationOptions
  ): Promise<void> {
    const entries = this.#getCommittedListEntries(path);
    const tail = entries.length > 0 ? entries[entries.length - 1] : null;
    const stateOp = this.#makeBaseOp(
      'push',
      path,
      {
        item: cloneValue(item),
        afterItemId: tail ? tail.itemId : null,
        afterPosId: tail ? tail.posId : null,
        atTail: true,
      },
      options
    );
    stateOp.itemId = stateOp.opId;
    this.#registerItemId(item, stateOp.opId);
    return this.#dispatchOp<void>(stateOp, consistency, options);
  }

  #mutateListInsertAfter(
    path: readonly string[],
    anchorItem: unknown | null,
    item: unknown,
    consistency: ConsistencyMode,
    options?: MutationOptions
  ): Promise<void> {
    if (consistency === 'transient') {
      return Promise.reject(
        new TypeError('List insert is not supported in transient consistency mode')
      );
    }
    let afterItemId: string | null = null;
    let afterPosId: string | null = null;
    if (anchorItem !== null && anchorItem !== undefined) {
      const resolved = this.#resolveListItemId(path, anchorItem);
      if (!resolved) {
        return Promise.reject(
          new Error(`Anchor item not found in list at path "${path.join('.')}"`)
        );
      }
      afterItemId = resolved.itemId;
      afterPosId = resolved.posId;
    }
    const stateOp = this.#makeBaseOp(
      'list.insert',
      path,
      {
        item: cloneValue(item),
        afterItemId,
        afterPosId,
        atTail: false,
      },
      options
    );
    stateOp.itemId = stateOp.opId;
    this.#registerItemId(item, stateOp.opId);
    return this.#dispatchOp<void>(stateOp, consistency, options);
  }

  #mutateListInsertBefore(
    path: readonly string[],
    anchorItem: unknown | null,
    item: unknown,
    consistency: ConsistencyMode,
    options?: MutationOptions
  ): Promise<void> {
    if (anchorItem === null || anchorItem === undefined) {
      return this.#mutateListPush(path, item, consistency, options);
    }
    const entries = this.#getCommittedListEntries(path);
    const resolved = this.#resolveListItemId(path, anchorItem);
    if (!resolved) {
      return Promise.reject(
        new Error(`Anchor item not found in list at path "${path.join('.')}"`)
      );
    }
    const idx = entries.findIndex((e) => e.itemId === resolved.itemId);
    if (idx <= 0) {
      return this.#mutateListInsertAfter(path, null, item, consistency, options);
    }
    const pred = entries[idx - 1];
    const stateOp = this.#makeBaseOp(
      'list.insert',
      path,
      {
        item: cloneValue(item),
        afterItemId: pred.itemId,
        afterPosId: pred.posId,
        atTail: false,
      },
      options
    );
    stateOp.itemId = stateOp.opId;
    this.#registerItemId(item, stateOp.opId);
    return this.#dispatchOp<void>(stateOp, consistency, options);
  }

  #mutateListInsertAt(
    path: readonly string[],
    index: number,
    item: unknown,
    consistency: ConsistencyMode,
    options?: MutationOptions
  ): Promise<void> {
    const entries = this.#getCommittedListEntries(path);
    const clamped = Math.max(0, Math.min(Math.floor(index), entries.length));
    if (clamped === entries.length) {
      return this.#mutateListPush(path, item, consistency, options);
    }
    if (clamped === 0) {
      return this.#mutateListInsertAfter(path, null, item, consistency, options);
    }
    const pred = entries[clamped - 1];
    const stateOp = this.#makeBaseOp(
      'list.insert',
      path,
      {
        item: cloneValue(item),
        afterItemId: pred.itemId,
        afterPosId: pred.posId,
        atTail: false,
      },
      options
    );
    stateOp.itemId = stateOp.opId;
    this.#registerItemId(item, stateOp.opId);
    return this.#dispatchOp<void>(stateOp, consistency, options);
  }

  #mutateRemove(
    path: readonly string[],
    item: unknown,
    consistency: ConsistencyMode,
    options?: MutationOptions
  ): Promise<void> {
    if (consistency === 'transient') {
      return Promise.reject(
        new TypeError('remove() is not supported in transient consistency mode')
      );
    }
    if (this.#isSetNode(path)) {
      const entries = this.#getCommittedSetEntries(path);
      const key = canonicalKey(item);
      const entry = entries[key];
      const observedTags = entry ? Object.keys(entry.tags) : [];
      const stateOp = this.#makeBaseOp(
        'set.remove',
        path,
        { item: encodeWireValue(item), observedTags },
        options
      );
      return this.#dispatchOp<void>(stateOp, consistency, options);
    }

    const resolved = this.#resolveListItemId(path, item);
    if (!resolved) {
      return Promise.resolve();
    }
    const stateOp = this.#makeBaseOp(
      'list.remove',
      path,
      { itemId: resolved.itemId },
      options
    );
    return this.#dispatchOp<void>(stateOp, consistency, options);
  }

  #mutateRemoveAt(
    path: readonly string[],
    index: number,
    consistency: ConsistencyMode,
    options?: MutationOptions
  ): Promise<void> {
    if (consistency === 'transient') {
      return Promise.reject(
        new TypeError('removeAt() is not supported in transient consistency mode')
      );
    }
    const entries = this.#getCommittedListEntries(path);
    const idx = Math.floor(index);
    if (idx < 0 || idx >= entries.length) {
      return Promise.resolve();
    }
    const stateOp = this.#makeBaseOp(
      'list.remove',
      path,
      { itemId: entries[idx].itemId },
      options
    );
    return this.#dispatchOp<void>(stateOp, consistency, options);
  }

  #mutateListSetItem(
    path: readonly string[],
    item: unknown,
    nextValue: unknown,
    consistency: ConsistencyMode,
    options?: MutationOptions
  ): Promise<void> {
    if (consistency === 'transient') {
      return Promise.reject(
        new TypeError('setItem() is not supported in transient consistency mode')
      );
    }
    const resolved = this.#resolveListItemId(path, item);
    if (!resolved) {
      return Promise.reject(
        new Error(`Item not found in list at path "${path.join('.')}"`)
      );
    }
    this.#registerItemId(nextValue, resolved.itemId);
    const stateOp = this.#makeBaseOp(
      'list.setItem',
      path,
      { itemId: resolved.itemId, value: cloneValue(nextValue) },
      options
    );
    return this.#dispatchOp<void>(stateOp, consistency, options);
  }

  #mutateListSetAt(
    path: readonly string[],
    index: number,
    nextValue: unknown,
    consistency: ConsistencyMode,
    options?: MutationOptions
  ): Promise<void> {
    if (consistency === 'transient') {
      return Promise.reject(
        new TypeError('setAt() is not supported in transient consistency mode')
      );
    }
    const entries = this.#getCommittedListEntries(path);
    const idx = Math.floor(index);
    if (idx < 0 || idx >= entries.length) {
      return Promise.reject(
        new RangeError(`Index ${index} out of bounds at path "${path.join('.')}"`)
      );
    }
    const target = entries[idx];
    this.#registerItemId(nextValue, target.itemId);
    const stateOp = this.#makeBaseOp(
      'list.setItem',
      path,
      { itemId: target.itemId, value: cloneValue(nextValue) },
      options
    );
    return this.#dispatchOp<void>(stateOp, consistency, options);
  }

  #mutateListMoveAfter(
    path: readonly string[],
    item: unknown,
    anchorItem: unknown | null,
    consistency: ConsistencyMode,
    options?: MutationOptions
  ): Promise<void> {
    if (consistency === 'transient') {
      return Promise.reject(
        new TypeError('moveAfter() is not supported in transient consistency mode')
      );
    }
    const itemResolved = this.#resolveListItemId(path, item);
    if (!itemResolved) {
      return Promise.reject(
        new Error(`Item not found in list at path "${path.join('.')}"`)
      );
    }
    let afterItemId: string | null = null;
    let afterPosId: string | null = null;
    if (anchorItem !== null && anchorItem !== undefined) {
      const anchorResolved = this.#resolveListItemId(path, anchorItem);
      if (!anchorResolved) {
        return Promise.reject(
          new Error(`Anchor item not found in list at path "${path.join('.')}"`)
        );
      }
      if (anchorResolved.itemId === itemResolved.itemId) {
        return Promise.resolve();
      }
      afterItemId = anchorResolved.itemId;
      afterPosId = anchorResolved.posId;
    }
    const stateOp = this.#makeBaseOp(
      'list.move',
      path,
      {
        itemId: itemResolved.itemId,
        afterItemId,
        afterPosId,
      },
      options
    );
    return this.#dispatchOp<void>(stateOp, consistency, options);
  }

  #mutateListMoveAt(
    path: readonly string[],
    fromIndex: number,
    toIndex: number,
    consistency: ConsistencyMode,
    options?: MutationOptions
  ): Promise<void> {
    if (consistency === 'transient') {
      return Promise.reject(
        new TypeError('moveAt() is not supported in transient consistency mode')
      );
    }
    const entries = this.#getCommittedListEntries(path);
    const from = Math.floor(fromIndex);
    if (from < 0 || from >= entries.length) {
      return Promise.reject(
        new RangeError(`fromIndex ${fromIndex} out of bounds`)
      );
    }
    const to = Math.max(0, Math.min(Math.floor(toIndex), entries.length - 1));
    if (from === to) {
      return Promise.resolve();
    }
    const moving = entries[from];
    const withoutMoving = entries.filter((_, idx) => idx !== from);
    const anchor = to === 0 ? null : withoutMoving[to - 1];
    const stateOp = this.#makeBaseOp(
      'list.move',
      path,
      {
        itemId: moving.itemId,
        afterItemId: anchor ? anchor.itemId : null,
        afterPosId: anchor ? anchor.posId : null,
      },
      options
    );
    return this.#dispatchOp<void>(stateOp, consistency, options);
  }

  #mutateListPopOrShift<T>(
    kind: 'list.pop' | 'list.shift',
    path: readonly string[],
    consistency: ConsistencyMode,
    options?: MutationOptions
  ): Promise<T | undefined> {
    if (consistency !== 'ordered') {
      return Promise.reject(
        new TypeError(`${kind === 'list.pop' ? 'pop' : 'shift'}() is only supported in ordered mode`)
      );
    }
    const stateOp = this.#makeBaseOp(kind, path, {}, options);
    return this.#dispatchOp<T | undefined>(stateOp, consistency, options);
  }

  #mutateClear(
    path: readonly string[],
    consistency: ConsistencyMode,
    options?: MutationOptions
  ): Promise<void> {
    if (consistency === 'transient') {
      return Promise.reject(
        new TypeError('clear() is not supported in transient consistency mode')
      );
    }
    if (this.#isSetNode(path)) {
      const entries = this.#getCommittedSetEntries(path);
      const observedByKey: Record<string, string[]> = {};
      for (const [k, entry] of Object.entries(entries)) {
        const tags = Object.keys(entry.tags);
        if (tags.length > 0) {
          observedByKey[k] = tags;
        }
      }
      const stateOp = this.#makeBaseOp(
        'set.clear',
        path,
        { observedByKey },
        options
      );
      return this.#dispatchOp<void>(stateOp, consistency, options);
    }

    const current = this.#getCommittedValue(path);
    if (Array.isArray(current)) {
      const entries = this.#getCommittedListEntries(path);
      if (entries.length === 0) return Promise.resolve();
      const subOps = entries.map((e) =>
        this.#makeBaseOp('list.remove', path, { itemId: e.itemId })
      );
      const batchOp = this.#makeBaseOp('batch', path, { ops: subOps }, options);
      return this.#dispatchOp<void>(batchOp, consistency, options);
    }
    if (isPlainObject(current)) {
      const keys = Object.keys(current);
      if (keys.length === 0) return Promise.resolve();
      const subOps = keys.map((k) =>
        this.#makeBaseOp('delete', [...path, k], {})
      );
      const batchOp = this.#makeBaseOp('batch', path, { ops: subOps }, options);
      return this.#dispatchOp<void>(batchOp, consistency, options);
    }
    return Promise.resolve();
  }

  #buildListPatchOps(
    path: readonly string[],
    patchVal: unknown,
    outOps: StateOpPayload[]
  ): void {
    const live = this.#getCommittedListEntries(path);

    if (isNumericIndexPatch(patchVal)) {
      const indices = Object.keys(patchVal)
        .map((k) => Number(k))
        .sort((a, b) => a - b);
      for (const idx of indices) {
        const val = patchVal[String(idx)];
        if (val === undefined) {
          if (idx < live.length) {
            outOps.push(
              this.#makeBaseOp('list.remove', path, { itemId: live[idx].itemId })
            );
          }
        } else if (idx < live.length) {
          const target = live[idx];
          const nextItemVal =
            isPlainObject(target.value) && isPlainObject(val)
              ? this.#applyPlainObjectPatch(target.value, val)
              : val;
          this.#registerItemId(nextItemVal, target.itemId);
          outOps.push(
            this.#makeBaseOp('list.setItem', path, {
              itemId: target.itemId,
              value: cloneValue(nextItemVal),
            })
          );
        } else {
          const tail = live.length > 0 ? live[live.length - 1] : null;
          const pushOp = this.#makeBaseOp('push', path, {
            item: cloneValue(val),
            afterItemId: tail ? tail.itemId : null,
            afterPosId: tail ? tail.posId : null,
            atTail: true,
          });
          pushOp.itemId = pushOp.opId;
          this.#registerItemId(val, pushOp.opId);
          outOps.push(pushOp);
        }
      }
      return;
    }

    if (!Array.isArray(patchVal)) {
      outOps.push(
        this.#makeBaseOp('set', path, { value: encodeWireValue(patchVal) })
      );
      return;
    }

    // Diff next array against current live elements into element-ID ops!
    const matchedLiveIdx = new Array<number>(patchVal.length).fill(-1);
    const usedLive = new Set<number>();

    // Pass 1: exact WeakMap itemId match for object references.
    for (let i = 0; i < patchVal.length; i++) {
      const item = patchVal[i];
      if (typeof item === 'object' && item !== null) {
        const trackedId = this.#listItemIds.get(item);
        if (trackedId) {
          const liveIdx = live.findIndex(
            (e, idx) => !usedLive.has(idx) && e.itemId === trackedId
          );
          if (liveIdx !== -1) {
            matchedLiveIdx[i] = liveIdx;
            usedLive.add(liveIdx);
          }
        }
      }
    }

    // Pass 2: exact deep-value match (preserving relative order).
    let searchFrom = 0;
    for (let i = 0; i < patchVal.length; i++) {
      if (matchedLiveIdx[i] !== -1) continue;
      let found = -1;
      for (let j = searchFrom; j < live.length; j++) {
        if (!usedLive.has(j) && deepEqual(live[j].value, patchVal[i])) {
          found = j;
          break;
        }
      }
      if (found === -1) {
        for (let j = 0; j < searchFrom; j++) {
          if (!usedLive.has(j) && deepEqual(live[j].value, patchVal[i])) {
            found = j;
            break;
          }
        }
      }
      if (found !== -1) {
        matchedLiveIdx[i] = found;
        usedLive.add(found);
        searchFrom = found + 1;
      }
    }

    // Pass 3: same-index in-place replacement when both sides are unmatched at index i.
    for (let i = 0; i < Math.min(patchVal.length, live.length); i++) {
      if (matchedLiveIdx[i] === -1 && !usedLive.has(i)) {
        matchedLiveIdx[i] = i;
        usedLive.add(i);
      }
    }

    // Remove unmatched live items.
    for (let j = 0; j < live.length; j++) {
      if (!usedLive.has(j)) {
        outOps.push(
          this.#makeBaseOp('list.remove', path, { itemId: live[j].itemId })
        );
      }
    }

    // Compute surviving order to detect any elements that actually moved.
    const survivingOrder: number[] = [];
    for (let i = 0; i < patchVal.length; i++) {
      if (matchedLiveIdx[i] !== -1) {
        survivingOrder.push(matchedLiveIdx[i]);
      }
    }
    // Longest Increasing Subsequence of surviving live indices stays stationary;
    // only elements outside the LIS need a `list.move` op!
    const stationary = new Set<number>();
    if (survivingOrder.length > 0) {
      const dp = new Array<number>(survivingOrder.length).fill(1);
      const prev = new Array<number>(survivingOrder.length).fill(-1);
      let bestEnd = 0;
      for (let i = 0; i < survivingOrder.length; i++) {
        for (let k = 0; k < i; k++) {
          if (survivingOrder[k] < survivingOrder[i] && dp[k] + 1 > dp[i]) {
            dp[i] = dp[k] + 1;
            prev[i] = k;
          }
        }
        if (dp[i] > dp[bestEnd]) bestEnd = i;
      }
      for (let cur = bestEnd; cur !== -1; cur = prev[cur]) {
        stationary.add(survivingOrder[cur]);
      }
    }

    let prevItemId: string | null = null;
    let prevPosId: string | null = null;
    for (let i = 0; i < patchVal.length; i++) {
      const nextItem = patchVal[i];
      const liveIdx = matchedLiveIdx[i];
      if (liveIdx === -1) {
        const insOp = this.#makeBaseOp('list.insert', path, {
          item: cloneValue(nextItem),
          afterItemId: prevItemId,
          afterPosId: prevPosId,
          atTail: false,
        });
        insOp.itemId = insOp.opId;
        this.#registerItemId(nextItem, insOp.opId);
        outOps.push(insOp);
        prevItemId = insOp.opId;
        prevPosId = insOp.opId;
      } else {
        const entry = live[liveIdx];
        if (!stationary.has(liveIdx)) {
          const moveOp = this.#makeBaseOp('list.move', path, {
            itemId: entry.itemId,
            afterItemId: prevItemId,
            afterPosId: prevPosId,
          });
          outOps.push(moveOp);
          prevItemId = entry.itemId;
          prevPosId = moveOp.opId;
        } else {
          prevItemId = entry.itemId;
          prevPosId = entry.posId;
        }
        if (!deepEqual(entry.value, nextItem)) {
          this.#registerItemId(nextItem, entry.itemId);
          outOps.push(
            this.#makeBaseOp('list.setItem', path, {
              itemId: entry.itemId,
              value: cloneValue(nextItem),
            })
          );
        }
      }
    }
  }

  #applyPlainObjectPatch(
    base: Record<string, unknown>,
    patch: Record<string, unknown>
  ): Record<string, unknown> {
    const out = cloneValue(base);
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) {
        delete out[k];
      } else if (isPlainObject(v) && isPlainObject(out[k])) {
        out[k] = this.#applyPlainObjectPatch(out[k], v);
      } else {
        out[k] = cloneValue(v);
      }
    }
    return out;
  }

  #collectPatchOps(
    path: readonly string[],
    partial: unknown,
    outOps: StateOpPayload[]
  ): void {
    const current = this.#getCommittedValue(path);
    if (Array.isArray(current)) {
      this.#buildListPatchOps(path, partial, outOps);
      return;
    }
    if (!isPlainObject(partial)) {
      if (partial === undefined) {
        outOps.push(this.#makeBaseOp('delete', path, {}));
      } else {
        outOps.push(
          this.#makeBaseOp('set', path, { value: encodeWireValue(partial) })
        );
      }
      return;
    }

    for (const k of Object.keys(partial)) {
      const val = partial[k];
      const childPath = [...path, k];
      if (val === undefined) {
        outOps.push(this.#makeBaseOp('delete', childPath, {}));
        continue;
      }
      const childCurrent = this.#getCommittedValue(childPath);
      if (Array.isArray(childCurrent)) {
        if (Array.isArray(val) || isNumericIndexPatch(val)) {
          this.#buildListPatchOps(childPath, val, outOps);
          continue;
        }
      }
      if (isPlainObject(val) && (childCurrent === undefined || isPlainObject(childCurrent))) {
        this.#collectPatchOps(childPath, val, outOps);
      } else {
        outOps.push(
          this.#makeBaseOp('set', childPath, { value: encodeWireValue(val) })
        );
      }
    }
  }

  #mutatePatch(
    path: readonly string[],
    partial: unknown,
    consistency: ConsistencyMode,
    options?: MutationOptions
  ): Promise<void> {
    const subOps: StateOpPayload[] = [];
    this.#collectPatchOps(path, partial, subOps);
    if (subOps.length === 0) {
      return Promise.resolve();
    }
    if (
      consistency === 'transient' &&
      subOps.some((s) => s.op !== 'set' && s.op !== 'delete' && s.op !== 'push')
    ) {
      return Promise.reject(
        new TypeError('List element patches are not supported in transient mode')
      );
    }
    const batchOp = this.#makeBaseOp('batch', path, { ops: subOps }, options);
    return this.#dispatchOp<void>(batchOp, consistency, options);
  }

  transaction(fn: (tx: StateNode<Record<string, unknown>>) => void): Promise<void> {
    if (this.#destroyed) {
      return Promise.reject(
        new RoomDisconnectedError(
          'SharedState has been destroyed',
          'ROOM_DESTROYED'
        )
      );
    }
    if (this.#disconnected) {
      return Promise.reject(
        new RoomDisconnectedError('Room is disconnected', 'ROOM_DISCONNECTED')
      );
    }
    if (this.#activeTransactionOps) {
      return Promise.reject(new Error('Nested transactions are not supported'));
    }
    const recorded: StateOpPayload[] = [];
    this.#activeTransactionOps = recorded;
    try {
      const txProxy = this.#createNodeProxy([], 'ordered', false);
      fn(txProxy as StateNode<Record<string, unknown>>);
    } catch (err) {
      this.#activeTransactionOps = null;
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
    this.#activeTransactionOps = null;
    if (recorded.length === 0) {
      return Promise.resolve();
    }
    const batchOp = this.#makeBaseOp('batch', [], { ops: recorded });
    return this.#dispatchOp<void>(batchOp, 'ordered');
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
    const committed = await this.#host.commitSnapshotToServer(
      this.#host.getEpoch(),
      snapshot.lastSeq,
      snapshot,
      snapshot.hlcWatermark
    );
    this.#eventsSinceSnapshot = 0;
    if (committed.lastSeq > this.#persistedSeq) {
      this.#persistedSeq = committed.lastSeq;
      this.#pruneUnpersistedEvents();
      this.#resolvePersistedConfirmations();
      const persistedMsg: OrderedPersistedWire = {
        kind: 'ordered.persisted',
        epoch: committed.epoch,
        lastSeq: this.#persistedSeq,
      };
      this.#host.mesh.broadcast('ordered', persistedMsg);
    }
  }

  /**
   * Pauses or resumes outbound state dispatch while the room is recovering its
   * broadcaster connection. While reconnecting, ordered proposals and eventual
   * mutations are cached locally and flushed once recovery completes.
   */
  setReconnecting(reconnecting: boolean): void {
    if (this.#destroyed) return;
    this.#reconnecting = reconnecting;
    if (reconnecting) {
      this.#clearConfirmationWatchdog();
      return;
    }
    if (!this.#disconnected) {
      this.#flushPendingConfirmations();
    }
  }

  /**
   * Marks the room terminally disconnected (or clears that state when manual
   * reconnection starts). Transitioning to disconnected immediately rejects all
   * pending `ordered` and `eventual` confirmation promises with
   * `RoomDisconnectedError` so caller `finally` blocks always execute.
   */
  setDisconnected(disconnected: boolean, reason?: string): void {
    if (this.#destroyed) return;
    this.#disconnected = disconnected;
    if (!disconnected) {
      return;
    }
    this.#clearConfirmationWatchdog();
    const message = reason || 'Room disconnected';
    for (const pending of Array.from(this.#pendingConfirmations.values())) {
      this.#pendingConfirmations.delete(pending.opId);
      pending.reject(new RoomDisconnectedError(message, 'ROOM_DISCONNECTED'));
    }
    for (const pending of Array.from(
      this.#pendingEventualConfirmations.values()
    )) {
      this.#pendingEventualConfirmations.delete(pending.opId);
      pending.reject(new RoomDisconnectedError(message, 'ROOM_DISCONNECTED'));
    }
  }

  /**
   * Merges server snapshot/events received during a reconnect rejoin without
   * clobbering local cached eventual edits. If this client holds unpersisted
   * local ordered events AND the server has advanced past our last persisted
   * sequence with conflicting/compacted history (split-brain), discards the
   * stale local unpersisted events and cleanly resets to the authoritative
   * server state.
   */
  applyServerHydration(
    snapshot: RoomEventRecord | null,
    events: RoomEventRecord[],
    serverLastSeq?: number,
    options?: {
      broadcasterClientId?: string | null;
      meshToBroadcasterReady?: boolean;
    }
  ): {
    diverged: boolean;
    localLastSeq: number;
    previousPersistedSeq: number;
    serverLastSeq: number;
  } {
    if (this.#destroyed) {
      return {
        diverged: false,
        localLastSeq: this.#lastSeq,
        previousPersistedSeq: this.#persistedSeq,
        serverLastSeq: this.#persistedSeq,
      };
    }

    const prevLocalLastSeq = this.#lastSeq;
    const prevPersistedSeq = this.#persistedSeq;
    let effectiveServerLastSeq =
      typeof serverLastSeq === 'number' ? serverLastSeq : 0;
    if (snapshot?.event_data) {
      const snapLastSeq = (snapshot.event_data as { lastSeq?: number }).lastSeq;
      if (typeof snapLastSeq === 'number') {
        effectiveServerLastSeq = Math.max(effectiveServerLastSeq, snapLastSeq);
      }
    }
    for (const ev of events) {
      const evSeq = (ev.event_data as { seq?: number } | null)?.seq;
      if (typeof evSeq === 'number') {
        effectiveServerLastSeq = Math.max(effectiveServerLastSeq, evSeq);
      }
    }

    const hasUnpersistedLocal =
      this.#host.persistenceMode === 'persisted' &&
      this.#lastSeq > prevPersistedSeq;
    const serverAdvancedPastPersisted =
      effectiveServerLastSeq > prevPersistedSeq;

    let diverged = false;
    if (hasUnpersistedLocal && serverAdvancedPastPersisted) {
      diverged = !this.#serverEventsMatchLocalUnpersisted(
        snapshot,
        events,
        prevPersistedSeq,
        effectiveServerLastSeq
      );
    } else if (
      hasUnpersistedLocal &&
      options?.broadcasterClientId &&
      options.broadcasterClientId !== this.#host.localClientId &&
      options.meshToBroadcasterReady === false
    ) {
      // We lost broadcaster status while partitioned from the new broadcaster,
      // so our unpersisted local events cannot have reached the new broadcaster.
      diverged = true;
    }

    this.#persistenceBlocked = false;

    if (diverged) {
      this.#root = createEmptyNode();
      this.#root.kind = 'object';
      this.#root.children = new Map();
      this.#lastSeq = 0;
      this.#persistedSeq = 0;
      this.#eventsSinceSnapshot = 0;
      this.#appliedOrderedOps.clear();
      this.#committedOrderedEvents.clear();
      this.#unpersistedEvents.clear();
      this.#unpersistedOverflowed = false;

      this.#hydrateFromServerRecords(snapshot, events, false);
      this.#persistedSeq = Math.max(this.#persistedSeq, effectiveServerLastSeq);
      this.#lastSeq = Math.max(this.#lastSeq, effectiveServerLastSeq);
      this.#drainFutureOps();

      const hasSnapshotState = Boolean(
        snapshot?.event_data &&
          (snapshot.event_data as { state?: unknown }).state
      );
      if (!hasSnapshotState) {
        this.#notifyChange(
          [],
          { op: 'snapshot', source: 'replay', seq: this.#lastSeq },
          true
        );
      }

      for (const [opId, pending] of Array.from(
        this.#pendingConfirmations.entries()
      )) {
        if (pending.appliedSeq === null) {
          continue;
        }
        if (
          this.#appliedOrderedOps.has(opId) &&
          pending.appliedSeq <= this.#persistedSeq
        ) {
          this.#pendingConfirmations.delete(opId);
          pending.resolve(pending.appliedResult);
        } else if (!this.#appliedOrderedOps.has(opId)) {
          this.#pendingConfirmations.delete(opId);
          pending.reject(
            new StateConflictError(
              'State diverged during disconnect; server has newer committed events',
              'STATE_DIVERGED'
            )
          );
        }
      }
      return {
        diverged: true,
        localLastSeq: prevLocalLastSeq,
        previousPersistedSeq: prevPersistedSeq,
        serverLastSeq: effectiveServerLastSeq,
      };
    }

    this.#hydrateFromServerRecords(snapshot, events, this.#isReady);
    if (this.#isReady && typeof serverLastSeq === 'number') {
      this.#persistedSeq = effectiveServerLastSeq;
    } else {
      this.#persistedSeq = Math.max(this.#persistedSeq, effectiveServerLastSeq);
    }
    this.#pruneUnpersistedEvents();
    this.#resolvePersistedConfirmations();
    return {
      diverged: false,
      localLastSeq: prevLocalLastSeq,
      previousPersistedSeq: prevPersistedSeq,
      serverLastSeq: effectiveServerLastSeq,
    };
  }

  #serverEventsMatchLocalUnpersisted(
    snapshot: RoomEventRecord | null,
    events: RoomEventRecord[],
    prevPersistedSeq: number,
    effectiveServerLastSeq: number
  ): boolean {
    const snapLastSeq =
      snapshot?.event_data &&
      typeof (snapshot.event_data as { lastSeq?: number }).lastSeq === 'number'
        ? (snapshot.event_data as { lastSeq: number }).lastSeq
        : 0;
    if (snapLastSeq > prevPersistedSeq) {
      return false;
    }

    const serverOpIdsBySeq = new Map<number, string>();
    for (const ev of events) {
      const data = ev.event_data as {
        seq?: number;
        payload?: { opId?: string };
      } | null;
      if (
        data &&
        typeof data.seq === 'number' &&
        data.seq > prevPersistedSeq &&
        typeof data.payload?.opId === 'string'
      ) {
        serverOpIdsBySeq.set(data.seq, data.payload.opId);
      }
    }

    const overlapEnd = Math.min(this.#lastSeq, effectiveServerLastSeq);
    for (let seq = prevPersistedSeq + 1; seq <= overlapEnd; seq++) {
      const serverOpId = serverOpIdsBySeq.get(seq);
      const localEv = this.#unpersistedEvents.get(seq);
      if (
        !serverOpId ||
        !localEv ||
        localEv.envelope.payload.opId !== serverOpId
      ) {
        return false;
      }
    }
    return true;
  }

  #minPendingEventualSeq(candidate: number): number {
    let min = candidate;
    for (const pending of this.#pendingEventualConfirmations.values()) {
      if (pending.evSeq < min) {
        min = pending.evSeq;
      }
    }
    return min;
  }

  #clearSenderEventualAckState(clientId: string): void {
    const state = this.#senderEventualAckStates.get(clientId);
    if (!state) return;
    if (state.flushTimerId !== null) {
      this.#host.clock.clearTimeout(state.flushTimerId);
      state.flushTimerId = null;
    }
    state.flushScheduled = false;
    this.#senderEventualAckStates.delete(clientId);
  }

  #clearAllSenderEventualAckStates(): void {
    for (const clientId of Array.from(this.#senderEventualAckStates.keys())) {
      this.#clearSenderEventualAckState(clientId);
    }
  }

  #recordBroadcasterEventualAck(
    fromClientId: string,
    evSeq: number | undefined,
    minPendingEvSeq: number | undefined,
    rejection?: EventualAckRejection
  ): void {
    if (evSeq === undefined) {
      return;
    }
    let state = this.#senderEventualAckStates.get(fromClientId);
    if (!state) {
      state = {
        contiguousSeq: Math.max(0, (minPendingEvSeq ?? evSeq) - 1),
        lastSentUpToSeq: 0,
        completedAhead: new Set(),
        pendingRejections: [],
        flushScheduled: false,
        flushTimerId: null,
      };
      this.#senderEventualAckStates.set(fromClientId, state);
    } else if (
      minPendingEvSeq !== undefined &&
      minPendingEvSeq - 1 > state.contiguousSeq
    ) {
      state.contiguousSeq = minPendingEvSeq - 1;
      for (const s of Array.from(state.completedAhead)) {
        if (s <= state.contiguousSeq) {
          state.completedAhead.delete(s);
        }
      }
    }

    if (evSeq === state.contiguousSeq + 1) {
      state.contiguousSeq = evSeq;
      while (state.completedAhead.delete(state.contiguousSeq + 1)) {
        state.contiguousSeq += 1;
      }
    } else if (evSeq > state.contiguousSeq + 1) {
      state.completedAhead.add(evSeq);
    } else {
      // Duplicate op re-sent on a new transport/broadcaster: ensure we re-send
      // our current cumulative watermark so the sender settles immediately.
      state.lastSentUpToSeq = Math.min(state.lastSentUpToSeq, evSeq - 1);
    }

    if (rejection) {
      state.pendingRejections.push(rejection);
    }

    this.#scheduleSenderEventualAckFlush(fromClientId, state);
  }

  #scheduleSenderEventualAckFlush(
    clientId: string,
    state: SenderEventualAckState
  ): void {
    if (this.#destroyed || state.flushScheduled) {
      return;
    }
    state.flushScheduled = true;
    if (this.#eventualAckCoalesceMs > 0) {
      state.flushTimerId = this.#host.clock.setTimeout(() => {
        state.flushTimerId = null;
        state.flushScheduled = false;
        this.#flushSenderEventualAck(clientId);
      }, this.#eventualAckCoalesceMs);
      return;
    }
    Promise.resolve().then(() => {
      state.flushScheduled = false;
      this.#flushSenderEventualAck(clientId);
    });
  }

  #flushSenderEventualAck(clientId: string): void {
    if (
      this.#destroyed ||
      this.#host.getBroadcasterClientId() !== this.#host.localClientId
    ) {
      return;
    }
    const state = this.#senderEventualAckStates.get(clientId);
    if (!state) return;

    const hasAdvance = state.contiguousSeq > state.lastSentUpToSeq;
    const hasRejections = state.pendingRejections.length > 0;
    if (!hasAdvance && !hasRejections) {
      return;
    }

    const rejections = hasRejections
      ? state.pendingRejections.splice(0)
      : undefined;
    state.lastSentUpToSeq = Math.max(state.lastSentUpToSeq, state.contiguousSeq);
    const ack: EventualAckWire = {
      kind: 'eventual.ack',
      upToSeq: state.contiguousSeq,
      ...(rejections ? { rejected: rejections } : {}),
      lastSeq: this.#lastSeq,
    };
    this.#host.mesh.sendTo(clientId, 'eventual', ack);
  }

  #clearConfirmationWatchdog(): void {
    if (this.#confirmationWatchdogTimerId !== null) {
      this.#host.clock.clearTimeout(this.#confirmationWatchdogTimerId);
      this.#confirmationWatchdogTimerId = null;
    }
  }

  #ensureConfirmationWatchdog(): void {
    if (
      this.#destroyed ||
      this.#disconnected ||
      this.#reconnecting ||
      this.#confirmationStallTimeoutMs <= 0 ||
      this.#confirmationWatchdogTimerId !== null ||
      (this.#pendingConfirmations.size === 0 &&
        this.#pendingEventualConfirmations.size === 0)
    ) {
      return;
    }
    const now = this.#host.clock.performance.now();
    let oldestSentAt = now;
    for (const pending of this.#pendingConfirmations.values()) {
      if (pending.sentAt < oldestSentAt) oldestSentAt = pending.sentAt;
    }
    for (const pending of this.#pendingEventualConfirmations.values()) {
      if (pending.sentAt < oldestSentAt) oldestSentAt = pending.sentAt;
    }
    const remainingMs = Math.max(
      1,
      this.#confirmationStallTimeoutMs - (now - oldestSentAt)
    );
    this.#confirmationWatchdogTimerId = this.#host.clock.setTimeout(() => {
      this.#confirmationWatchdogTimerId = null;
      this.#onConfirmationWatchdogTick();
    }, remainingMs);
  }

  #onConfirmationWatchdogTick(): void {
    if (
      this.#destroyed ||
      this.#disconnected ||
      this.#reconnecting ||
      (this.#pendingConfirmations.size === 0 &&
        this.#pendingEventualConfirmations.size === 0)
    ) {
      return;
    }
    if (this.#transferTargetClientId !== null) {
      this.#ensureConfirmationWatchdog();
      return;
    }

    const now = this.#host.clock.performance.now();
    const broadcasterId = this.#host.getBroadcasterClientId();

    if (broadcasterId === this.#host.localClientId) {
      if (this.#awaitingHandoffSeq === null) {
        this.#flushPendingConfirmations();
      }
      const hasUnapplied = Array.from(this.#pendingConfirmations.values()).some(
        (p) => p.appliedSeq === null
      );
      const canPersistNow =
        this.#host.persistenceMode === 'persisted' &&
        !this.#persistenceBlocked &&
        (this.#host.isServerWsConnected?.() ?? true);
      if (hasUnapplied || canPersistNow) {
        this.#ensureConfirmationWatchdog();
      }
      return;
    }

    let oldestSentAt = Infinity;
    for (const pending of this.#pendingConfirmations.values()) {
      if (pending.sentAt < oldestSentAt) oldestSentAt = pending.sentAt;
    }
    for (const pending of this.#pendingEventualConfirmations.values()) {
      if (pending.sentAt < oldestSentAt) oldestSentAt = pending.sentAt;
    }

    if (now - oldestSentAt < this.#confirmationStallTimeoutMs) {
      this.#ensureConfirmationWatchdog();
      return;
    }

    // Do NOT re-send duplicate payloads onto the same reliable channel.
    // Escalate to room-level stall recovery so a half-open/black-holed WebRTC
    // link is torn down and replaced (or an unresponsive broadcaster is probed).
    for (const pending of this.#pendingConfirmations.values()) {
      pending.sentAt = now;
    }
    for (const pending of this.#pendingEventualConfirmations.values()) {
      pending.sentAt = now;
    }
    if (now - this.#lastStallEscalationAt >= this.#confirmationStallTimeoutMs) {
      this.#lastStallEscalationAt = now;
      this.#host.onBroadcasterStalled?.(broadcasterId);
    }

    this.#ensureConfirmationWatchdog();
  }

  #flushPendingConfirmations(): void {
    if (
      this.#destroyed ||
      this.#disconnected ||
      this.#reconnecting ||
      this.#transferTargetClientId !== null
    ) {
      return;
    }

    const broadcasterId = this.#host.getBroadcasterClientId();
    const now = this.#host.clock.performance.now();

    if (broadcasterId === this.#host.localClientId) {
      if (this.#awaitingHandoffSeq !== null) {
        return;
      }
      for (const pending of Array.from(
        this.#pendingEventualConfirmations.values()
      )) {
        this.#pendingEventualConfirmations.delete(pending.opId);
        if (pending.needsBroadcast) {
          this.#host.mesh.broadcast('eventual', pending.wire);
        }
        pending.resolve();
      }
      let hasUnpersisted = false;
      for (const pending of Array.from(this.#pendingConfirmations.values())) {
        if (pending.appliedSeq !== null) {
          if (this.#host.persistenceMode === 'p2p_only') {
            this.#pendingConfirmations.delete(pending.opId);
            pending.resolve(pending.appliedResult);
          } else {
            hasUnpersisted = true;
          }
          continue;
        }
        pending.sentAt = now;
        this.#enqueueBroadcasterProposal(
          pending.envelope,
          this.#host.localClientId
        );
      }
      if (
        hasUnpersisted &&
        this.#host.persistenceMode === 'persisted' &&
        this.#lastSeq > this.#persistedSeq
      ) {
        this.#schedulePersistenceFlush();
      }
    } else if (broadcasterId) {
      let minPendingEvSeq = Infinity;
      for (const pending of this.#pendingEventualConfirmations.values()) {
        if (pending.evSeq < minPendingEvSeq) {
          minPendingEvSeq = pending.evSeq;
        }
      }
      for (const pending of this.#pendingEventualConfirmations.values()) {
        pending.sentAt = now;
        const wire: EventualOpWire = {
          ...pending.wire,
          evSeq: pending.evSeq,
          minPendingEvSeq,
        };
        pending.wire = wire;
        if (pending.needsBroadcast) {
          pending.needsBroadcast = false;
          this.#host.mesh.broadcast('eventual', wire);
        } else {
          this.#host.mesh.sendTo(broadcasterId, 'eventual', wire);
        }
      }
      for (const pending of Array.from(this.#pendingConfirmations.values())) {
        if (pending.appliedSeq !== null) {
          if (this.#host.persistenceMode === 'p2p_only') {
            this.#pendingConfirmations.delete(pending.opId);
            pending.resolve(pending.appliedResult);
          } else {
            pending.sentAt = now;
          }
          continue;
        }
        pending.sentAt = now;
        const msg: OrderedProposeWire = {
          kind: 'ordered.propose',
          envelope: pending.envelope,
        };
        this.#host.mesh.sendTo(broadcasterId, 'ordered', msg);
      }
    }

    if (
      this.#pendingConfirmations.size === 0 &&
      this.#pendingEventualConfirmations.size === 0
    ) {
      this.#clearConfirmationWatchdog();
    } else {
      this.#ensureConfirmationWatchdog();
    }
  }

  /**
   * Quiesces local broadcaster sequencing, waits for any in-flight local
   * proposal to finish, and pushes a handoff snapshot to `targetClientId` so
   * the incoming broadcaster catches up to `lastSeq` before minting the next
   * epoch's first sequence number.
   */
  async prepareBroadcasterTransfer(targetClientId: string): Promise<number> {
    if (this.#destroyed) return this.#lastSeq;
    this.#transferTargetClientId = targetClientId;
    await this.#outboundQueue.catch(() => {});
    await this.#broadcasterProposalChain.catch(() => {});
    if (this.#destroyed) return this.#lastSeq;
    const msg: HandoffSnapshotWire = {
      kind: 'sync.handoff_snapshot',
      epoch: this.#host.getEpoch(),
      snapshot: this.exportSnapshot(),
    };
    this.#host.mesh.sendTo(targetClientId, 'ordered', msg);
    return this.#lastSeq;
  }

  #clearHandoffWait(): void {
    if (this.#handoffWaitTimerId !== null) {
      this.#host.clock.clearTimeout(this.#handoffWaitTimerId);
      this.#handoffWaitTimerId = null;
    }
    this.#awaitingHandoffSeq = null;
  }

  #completeHandoffCatchup(): void {
    this.#clearHandoffWait();
    if (
      this.#destroyed ||
      this.#host.getBroadcasterClientId() !== this.#host.localClientId
    ) {
      return;
    }
    const deferred = this.#deferredTransferProposals;
    this.#deferredTransferProposals = [];
    for (const item of deferred) {
      this.#enqueueBroadcasterProposal(item.envelope, item.proposerClientId);
    }
    if (!this.#reconnecting && !this.#disconnected) {
      this.#flushPendingConfirmations();
    }
    if (
      this.#host.persistenceMode === 'persisted' &&
      this.#lastSeq > this.#persistedSeq
    ) {
      this.#schedulePersistenceFlush();
    }
  }

  /**
   * Quiesces local broadcaster sequencing while a voluntary `broadcaster.transfer`
   * request is in flight so no split-epoch events are emitted under the retiring
   * epoch. Pass `null` if the transfer failed/was rejected to resume locally.
   */
  setBroadcasterTransferTarget(targetClientId: string | null): void {
    if (this.#destroyed) return;
    this.#transferTargetClientId = targetClientId;
    if (targetClientId !== null) {
      return;
    }
    const deferred = this.#deferredTransferProposals;
    this.#deferredTransferProposals = [];
    if (this.#host.getBroadcasterClientId() !== this.#host.localClientId) {
      return;
    }
    for (const item of deferred) {
      this.#enqueueBroadcasterProposal(item.envelope, item.proposerClientId);
    }
    if (!this.#reconnecting && !this.#disconnected) {
      this.#flushPendingConfirmations();
    }
  }

  onBroadcasterChanged(
    newBroadcasterClientId: string | null,
    options: { resync?: boolean; handoffLastSeq?: number } = {}
  ): void {
    if (this.#destroyed) return;

    const currentEpoch = this.#host.getEpoch();
    this.#highestSeenEpoch = Math.max(this.#highestSeenEpoch, currentEpoch);
    this.#deferredTransferProposals = [];
    this.#transferTargetClientId = null;
    this.#clearHandoffWait();

    if (newBroadcasterClientId === this.#host.localClientId) {
      this.#awaitingAuthoritativeSnapshot = false;
      this.#authoritativeSnapshotSourceClientId = null;
      this.#postSnapshotOrderedEvents = [];
      this.#futureEpochOrderedEvents = [];
      if (
        typeof options.handoffLastSeq === 'number' &&
        options.handoffLastSeq > this.#lastSeq
      ) {
        this.#awaitingHandoffSeq = options.handoffLastSeq;
        this.#handoffWaitTimerId = this.#host.clock.setTimeout(() => {
          this.#handoffWaitTimerId = null;
          this.#completeHandoffCatchup();
        }, 500);
      }
    } else if (
      newBroadcasterClientId &&
      this.#futureEpochOrderedEvents.length > 0
    ) {
      // Drain any early ordered.events from the newly confirmed broadcaster
      // that arrived over P2P before the epoch transition notice, and drop
      // any spoofed/stale entries from non-authoritative senders.
      const remaining: Array<{
        event: OrderedEventWire;
        fromClientId: string;
      }> = [];
      const ready: Array<{ event: OrderedEventWire; fromClientId: string }> =
        [];
      for (const item of this.#futureEpochOrderedEvents) {
        if (item.event.epoch < currentEpoch) {
          continue;
        }
        if (item.event.epoch === currentEpoch) {
          if (item.fromClientId === newBroadcasterClientId) {
            ready.push(item);
          }
          continue;
        }
        remaining.push(item);
      }
      this.#futureEpochOrderedEvents = remaining;
      ready.sort((a, b) => a.event.seq - b.event.seq);
      for (const item of ready) {
        const task = this.#handleMeshMessage(
          item.fromClientId,
          'ordered',
          item.event
        ).finally(() => {
          this.#pendingInbound.delete(task);
        });
        this.#pendingInbound.add(task);
      }
    }

    this.#syncSnapshotTimer();

    if (!this.#isReady && newBroadcasterClientId === this.#host.localClientId) {
      this.#markReady();
    } else if (
      (!this.#isReady ||
        (options.resync && this.#host.persistenceMode === 'p2p_only')) &&
      newBroadcasterClientId &&
      newBroadcasterClientId !== this.#host.localClientId
    ) {
      const req: SnapshotRequestWire = { kind: 'sync.snapshot_request' };
      this.#host.mesh.sendTo(newBroadcasterClientId, 'ordered', req);
    }

    if (this.#reconnecting || this.#disconnected) {
      return;
    }

    if (options.resync) {
      const syncMsg: CrdtSyncWire = {
        kind: 'crdt.sync',
        tree: serializeTreeNode(this.#root),
      };
      this.#host.mesh.broadcast('eventual', syncMsg);
    }

    if (
      this.#host.persistenceMode === 'persisted' &&
      newBroadcasterClientId === this.#host.localClientId
    ) {
      this.#persistenceBlocked = false;
      if (this.#lastSeq > this.#persistedSeq) {
        this.#schedulePersistenceFlush();
      }
    }

    this.#flushPendingConfirmations();
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#clearHandoffWait();
    this.#clearConfirmationWatchdog();
    this.#clearAllSenderEventualAckStates();
    this.#destroyed = true;
    this.#disconnected = true;
    this.#stopSnapshotTimer();
    for (const unsub of this.#unsubMesh) {
      unsub();
    }
    this.#unsubMesh = [];
    for (const pending of this.#pendingConfirmations.values()) {
      pending.reject(
        new RoomDisconnectedError('SharedState destroyed', 'ROOM_LEFT')
      );
    }
    this.#pendingConfirmations.clear();
    for (const pending of this.#pendingEventualConfirmations.values()) {
      pending.reject(
        new RoomDisconnectedError('SharedState destroyed', 'ROOM_LEFT')
      );
    }
    this.#pendingEventualConfirmations.clear();
    this.#processedEventualAcks.clear();
    this.#futureEventualOps.clear();
    this.#futureEventualOpIds.clear();
    this.#futureEventualOpCount = 0;
    this.#overflowedEventualPeers.clear();
    this.#futureTransientOps.clear();
    this.#futureTransientOpCount = 0;
    this.#futureOpFallbackPeerId = null;
    this.#clearFutureOpStallTimer();
    this.#committedOrderedEvents.clear();
    this.#unpersistedEvents.clear();
    this.#unpersistedOverflowed = false;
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
            case 'transaction':
              return (fn: (tx: StateNode<Record<string, unknown>>) => void) =>
                this.transaction(fn);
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
          case 'has':
            return (item: unknown) => this.hasAt(path, item);
          case 'set':
            return (value: unknown, options?: MutationOptions) =>
              this.mutate(
                'set',
                path,
                { value },
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'patch':
            return (partial: unknown, options?: MutationOptions) =>
              this.#mutatePatch(
                path,
                partial,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'push':
            return (item: unknown, options?: MutationOptions) =>
              this.#mutateListPush(
                path,
                item,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'unshift':
            return (item: unknown, options?: MutationOptions) =>
              this.#mutateListInsertAfter(
                path,
                null,
                item,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'insertAfter':
            return (
              anchorItem: unknown | null,
              item: unknown,
              options?: MutationOptions
            ) =>
              this.#mutateListInsertAfter(
                path,
                anchorItem,
                item,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'insertBefore':
            return (
              anchorItem: unknown | null,
              item: unknown,
              options?: MutationOptions
            ) =>
              this.#mutateListInsertBefore(
                path,
                anchorItem,
                item,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'insertAt':
            return (
              index: number,
              item: unknown,
              options?: MutationOptions
            ) =>
              this.#mutateListInsertAt(
                path,
                index,
                item,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'remove':
            return (item: unknown, options?: MutationOptions) =>
              this.#mutateRemove(
                path,
                item,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'removeAt':
            return (index: number, options?: MutationOptions) =>
              this.#mutateRemoveAt(
                path,
                index,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'setItem':
            return (
              item: unknown,
              nextValue: unknown,
              options?: MutationOptions
            ) =>
              this.#mutateListSetItem(
                path,
                item,
                nextValue,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'setAt':
            return (
              index: number,
              nextValue: unknown,
              options?: MutationOptions
            ) =>
              this.#mutateListSetAt(
                path,
                index,
                nextValue,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'moveAfter':
            return (
              item: unknown,
              anchorItem: unknown | null,
              options?: MutationOptions
            ) =>
              this.#mutateListMoveAfter(
                path,
                item,
                anchorItem,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'moveAt':
            return (
              fromIndex: number,
              toIndex: number,
              options?: MutationOptions
            ) =>
              this.#mutateListMoveAt(
                path,
                fromIndex,
                toIndex,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'pop':
            return (options?: MutationOptions) =>
              this.#mutateListPopOrShift(
                'list.pop',
                path,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'shift':
            return (options?: MutationOptions) =>
              this.#mutateListPopOrShift(
                'list.shift',
                path,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'clear':
            return (options?: MutationOptions) =>
              this.#mutateClear(
                path,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'add':
            return (deltaOrItem: unknown, options?: AddMutationOptions) =>
              this.#mutateAdd(
                path,
                deltaOrItem,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'setMax':
            return (value: number, options?: MutationOptions) =>
              this.#mutateBound(
                'setMax',
                path,
                value,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'setMin':
            return (value: number, options?: MutationOptions) =>
              this.#mutateBound(
                'setMin',
                path,
                value,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'toggle':
            return (options?: MutationOptions) =>
              this.#mutateToggle(
                path,
                options?.consistency ?? defaultConsistency,
                options
              );
          case 'delete':
            return (options?: MutationOptions) =>
              this.mutate(
                'delete',
                path,
                {},
                options?.consistency ?? defaultConsistency,
                options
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
          return {
            node: createEmptyNode(),
            ancestorTransient: bestAncestorTransient,
          };
        }
        return null;
      }
      const next = cursor.children.get(path[i]);
      if (!next) {
        if (bestAncestorTransient) {
          return {
            node: createEmptyNode(),
            ancestorTransient: bestAncestorTransient,
          };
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

  #inspectStrictAncestors(path: readonly string[]): {
    ancestorOrderedSeq: number;
    ancestorWriteStamp: VersionStamp | null;
  } {
    if (path.length === 0) {
      return { ancestorOrderedSeq: 0, ancestorWriteStamp: null };
    }
    let cursor: StateTreeNode | undefined = this.#root;
    let ancestorOrderedSeq = this.#root.orderedSeq;
    let ancestorWriteStamp = cloneStamp(this.#root.writeStamp);

    for (let i = 0; i < path.length - 1; i++) {
      const seg = path[i];
      if (!cursor || cursor.kind !== 'object' || !cursor.children) {
        break;
      }
      cursor = cursor.children.get(seg);
      if (!cursor) {
        break;
      }
      if (cursor.orderedSeq > ancestorOrderedSeq) {
        ancestorOrderedSeq = cursor.orderedSeq;
      }
      if (
        cursor.writeStamp &&
        (!ancestorWriteStamp ||
          compareVersion(cursor.writeStamp, ancestorWriteStamp) > 0)
      ) {
        ancestorWriteStamp = cloneStamp(cursor.writeStamp);
      }
    }

    return { ancestorOrderedSeq, ancestorWriteStamp };
  }

  #checkParentConflict(
    op: StateOpPayload,
    inFlightBatchStamp?: VersionStamp
  ): { code: StateConflictErrorCode; message: string } | null {
    if (op.path.length === 0) {
      return null;
    }
    const { ancestorOrderedSeq, ancestorWriteStamp } =
      this.#inspectStrictAncestors(op.path);
    if (
      ancestorOrderedSeq > op.baseSeq &&
      !(inFlightBatchStamp && ancestorOrderedSeq === inFlightBatchStamp.seq)
    ) {
      return {
        code: 'ANCESTOR_MODIFIED',
        message: `Conflict: ancestor of path "${op.path.join('.')}" was modified at a newer sequence`,
      };
    }
    if (
      op.parentStamp !== undefined &&
      ancestorWriteStamp !== null &&
      !(inFlightBatchStamp && stampsEqual(ancestorWriteStamp, inFlightBatchStamp)) &&
      (!op.parentStamp ||
        compareVersion(ancestorWriteStamp, op.parentStamp) > 0)
    ) {
      return {
        code: 'ANCESTOR_MODIFIED',
        message: `Conflict: ancestor of path "${op.path.join('.')}" was replaced`,
      };
    }
    return null;
  }

  #checkEventualAcceptance(
    op: StateOpPayload
  ): {
    status: 'conflict' | 'type_error';
    code?: StateConflictErrorCode;
    reason: string;
  } | null {
    if (op.op === 'batch') {
      const parentErr = this.#checkParentConflict(op);
      if (parentErr) {
        return {
          status: 'conflict',
          code: parentErr.code,
          reason: parentErr.message,
        };
      }
      for (const sub of op.ops ?? []) {
        const subErr = this.#checkEventualAcceptance(sub);
        if (subErr) {
          return subErr;
        }
      }
      return null;
    }

    const parentErr = this.#checkParentConflict(op);
    if (parentErr) {
      return {
        status: 'conflict',
        code: parentErr.code,
        reason: parentErr.message,
      };
    }

    const { effectiveOrderedSeq, existingNode } = this.#inspectAncestors(
      op.path
    );
    if (op.baseSeq < effectiveOrderedSeq) {
      return {
        status: 'conflict',
        code: 'ORDERED_SUPERSEDED',
        reason: `Conflict: path "${op.path.join('.')}" was modified by a newer ordered write`,
      };
    }
    if (
      (op.op === 'set' || op.op === 'delete') &&
      existingNode &&
      op.baseSeq < existingNode.maxOrderedSeq
    ) {
      return {
        status: 'conflict',
        code: 'ORDERED_SUPERSEDED',
        reason: `Conflict: descendant of path "${op.path.join('.')}" was modified by a newer ordered write`,
      };
    }

    const typeErr = this.#validateOp({ ...op, expectedVersion: undefined }, false);
    if (typeErr) {
      return { status: 'type_error', reason: typeErr };
    }
    return null;
  }

  #applyNodeParentStamp(
    node: StateTreeNode,
    op: StateOpPayload,
    overwrite: boolean
  ): void {
    if (op.path.length === 0 || op.parentStamp === undefined) {
      return;
    }
    if (overwrite || node.parentStamp === undefined) {
      node.parentStamp = cloneStamp(op.parentStamp);
    } else if (op.parentStamp !== null) {
      node.parentStamp = maxStamp(node.parentStamp, op.parentStamp);
    }
  }

  #inspectAncestors(path: readonly string[]): {
    effectiveOrderedSeq: number;
    effectiveWriteStamp: VersionStamp | null;
    effectiveLastModStamp: VersionStamp | null;
    effectiveTransientStamp: VersionStamp | null;
    existingNode: StateTreeNode | null;
  } {
    let cursor: StateTreeNode | undefined = this.#root;
    let effectiveOrderedSeq = this.#root.orderedSeq;
    let effectiveWriteStamp = this.#root.writeStamp;
    let effectiveLastModStamp = this.#root.writeStamp;
    let effectiveTransientStamp = this.#root.transient?.stamp ?? null;

    for (let i = 0; i < path.length; i++) {
      const seg = path[i];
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
      if (i === path.length - 1) {
        effectiveLastModStamp = maxStamp(
          effectiveWriteStamp,
          cursor.lastModStamp
        );
      } else {
        effectiveLastModStamp = maxStamp(
          effectiveLastModStamp,
          cursor.writeStamp
        );
      }
      if (
        cursor.transient &&
        (!effectiveTransientStamp ||
          compareVersion(cursor.transient.stamp, effectiveTransientStamp) > 0)
      ) {
        effectiveTransientStamp = cursor.transient.stamp;
      }
    }

    if (path.length === 0) {
      effectiveLastModStamp = this.#root.lastModStamp;
    }

    return {
      effectiveOrderedSeq,
      effectiveWriteStamp,
      effectiveLastModStamp,
      effectiveTransientStamp,
      existingNode: cursor ?? null,
    };
  }

  #ensurePathNodes(path: readonly string[]): StateTreeNode[] {
    const chain: StateTreeNode[] = [this.#root];
    let cursor = this.#root;
    for (const seg of path) {
      if (cursor.kind !== 'object' || !cursor.children) {
        clearNodePayload(cursor);
        cursor.kind = 'object';
        cursor.children = new Map();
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

  #updateTrackingUp(chain: StateTreeNode[], modStamp?: VersionStamp): void {
    const leaf = chain[chain.length - 1];
    if (modStamp) {
      leaf.lastModStamp = maxStamp(leaf.lastModStamp, modStamp);
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      recomputeNodeTracking(chain[i]);
    }
  }

  #ensureListNode(
    node: StateTreeNode,
    path: readonly string[]
  ): {
    positions: Record<string, ListPositionRecord>;
    itemMeta: Record<string, ListItemMeta>;
  } {
    if (node.kind !== 'list' || !node.positions || !node.itemMeta) {
      const defaultArr = readDefaultAt(this.#defaults, path);
      const init = buildListFromArray(
        Array.isArray(defaultArr) ? defaultArr : [],
        'default',
        ZERO_STAMP
      );
      clearNodePayload(node);
      node.kind = 'list';
      node.positions = init.positions;
      node.itemMeta = init.itemMeta;
    }
    return { positions: node.positions, itemMeta: node.itemMeta };
  }

  #ensureSetNode(
    node: StateTreeNode,
    path: readonly string[]
  ): Record<string, SetEntryRecord> {
    if (node.kind !== 'set' || !node.setEntries) {
      const defaultSet = readDefaultAt(this.#defaults, path);
      const entries =
        isSet(defaultSet)
          ? buildSetEntriesFromIterable(defaultSet, 'default', ZERO_STAMP)
          : {};
      clearNodePayload(node);
      node.kind = 'set';
      node.setEntries = entries;
    }
    return node.setEntries;
  }

  #populateNodeFromValue(
    node: StateTreeNode,
    rawValue: unknown,
    stamp: VersionStamp,
    isOrdered: boolean,
    opId: string,
    parentStamp?: VersionStamp | null
  ): void {
    const value = decodeWireValue(rawValue);
    clearTransientSubtree(node, stamp, isOrdered ? stamp.seq : undefined);
    node.writeStamp = stamp;
    if (parentStamp !== undefined) {
      node.parentStamp = cloneStamp(parentStamp);
    }
    node.lastModStamp = maxStamp(node.lastModStamp, stamp);
    if (isOrdered && stamp.seq > node.orderedSeq) {
      node.orderedSeq = stamp.seq;
    }

    if (isSet(value)) {
      const entries = buildSetEntriesFromIterable(value, opId, stamp);
      // Preserve any add-tags strictly newer than this set stamp (out-of-order eventual convergence).
      if (node.setEntries) {
        for (const [k, existing] of Object.entries(node.setEntries)) {
          for (const [tag, tagStamp] of Object.entries(existing.tags)) {
            if (compareVersion(tagStamp, stamp) > 0) {
              if (!entries[k]) {
                entries[k] = { value: cloneValue(existing.value), tags: {} };
              }
              entries[k].tags[tag] = cloneValue(tagStamp);
            }
          }
        }
      }
      clearNodePayload(node);
      node.kind = 'set';
      node.setEntries = entries;
    } else if (isPlainObject(value)) {
      const existingChildren =
        node.kind === 'object' && node.children
          ? node.children
          : new Map<string, StateTreeNode>();
      const nextChildren = new Map<string, StateTreeNode>();

      for (const [k, existingChild] of existingChildren) {
        if (pruneIncompatibleSubtree(existingChild, stamp)) {
          nextChildren.set(k, existingChild);
        }
      }

      for (const [k, v] of Object.entries(value)) {
        const existingChild = nextChildren.get(k);
        if (
          existingChild &&
          existingChild.writeStamp &&
          compareVersion(existingChild.writeStamp, stamp) > 0 &&
          isNodeCompatibleWithAncestorStamp(existingChild, stamp)
        ) {
          continue;
        }
        const child = createEmptyNode();
        this.#populateNodeFromValue(
          child,
          v,
          stamp,
          isOrdered,
          `${opId}.${k}`,
          stamp
        );
        nextChildren.set(k, child);
      }

      clearNodePayload(node);
      node.kind = 'object';
      node.children = nextChildren;
    } else if (Array.isArray(value)) {
      const { positions, itemMeta } = buildListFromArray(value, opId, stamp);
      // Preserve any list elements inserted strictly after this set stamp.
      if (node.positions && node.itemMeta) {
        for (const [posId, pos] of Object.entries(node.positions)) {
          if (compareVersion(pos.insertStamp, stamp) > 0) {
            positions[posId] = cloneValue(pos);
            if (node.itemMeta[pos.itemId]) {
              itemMeta[pos.itemId] = cloneValue(node.itemMeta[pos.itemId]);
            }
          }
        }
      }
      clearNodePayload(node);
      node.kind = 'list';
      node.positions = positions;
      node.itemMeta = itemMeta;
    } else {
      const survivingAdds: Record<string, AddOpRecord> = {};
      if (node.adds) {
        for (const [id, rec] of Object.entries(node.adds)) {
          if (compareVersion(rec.stamp, stamp) > 0) {
            survivingAdds[id] = rec;
          }
        }
      }
      const survivingMax =
        node.boundMax && compareVersion(node.boundMax.stamp, stamp) > 0
          ? node.boundMax
          : undefined;
      const survivingMin =
        node.boundMin && compareVersion(node.boundMin.stamp, stamp) > 0
          ? node.boundMin
          : undefined;
      clearNodePayload(node);
      node.kind = 'primitive';
      node.baseValue = cloneValue(value);
      node.adds = survivingAdds;
      if (survivingMax) node.boundMax = survivingMax;
      if (survivingMin) node.boundMin = survivingMin;
    }

    recomputeNodeTracking(node);
  }

  #materializeNode(
    node: StateTreeNode,
    defaultVal: unknown,
    ignoreTransient: boolean = false
  ): unknown {
    if (!ignoreTransient && node.transient) {
      if (node.transient.deleted) {
        return undefined;
      }
      return decodeWireValue(node.transient.value);
    }

    if (node.kind === 'deleted') {
      return undefined;
    }
    if (node.kind === 'empty') {
      if (Array.isArray(defaultVal)) {
        const cloned = cloneValue(defaultVal);
        for (let i = 0; i < cloned.length; i++) {
          this.#registerItemId(cloned[i], `default:${i}`);
        }
        return cloned;
      }
      return defaultVal;
    }
    if (node.kind === 'primitive') {
      const adds = node.adds ? Object.values(node.adds) : [];
      let val = cloneValue(node.baseValue);
      if (adds.length > 0) {
        let sum = typeof val === 'number' ? val : 0;
        for (const rec of adds) {
          sum += rec.delta;
        }
        val = sum;
      }
      if (node.boundMax && (typeof val === 'number' || val === undefined)) {
        val =
          typeof val === 'number'
            ? Math.max(val, node.boundMax.value)
            : node.boundMax.value;
      }
      if (node.boundMin && (typeof val === 'number' || val === undefined)) {
        val =
          typeof val === 'number'
            ? Math.min(val, node.boundMin.value)
            : node.boundMin.value;
      }
      return val;
    }
    if (node.kind === 'list') {
      const entries = materializeListRecords(
        node.positions ?? {},
        node.itemMeta ?? {}
      );
      return entries.map((e) => {
        const cloned = cloneValue(e.value);
        this.#registerItemId(cloned, e.itemId);
        return cloned;
      });
    }
    if (node.kind === 'set') {
      const out = new Set<unknown>();
      if (node.setEntries) {
        for (const entry of Object.values(node.setEntries)) {
          if (Object.keys(entry.tags).length > 0) {
            out.add(cloneValue(entry.value));
          }
        }
      }
      return out;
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
    meta: StateChangeMeta,
    suppressNotify: boolean = false
  ): { applied: boolean; result?: unknown; notifications?: Array<{ path: string[]; meta: StateChangeMeta; includeDescendants: boolean }> } {
    if (op.op === 'batch') {
      const subOps = op.ops ?? [];
      const notifications: Array<{
        path: string[];
        meta: StateChangeMeta;
        includeDescendants: boolean;
      }> = [];
      let anyApplied = false;
      for (const sub of subOps) {
        const subMeta: StateChangeMeta = {
          ...meta,
          op: sub.op,
          ...(sub.item !== undefined ? { item: cloneValue(sub.item) } : {}),
          ...(sub.delta !== undefined ? { delta: sub.delta } : {}),
          ...(sub.value !== undefined
            ? { value: decodeWireValue(sub.value) }
            : {}),
        };
        const res = this.#applyCommittedOp(sub, stamp, isOrdered, subMeta, true);
        if (res.applied) {
          anyApplied = true;
          if (res.notifications) {
            notifications.push(...res.notifications);
          }
        }
      }
      if (!suppressNotify) {
        for (const n of notifications) {
          this.#notifyChange(n.path, n.meta, n.includeDescendants);
        }
      }
      return { applied: anyApplied, notifications };
    }

    const { effectiveOrderedSeq, effectiveWriteStamp, existingNode } =
      this.#inspectAncestors(op.path);

    if (!isOrdered) {
      if (this.#checkParentConflict(op) !== null) {
        return { applied: false };
      }
      if (stamp.seq < effectiveOrderedSeq) {
        return { applied: false };
      }
      if (
        (op.op === 'set' || op.op === 'delete') &&
        existingNode &&
        stamp.seq < existingNode.maxOrderedSeq
      ) {
        return { applied: false };
      }
    }

    const emitOrCollect = (
      changedPath: string[],
      changeMeta: StateChangeMeta,
      includeDescendants: boolean,
      result?: unknown
    ) => {
      if (suppressNotify) {
        return {
          applied: true,
          result,
          notifications: [
            { path: changedPath, meta: changeMeta, includeDescendants },
          ],
        };
      }
      this.#notifyChange(changedPath, changeMeta, includeDescendants);
      return { applied: true, result };
    };

    if (op.op === 'set') {
      if (
        !isOrdered &&
        effectiveWriteStamp &&
        compareVersion(stamp, effectiveWriteStamp) <= 0
      ) {
        return { applied: false };
      }
      if (
        isOrdered &&
        existingNode?.writeStamp &&
        compareVersion(existingNode.writeStamp, stamp) > 0
      ) {
        const decoded = decodeWireValue(op.value);
        if (!isPlainObject(decoded) && !Array.isArray(decoded) && !isSet(decoded)) {
          // A causally newer eventual write on top of this same (or later) seq
          // already merged (e.g. via crdt.sync); advance orderedSeq without
          // clobbering the newer primitive value.
          const chain = this.#ensurePathNodes(op.path);
          const node = chain[chain.length - 1];
          if (stamp.seq > node.orderedSeq) {
            node.orderedSeq = stamp.seq;
          }
          this.#updateTrackingUp(chain, stamp);
          return { applied: false };
        }
      }
      const chain = this.#ensurePathNodes(op.path);
      const node = chain[chain.length - 1];
      this.#populateNodeFromValue(
        node,
        op.value,
        stamp,
        isOrdered,
        op.opId,
        op.path.length > 0 ? op.parentStamp : undefined
      );
      this.#updateTrackingUp(chain, stamp);
      return emitOrCollect(op.path, meta, true);
    }

    if (op.op === 'delete') {
      if (
        !isOrdered &&
        effectiveWriteStamp &&
        compareVersion(stamp, effectiveWriteStamp) <= 0
      ) {
        return { applied: false };
      }
      if (
        isOrdered &&
        existingNode?.writeStamp &&
        compareVersion(existingNode.writeStamp, stamp) > 0
      ) {
        const chain = this.#ensurePathNodes(op.path);
        const node = chain[chain.length - 1];
        if (stamp.seq > node.orderedSeq) {
          node.orderedSeq = stamp.seq;
        }
        this.#updateTrackingUp(chain, stamp);
        return { applied: false };
      }
      const chain = this.#ensurePathNodes(op.path);
      const node = chain[chain.length - 1];
      clearTransientSubtree(node, stamp, isOrdered ? stamp.seq : undefined);
      clearNodePayload(node);
      node.kind = 'deleted';
      node.writeStamp = stamp;
      this.#applyNodeParentStamp(node, op, true);
      if (isOrdered && stamp.seq > node.orderedSeq) {
        node.orderedSeq = stamp.seq;
      }
      this.#updateTrackingUp(chain, stamp);
      return emitOrCollect(op.path, meta, true);
    }

    if (op.op === 'add') {
      const delta = typeof op.delta === 'number' ? op.delta : 0;
      if (
        !isOrdered &&
        effectiveWriteStamp &&
        compareVersion(stamp, effectiveWriteStamp) <= 0
      ) {
        return { applied: false };
      }
      if (this.#validateOp({ ...op, expectedVersion: undefined }, false) !== null) {
        return { applied: false };
      }
      const chain = this.#ensurePathNodes(op.path);
      const node = chain[chain.length - 1];
      clearTransientSubtree(node, stamp, isOrdered ? stamp.seq : undefined);

      // Clamped ordered add evaluates deterministically against current committed value.
      if (isOrdered && (op.min !== undefined || op.max !== undefined)) {
        const curVal = this.#getCommittedValue(op.path);
        let next = (typeof curVal === 'number' ? curVal : 0) + delta;
        if (op.min !== undefined) next = Math.max(op.min, next);
        if (op.max !== undefined) next = Math.min(op.max, next);
        clearNodePayload(node);
        node.kind = 'primitive';
        node.baseValue = next;
        node.writeStamp = stamp;
        if (stamp.seq > node.orderedSeq) node.orderedSeq = stamp.seq;
        this.#applyNodeParentStamp(node, op, true);
        this.#updateTrackingUp(chain, stamp);
        return emitOrCollect(op.path, { ...meta, value: next }, false);
      }

      if (node.adds && node.adds[op.opId]) {
        return { applied: false };
      }
      if (node.kind !== 'primitive') {
        const defaultNum = readDefaultAt(this.#defaults, op.path);
        clearNodePayload(node);
        node.kind = 'primitive';
        node.baseValue = typeof defaultNum === 'number' ? defaultNum : 0;
      }
      if (!node.adds) {
        node.adds = {};
      }
      node.adds[op.opId] = { delta, stamp };
      this.#applyNodeParentStamp(node, op, false);
      if (isOrdered && stamp.seq > node.orderedSeq) {
        node.orderedSeq = stamp.seq;
      }
      this.#updateTrackingUp(chain, stamp);
      return emitOrCollect(op.path, meta, false);
    }

    if (op.op === 'setMax' || op.op === 'setMin') {
      const val = typeof op.value === 'number' ? op.value : NaN;
      if (!Number.isFinite(val)) return { applied: false };
      if (
        !isOrdered &&
        effectiveWriteStamp &&
        compareVersion(stamp, effectiveWriteStamp) <= 0
      ) {
        return { applied: false };
      }
      if (this.#validateOp({ ...op, expectedVersion: undefined }, false) !== null) {
        return { applied: false };
      }
      const chain = this.#ensurePathNodes(op.path);
      const node = chain[chain.length - 1];
      clearTransientSubtree(node, stamp, isOrdered ? stamp.seq : undefined);
      if (node.kind !== 'primitive') {
        const defaultNum = readDefaultAt(this.#defaults, op.path);
        clearNodePayload(node);
        node.kind = 'primitive';
        if (typeof defaultNum === 'number') {
          node.baseValue = defaultNum;
        }
      }
      if (op.op === 'setMax') {
        if (!node.boundMax || val > node.boundMax.value) {
          node.boundMax = { value: val, stamp };
        }
      } else {
        if (!node.boundMin || val < node.boundMin.value) {
          node.boundMin = { value: val, stamp };
        }
      }
      this.#applyNodeParentStamp(node, op, false);
      if (isOrdered && stamp.seq > node.orderedSeq) {
        node.orderedSeq = stamp.seq;
      }
      this.#updateTrackingUp(chain, stamp);
      return emitOrCollect(op.path, meta, false);
    }

    if (op.op === 'toggle') {
      if (!isOrdered) return { applied: false };
      if (this.#validateOp({ ...op, expectedVersion: undefined }, false) !== null) {
        return { applied: false };
      }
      const curVal = this.#getCommittedValue(op.path);
      const next = !curVal;
      const chain = this.#ensurePathNodes(op.path);
      const node = chain[chain.length - 1];
      clearTransientSubtree(node, stamp, stamp.seq);
      clearNodePayload(node);
      node.kind = 'primitive';
      node.baseValue = next;
      node.writeStamp = stamp;
      this.#applyNodeParentStamp(node, op, true);
      if (stamp.seq > node.orderedSeq) node.orderedSeq = stamp.seq;
      this.#updateTrackingUp(chain, stamp);
      return emitOrCollect(op.path, { ...meta, value: next }, false);
    }

    if (op.op === 'push' || op.op === 'list.insert') {
      if (
        !isOrdered &&
        effectiveWriteStamp &&
        compareVersion(stamp, effectiveWriteStamp) <= 0
      ) {
        return { applied: false };
      }
      if (this.#validateOp({ ...op, expectedVersion: undefined }, false) !== null) {
        return { applied: false };
      }
      const chain = this.#ensurePathNodes(op.path);
      const node = chain[chain.length - 1];
      const { positions, itemMeta } = this.#ensureListNode(node, op.path);
      const itemId = op.itemId ?? op.opId;
      if (positions[itemId]) {
        return { applied: false };
      }
      clearTransientSubtree(node, stamp, isOrdered ? stamp.seq : undefined);

      let afterPosId: string | null;
      const atTail = op.op === 'push' ? true : Boolean(op.atTail);
      if (op.op === 'push' && isOrdered) {
        // Ordered push always appends after the current live tail deterministically.
        const live = materializeListRecords(positions, itemMeta);
        afterPosId = live.length > 0 ? live[live.length - 1].posId : null;
      } else if (op.afterPosId !== undefined) {
        afterPosId = op.afterPosId;
      } else if (op.afterItemId) {
        afterPosId = itemMeta[op.afterItemId]?.activePosId ?? op.afterItemId;
      } else {
        afterPosId = null;
      }

      const clonedItem = cloneValue(op.item);
      positions[itemId] = {
        posId: itemId,
        itemId,
        afterPosId,
        atTail,
        insertStamp: stamp,
      };
      const existingMeta = itemMeta[itemId];
      if (!existingMeta) {
        itemMeta[itemId] = {
          value: clonedItem,
          valueStamp: stamp,
          activePosId: itemId,
          moveStamp: stamp,
        };
      } else if (compareVersion(stamp, existingMeta.valueStamp) > 0) {
        existingMeta.value = clonedItem;
        existingMeta.valueStamp = stamp;
      }
      if (isOrdered && stamp.seq > node.orderedSeq) {
        node.orderedSeq = stamp.seq;
      }
      this.#applyNodeParentStamp(node, op, false);
      this.#updateTrackingUp(chain, stamp);
      const notifyItem = cloneValue(op.item);
      this.#registerItemId(notifyItem, itemId);
      return emitOrCollect(op.path, { ...meta, item: notifyItem }, false);
    }

    if (op.op === 'list.remove') {
      if (
        !isOrdered &&
        effectiveWriteStamp &&
        compareVersion(stamp, effectiveWriteStamp) <= 0
      ) {
        return { applied: false };
      }
      if (this.#validateOp({ ...op, expectedVersion: undefined }, false) !== null) {
        return { applied: false };
      }
      const itemId = op.itemId;
      if (!itemId) return { applied: false };
      const chain = this.#ensurePathNodes(op.path);
      const node = chain[chain.length - 1];
      const { itemMeta } = this.#ensureListNode(node, op.path);
      clearTransientSubtree(node, stamp, isOrdered ? stamp.seq : undefined);
      const target = itemMeta[itemId];
      if (target) {
        if (target.deleted) {
          return { applied: false };
        }
        target.deleted = true;
        target.deleteStamp = stamp;
      } else {
        // Out-of-order tombstone: record deletion so a late insert stays tombstoned.
        itemMeta[itemId] = {
          value: undefined,
          valueStamp: ZERO_STAMP,
          activePosId: itemId,
          moveStamp: ZERO_STAMP,
          deleted: true,
          deleteStamp: stamp,
        };
      }
      if (isOrdered && stamp.seq > node.orderedSeq) {
        node.orderedSeq = stamp.seq;
      }
      this.#updateTrackingUp(chain, stamp);
      return emitOrCollect(
        op.path,
        { ...meta, item: target ? cloneValue(target.value) : undefined },
        false
      );
    }

    if (op.op === 'list.setItem') {
      if (
        !isOrdered &&
        effectiveWriteStamp &&
        compareVersion(stamp, effectiveWriteStamp) <= 0
      ) {
        return { applied: false };
      }
      if (this.#validateOp({ ...op, expectedVersion: undefined }, false) !== null) {
        return { applied: false };
      }
      const itemId = op.itemId;
      if (!itemId) return { applied: false };
      const chain = this.#ensurePathNodes(op.path);
      const node = chain[chain.length - 1];
      const { itemMeta } = this.#ensureListNode(node, op.path);
      const target = itemMeta[itemId];
      if (!target) return { applied: false };
      if (!isOrdered && compareVersion(stamp, target.valueStamp) <= 0) {
        return { applied: false };
      }
      clearTransientSubtree(node, stamp, isOrdered ? stamp.seq : undefined);
      target.value = cloneValue(op.value);
      target.valueStamp = stamp;
      if (isOrdered && stamp.seq > node.orderedSeq) {
        node.orderedSeq = stamp.seq;
      }
      this.#updateTrackingUp(chain, stamp);
      const notifyVal = cloneValue(op.value);
      this.#registerItemId(notifyVal, itemId);
      return emitOrCollect(
        op.path,
        { ...meta, item: notifyVal, value: notifyVal },
        false
      );
    }

    if (op.op === 'list.move') {
      if (
        !isOrdered &&
        effectiveWriteStamp &&
        compareVersion(stamp, effectiveWriteStamp) <= 0
      ) {
        return { applied: false };
      }
      if (this.#validateOp({ ...op, expectedVersion: undefined }, false) !== null) {
        return { applied: false };
      }
      const itemId = op.itemId;
      if (!itemId) return { applied: false };
      const chain = this.#ensurePathNodes(op.path);
      const node = chain[chain.length - 1];
      const { positions, itemMeta } = this.#ensureListNode(node, op.path);
      const target = itemMeta[itemId];
      if (!target || positions[op.opId]) return { applied: false };
      clearTransientSubtree(node, stamp, isOrdered ? stamp.seq : undefined);

      let afterPosId: string | null;
      if (op.afterPosId !== undefined) {
        afterPosId = op.afterPosId;
      } else if (op.afterItemId) {
        afterPosId = itemMeta[op.afterItemId]?.activePosId ?? op.afterItemId;
      } else {
        afterPosId = null;
      }

      // Immutable new position node guarantees the afterPosId tree is strictly acyclic!
      positions[op.opId] = {
        posId: op.opId,
        itemId,
        afterPosId,
        atTail: false,
        insertStamp: stamp,
      };
      if (isOrdered || compareVersion(stamp, target.moveStamp) > 0) {
        target.activePosId = op.opId;
        target.moveStamp = stamp;
      }
      if (isOrdered && stamp.seq > node.orderedSeq) {
        node.orderedSeq = stamp.seq;
      }
      this.#updateTrackingUp(chain, stamp);
      const notifyItem = cloneValue(target.value);
      this.#registerItemId(notifyItem, itemId);
      return emitOrCollect(op.path, { ...meta, item: notifyItem }, false);
    }

    if (op.op === 'list.pop' || op.op === 'list.shift') {
      if (!isOrdered) return { applied: false };
      if (this.#validateOp({ ...op, expectedVersion: undefined }, false) !== null) {
        return { applied: false };
      }
      const chain = this.#ensurePathNodes(op.path);
      const node = chain[chain.length - 1];
      const { positions, itemMeta } = this.#ensureListNode(node, op.path);
      const live = materializeListRecords(positions, itemMeta);
      if (live.length === 0) {
        return { applied: false, result: undefined };
      }
      const chosen =
        op.op === 'list.pop' ? live[live.length - 1] : live[0];
      clearTransientSubtree(node, stamp, stamp.seq);
      const target = itemMeta[chosen.itemId];
      target.deleted = true;
      target.deleteStamp = stamp;
      if (stamp.seq > node.orderedSeq) {
        node.orderedSeq = stamp.seq;
      }
      this.#updateTrackingUp(chain, stamp);
      const removedVal = cloneValue(target.value);
      return emitOrCollect(
        op.path,
        { ...meta, item: removedVal },
        false,
        removedVal
      );
    }

    if (op.op === 'set.add') {
      if (
        !isOrdered &&
        effectiveWriteStamp &&
        compareVersion(stamp, effectiveWriteStamp) <= 0
      ) {
        return { applied: false };
      }
      if (this.#validateOp({ ...op, expectedVersion: undefined }, false) !== null) {
        return { applied: false };
      }
      const chain = this.#ensurePathNodes(op.path);
      const node = chain[chain.length - 1];
      const entries = this.#ensureSetNode(node, op.path);
      const decoded = decodeWireValue(op.item);
      const key = canonicalKey(decoded);
      if (!entries[key]) {
        entries[key] = { value: cloneValue(decoded), tags: {} };
      }
      if (entries[key].tags[op.opId]) {
        return { applied: false };
      }
      clearTransientSubtree(node, stamp, isOrdered ? stamp.seq : undefined);
      entries[key].tags[op.opId] = stamp;
      if (isOrdered && stamp.seq > node.orderedSeq) {
        node.orderedSeq = stamp.seq;
      }
      this.#applyNodeParentStamp(node, op, false);
      this.#updateTrackingUp(chain, stamp);
      return emitOrCollect(op.path, { ...meta, item: cloneValue(decoded) }, false);
    }

    if (op.op === 'set.remove') {
      if (
        !isOrdered &&
        effectiveWriteStamp &&
        compareVersion(stamp, effectiveWriteStamp) <= 0
      ) {
        return { applied: false };
      }
      if (this.#validateOp({ ...op, expectedVersion: undefined }, false) !== null) {
        return { applied: false };
      }
      const chain = this.#ensurePathNodes(op.path);
      const node = chain[chain.length - 1];
      const entries = this.#ensureSetNode(node, op.path);
      const decoded = decodeWireValue(op.item);
      const key = canonicalKey(decoded);
      const entry = entries[key];
      if (!entry) return { applied: false };
      clearTransientSubtree(node, stamp, isOrdered ? stamp.seq : undefined);
      let removedAny = false;
      if (isOrdered && (!op.observedTags || op.observedTags.length === 0)) {
        // Ordered remove with no prior local tags removes current entry cleanly.
        if (Object.keys(entry.tags).length > 0) {
          entry.tags = {};
          removedAny = true;
        }
      } else {
        for (const tag of op.observedTags ?? []) {
          if (tag in entry.tags) {
            delete entry.tags[tag];
            removedAny = true;
          }
        }
      }
      if (Object.keys(entry.tags).length === 0) {
        delete entries[key];
      }
      if (!removedAny) return { applied: false };
      if (isOrdered && stamp.seq > node.orderedSeq) {
        node.orderedSeq = stamp.seq;
      }
      this.#applyNodeParentStamp(node, op, false);
      this.#updateTrackingUp(chain, stamp);
      return emitOrCollect(op.path, { ...meta, item: cloneValue(decoded) }, false);
    }

    if (op.op === 'set.clear') {
      if (
        !isOrdered &&
        effectiveWriteStamp &&
        compareVersion(stamp, effectiveWriteStamp) <= 0
      ) {
        return { applied: false };
      }
      if (this.#validateOp({ ...op, expectedVersion: undefined }, false) !== null) {
        return { applied: false };
      }
      const chain = this.#ensurePathNodes(op.path);
      const node = chain[chain.length - 1];
      const entries = this.#ensureSetNode(node, op.path);
      clearTransientSubtree(node, stamp, isOrdered ? stamp.seq : undefined);
      let removedAny = false;
      const observedByKey = op.observedByKey ?? {};
      for (const [key, tags] of Object.entries(observedByKey)) {
        const entry = entries[key];
        if (!entry) continue;
        for (const tag of tags) {
          if (tag in entry.tags) {
            delete entry.tags[tag];
            removedAny = true;
          }
        }
        if (Object.keys(entry.tags).length === 0) {
          delete entries[key];
        }
      }
      if (!removedAny) return { applied: false };
      if (isOrdered && stamp.seq > node.orderedSeq) {
        node.orderedSeq = stamp.seq;
      }
      this.#updateTrackingUp(chain, stamp);
      return emitOrCollect(op.path, meta, false);
    }

    return { applied: false };
  }

  #applyEventualOp(op: StateOpPayload, meta: StateChangeMeta): boolean {
    if (this.#appliedEventualOps.has(op.opId)) {
      return false;
    }
    this.#appliedEventualOps.add(op.opId);
    this.#host.hlc.receive(op.hlc);
    const stamp: VersionStamp = { seq: op.baseSeq, hlc: op.hlc };
    return this.#applyCommittedOp(op, stamp, false, meta).applied;
  }

  #bufferFutureEventualOp(
    op: StateOpPayload,
    meta: StateChangeMeta,
    fromClientId: string,
    evSeq?: number,
    minPendingEvSeq?: number
  ): void {
    if (
      this.#appliedEventualOps.has(op.opId) ||
      this.#futureEventualOpIds.has(op.opId)
    ) {
      return;
    }
    if (this.#futureEventualOpCount >= this.#maxFutureEventualOps) {
      let maxSeq = -1;
      for (const seq of this.#futureEventualOps.keys()) {
        if (seq > maxSeq) maxSeq = seq;
      }
      if (op.baseSeq >= maxSeq) {
        this.#recordEventualOverflow(fromClientId, op.baseSeq);
        return;
      }
      const maxBucket = this.#futureEventualOps.get(maxSeq);
      const dropped = maxBucket?.pop();
      if (dropped) {
        this.#futureEventualOpIds.delete(dropped.op.opId);
        this.#futureEventualOpCount -= 1;
        this.#recordEventualOverflow(
          dropped.meta.fromClientId ?? fromClientId,
          dropped.op.baseSeq
        );
      }
      if (maxBucket && maxBucket.length === 0) {
        this.#futureEventualOps.delete(maxSeq);
      }
    }
    let bucket = this.#futureEventualOps.get(op.baseSeq);
    if (!bucket) {
      bucket = [];
      this.#futureEventualOps.set(op.baseSeq, bucket);
    }
    bucket.push({ op, meta, evSeq, minPendingEvSeq });
    this.#futureEventualOpIds.add(op.opId);
    this.#futureEventualOpCount += 1;
    this.#futureOpFallbackPeerId = fromClientId;
    this.#scheduleFutureOpStallCheck();
  }

  #recordEventualOverflow(peerId: string, baseSeq: number): void {
    // Track the lowest dropped baseSeq per peer and defer requesting a sync
    // until our ordered lastSeq actually reaches that seq. That guarantees full
    // recovery for legitimate bursts once we reach that seq, while avoiding
    // unnecessary syncs if a buggy peer floods bogus unreachable future seqs.
    const prev = this.#overflowedEventualPeers.get(peerId);
    if (prev === undefined || baseSeq < prev) {
      this.#overflowedEventualPeers.set(peerId, baseSeq);
    }
  }

  #bufferFutureTransientOp(
    op: StateOpPayload,
    meta: StateChangeMeta,
    fromClientId: string
  ): void {
    let bucket = this.#futureTransientOps.get(op.baseSeq);
    if (op.op === 'set' || op.op === 'delete') {
      const key = encodePath(op.path);
      const existing = bucket?.latestByPath.get(key);
      if (existing) {
        if (compareHlc(op.hlc, existing.op.hlc) > 0) {
          bucket!.latestByPath.set(key, { op, meta });
        }
        this.#futureOpFallbackPeerId = fromClientId;
        this.#scheduleFutureOpStallCheck();
        return;
      }
    }
    if (this.#futureTransientOpCount >= MAX_FUTURE_TRANSIENT_OPS) {
      let maxSeq = -1;
      for (const seq of this.#futureTransientOps.keys()) {
        if (seq > maxSeq) maxSeq = seq;
      }
      if (op.baseSeq >= maxSeq) {
        return;
      }
      const maxBucket = this.#futureTransientOps.get(maxSeq);
      if (maxBucket) {
        if (maxBucket.ordered.length > 0) {
          maxBucket.ordered.pop();
          this.#futureTransientOpCount -= 1;
        } else if (maxBucket.latestByPath.size > 0) {
          const firstKey = maxBucket.latestByPath.keys().next().value;
          if (firstKey !== undefined) {
            maxBucket.latestByPath.delete(firstKey);
            this.#futureTransientOpCount -= 1;
          }
        }
        if (
          maxBucket.ordered.length === 0 &&
          maxBucket.latestByPath.size === 0
        ) {
          this.#futureTransientOps.delete(maxSeq);
        }
      }
    }
    if (!bucket) {
      bucket = { latestByPath: new Map(), ordered: [] };
      this.#futureTransientOps.set(op.baseSeq, bucket);
    }
    if (op.op === 'set' || op.op === 'delete') {
      bucket.latestByPath.set(encodePath(op.path), { op, meta });
    } else {
      bucket.ordered.push({ op, meta });
    }
    this.#futureTransientOpCount += 1;
    this.#futureOpFallbackPeerId = fromClientId;
    this.#scheduleFutureOpStallCheck();
  }

  #clearFutureOpStallTimer(): void {
    if (this.#futureOpStallTimerId !== null) {
      this.#host.clock.clearTimeout(this.#futureOpStallTimerId);
      this.#futureOpStallTimerId = null;
    }
  }

  #scheduleFutureOpStallCheck(): void {
    if (
      this.#destroyed ||
      this.#futureOpStallTimerId !== null ||
      (this.#futureEventualOps.size === 0 &&
        this.#futureTransientOps.size === 0)
    ) {
      return;
    }
    this.#futureOpStallTimerId = this.#host.clock.setTimeout(() => {
      this.#futureOpStallTimerId = null;
      if (
        this.#destroyed ||
        (this.#futureEventualOps.size === 0 &&
          this.#futureTransientOps.size === 0)
      ) {
        return;
      }
      const broadcasterId = this.#host.getBroadcasterClientId();
      const target =
        broadcasterId &&
        broadcasterId !== this.#host.localClientId &&
        this.#host.mesh.isPeerReady(broadcasterId)
          ? broadcasterId
          : this.#futureOpFallbackPeerId &&
              this.#futureOpFallbackPeerId !== this.#host.localClientId &&
              this.#host.mesh.isPeerReady(this.#futureOpFallbackPeerId)
            ? this.#futureOpFallbackPeerId
            : null;
      if (target) {
        const req: SnapshotRequestWire = { kind: 'sync.snapshot_request' };
        this.#host.mesh.sendTo(target, 'ordered', req);
      }
    }, FUTURE_OP_STALL_TIMEOUT_MS);
  }

  #drainFutureOps(): void {
    if (
      this.#futureEventualOps.size === 0 &&
      this.#futureTransientOps.size === 0 &&
      this.#overflowedEventualPeers.size === 0
    ) {
      return;
    }
    const readySeqSet = new Set<number>();
    for (const seq of this.#futureEventualOps.keys()) {
      if (seq <= this.#lastSeq) {
        readySeqSet.add(seq);
      }
    }
    for (const seq of this.#futureTransientOps.keys()) {
      if (seq <= this.#lastSeq) {
        readySeqSet.add(seq);
      }
    }
    const readySeqs = Array.from(readySeqSet).sort((a, b) => a - b);
    for (const seq of readySeqs) {
      const evBucket = this.#futureEventualOps.get(seq);
      if (evBucket) {
        this.#futureEventualOps.delete(seq);
        evBucket.sort((a, b) => compareHlc(a.op.hlc, b.op.hlc));
        for (const entry of evBucket) {
          this.#futureEventualOpIds.delete(entry.op.opId);
          this.#futureEventualOpCount = Math.max(
            0,
            this.#futureEventualOpCount - 1
          );
          const isLocalBroadcaster =
            this.#host.getBroadcasterClientId() === this.#host.localClientId &&
            this.#transferTargetClientId === null &&
            (this.#awaitingHandoffSeq === null ||
              this.#lastSeq >= this.#awaitingHandoffSeq);
          if (
            isLocalBroadcaster &&
            entry.meta.fromClientId &&
            entry.meta.fromClientId !== this.#host.localClientId
          ) {
            this.#processBroadcasterEventualOp(
              entry.op,
              entry.meta,
              entry.meta.fromClientId,
              entry.evSeq,
              entry.minPendingEvSeq
            );
          } else {
            this.#applyEventualOp(entry.op, entry.meta);
          }
        }
      }
      const trBucket = this.#futureTransientOps.get(seq);
      if (trBucket) {
        this.#futureTransientOps.delete(seq);
        const entries = [
          ...trBucket.latestByPath.values(),
          ...trBucket.ordered,
        ];
        entries.sort((a, b) => compareHlc(a.op.hlc, b.op.hlc));
        this.#futureTransientOpCount = Math.max(
          0,
          this.#futureTransientOpCount - entries.length
        );
        for (const entry of entries) {
          this.#applyTransientOp(entry.op, entry.meta);
        }
      }
    }

    // If any future eventual ops were dropped at the buffer cap for a seq we have
    // now reached, request a full snapshot merge from the affected peer(s) (or
    // broadcaster fallback) so every dropped eventual op is guaranteed to recover.
    if (this.#overflowedEventualPeers.size > 0) {
      let requestedBroadcasterFallback = false;
      for (const [peerId, droppedSeq] of Array.from(
        this.#overflowedEventualPeers.entries()
      )) {
        if (droppedSeq > this.#lastSeq) continue;
        this.#overflowedEventualPeers.delete(peerId);
        if (
          peerId !== this.#host.localClientId &&
          this.#host.mesh.isPeerReady(peerId)
        ) {
          const req: SnapshotRequestWire = { kind: 'sync.snapshot_request' };
          this.#host.mesh.sendTo(peerId, 'ordered', req);
        } else if (!requestedBroadcasterFallback) {
          const broadcasterId = this.#host.getBroadcasterClientId();
          if (
            broadcasterId &&
            broadcasterId !== this.#host.localClientId &&
            this.#host.mesh.isPeerReady(broadcasterId)
          ) {
            requestedBroadcasterFallback = true;
            const req: SnapshotRequestWire = { kind: 'sync.snapshot_request' };
            this.#host.mesh.sendTo(broadcasterId, 'ordered', req);
          }
        }
      }
    }

    if (
      this.#futureEventualOps.size === 0 &&
      this.#futureTransientOps.size === 0
    ) {
      this.#clearFutureOpStallTimer();
      this.#futureOpFallbackPeerId = null;
    }
  }

  #applyTransientOp(op: StateOpPayload, meta: StateChangeMeta): boolean {
    if (op.op === 'batch') {
      let any = false;
      for (const sub of op.ops ?? []) {
        const applied = this.#applyTransientOp(sub, {
          ...meta,
          op: sub.op,
          ...(sub.item !== undefined ? { item: cloneValue(sub.item) } : {}),
          ...(sub.delta !== undefined ? { delta: sub.delta } : {}),
          ...(sub.value !== undefined
            ? { value: decodeWireValue(sub.value) }
            : {}),
        });
        if (applied) any = true;
      }
      return any;
    }

    this.#host.hlc.receive(op.hlc);
    const stamp: VersionStamp = { seq: op.baseSeq, hlc: op.hlc };
    const {
      effectiveOrderedSeq,
      effectiveWriteStamp,
      effectiveTransientStamp,
      existingNode,
    } = this.#inspectAncestors(op.path);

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
    if (
      effectiveWriteStamp &&
      compareVersion(stamp, effectiveWriteStamp) <= 0
    ) {
      return false;
    }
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
      if (this.#validateOp(op, true) !== null) {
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
      if (this.#validateOp(op, true) !== null) {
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

  #signingMode(): SigningMode {
    return this.#host.signingMode ?? 'all';
  }

  #shouldSign(consistency: 'ordered' | 'eventual'): boolean {
    const mode = this.#signingMode();
    if (mode === 'none') return false;
    if (mode === 'ordered') return consistency === 'ordered';
    return true;
  }

  #submitOrderedOp(op: StateOpPayload): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      const sendTask = this.#outboundQueue.then(async () => {
        if (this.#destroyed) {
          reject(
            new RoomDisconnectedError(
              'SharedState destroyed',
              'ROOM_DESTROYED'
            )
          );
          return;
        }
        if (this.#disconnected) {
          reject(
            new RoomDisconnectedError(
              'Room is disconnected',
              'ROOM_DISCONNECTED'
            )
          );
          return;
        }
        const envelope: SignedEnvelope<StateOpPayload> = this.#shouldSign(
          'ordered'
        )
          ? await signEnvelope(
              this.#host.localUserId,
              this.#host.localKid,
              op,
              this.#host.localPrivateKey,
              this.#host.crypto.subtle
            )
          : {
              senderId: this.#host.localUserId,
              payload: op,
            };
        if (this.#destroyed) {
          reject(
            new RoomDisconnectedError(
              'SharedState destroyed',
              'ROOM_DESTROYED'
            )
          );
          return;
        }
        if (this.#disconnected) {
          reject(
            new RoomDisconnectedError(
              'Room is disconnected',
              'ROOM_DISCONNECTED'
            )
          );
          return;
        }
        this.#pendingConfirmations.set(op.opId, {
          opId: op.opId,
          envelope,
          appliedSeq: null,
          appliedResult: undefined,
          sentAt: this.#host.clock.performance.now(),
          resolve,
          reject,
        });
        if (this.#reconnecting || this.#transferTargetClientId !== null) {
          return;
        }
        const broadcasterId = this.#host.getBroadcasterClientId();
        if (broadcasterId === this.#host.localClientId) {
          this.#enqueueBroadcasterProposal(envelope, this.#host.localClientId);
        } else if (broadcasterId) {
          const msg: OrderedProposeWire = {
            kind: 'ordered.propose',
            envelope,
          };
          this.#host.mesh.sendTo(broadcasterId, 'ordered', msg);
        }
        this.#ensureConfirmationWatchdog();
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

  #validateSingleProposal(
    op: StateOpPayload,
    stamp: VersionStamp
  ): ValidationFailure | null {
    const parentErr = this.#checkParentConflict(op, stamp);
    if (parentErr) {
      return {
        kind: 'conflict',
        code: parentErr.code,
        message: parentErr.message,
      };
    }
    const err = this.#validateOp(op, false);
    if (err) {
      return err.startsWith('Conflict:')
        ? { kind: 'conflict', code: 'VERSION_CONFLICT', message: err }
        : { kind: 'type', message: err };
    }
    return null;
  }

  #validateProposalAtomic(
    op: StateOpPayload,
    stamp: VersionStamp
  ): ValidationFailure | null {
    if (op.op !== 'batch') {
      return this.#validateSingleProposal(op, stamp);
    }
    const batchParentErr = this.#checkParentConflict(op, stamp);
    if (batchParentErr) {
      return {
        kind: 'conflict',
        code: batchParentErr.code,
        message: batchParentErr.message,
      };
    }
    if (op.expectedVersion) {
      const verErr = this.#checkExpectedVersion(op.path, op.expectedVersion);
      if (verErr) {
        return { kind: 'conflict', code: 'VERSION_CONFLICT', message: verErr };
      }
    }
    const subOps = op.ops ?? [];
    if (subOps.length === 0) return null;

    // Dry-run the batch on a cloned tree so multi-op transactions validate every
    // step against prior sub-ops in the same transaction without mutating live state.
    const savedTree = serializeTreeNode(this.#root);
    try {
      for (const sub of subOps) {
        const failure = this.#validateSingleProposal(sub, stamp);
        if (failure) {
          return failure;
        }
        this.#applyCommittedOp(
          sub,
          stamp,
          true,
          { op: sub.op, source: 'local', consistency: 'ordered' },
          true
        );
      }
      return null;
    } finally {
      this.#root = deserializeTreeNode(savedTree);
    }
  }

  #recordProcessedEventualAck(
    opId: string,
    ack: {
      status: 'ok' | EventualAckRejection['status'];
      reason?: string;
      code?: StateConflictErrorCode;
    }
  ): void {
    this.#processedEventualAcks.set(opId, ack);
    if (this.#processedEventualAcks.size > MAX_PROCESSED_EVENTUAL_ACKS) {
      const oldest = this.#processedEventualAcks.keys().next().value;
      if (oldest !== undefined) {
        this.#processedEventualAcks.delete(oldest);
      }
    }
  }

  #processBroadcasterEventualOp(
    op: StateOpPayload,
    meta: StateChangeMeta,
    fromClientId: string,
    evSeq?: number,
    minPendingEvSeq?: number
  ): void {
    const cached = this.#processedEventualAcks.get(op.opId);
    if (cached) {
      const rejection: EventualAckRejection | undefined =
        cached.status === 'ok'
          ? undefined
          : {
              opId: op.opId,
              status: cached.status,
              ...(cached.reason ? { reason: cached.reason } : {}),
              ...(cached.code ? { code: cached.code } : {}),
            };
      this.#recordBroadcasterEventualAck(
        fromClientId,
        evSeq,
        minPendingEvSeq,
        rejection
      );
      return;
    }

    if (this.#appliedEventualOps.has(op.opId)) {
      this.#recordBroadcasterEventualAck(fromClientId, evSeq, minPendingEvSeq);
      return;
    }

    const rejection = this.#checkEventualAcceptance(op);
    if (rejection) {
      this.#recordProcessedEventualAck(op.opId, rejection);
      this.#recordBroadcasterEventualAck(fromClientId, evSeq, minPendingEvSeq, {
        opId: op.opId,
        status: rejection.status,
        reason: rejection.reason,
        ...(rejection.code ? { code: rejection.code } : {}),
      });
      if (
        rejection.code === 'ANCESTOR_MODIFIED' &&
        op.baseSeq === this.#lastSeq
      ) {
        // Parent was replaced by an eventual op at the same seq; push CRDT state
        // so the losing peer's optimistic local edit heals immediately even if
        // the replacing eventual op was missed or delayed.
        const syncMsg: CrdtSyncWire = {
          kind: 'crdt.sync',
          tree: serializeTreeNode(this.#root),
        };
        this.#host.mesh.sendTo(fromClientId, 'eventual', syncMsg);
      }
      return;
    }

    this.#applyEventualOp(op, meta);
    this.#recordProcessedEventualAck(op.opId, { status: 'ok' });
    this.#recordBroadcasterEventualAck(fromClientId, evSeq, minPendingEvSeq);
  }

  async #broadcasterProcessProposal(
    envelope: SignedEnvelope<StateOpPayload>,
    proposerClientId: string
  ): Promise<void> {
    if (this.#destroyed) return;
    if (this.#host.getBroadcasterClientId() !== this.#host.localClientId) {
      return;
    }
    if (
      this.#transferTargetClientId !== null ||
      (this.#awaitingHandoffSeq !== null &&
        this.#lastSeq < this.#awaitingHandoffSeq)
    ) {
      if (this.#deferredTransferProposals.length < 256) {
        this.#deferredTransferProposals.push({ envelope, proposerClientId });
      }
      return;
    }

    const opId = envelope?.payload?.opId;
    if (this.#shouldSign('ordered')) {
      const valid = await this.#verifyOriginatorEnvelope(envelope);
      if (this.#destroyed) return;
      if (!valid) {
        if (opId && proposerClientId !== this.#host.localClientId) {
          const rej: OrderedRejectedWire = {
            kind: 'ordered.rejected',
            opId,
            reason: 'Invalid originator signature',
          };
          this.#host.mesh.sendTo(proposerClientId, 'ordered', rej);
        }
        return;
      }
    } else {
      if (!envelope || typeof envelope.senderId !== 'number') {
        return;
      }
      const expectedUserId =
        proposerClientId === this.#host.localClientId
          ? this.#host.localUserId
          : this.#host.mesh.getPeerEntry(proposerClientId)?.userId;
      if (expectedUserId === undefined || envelope.senderId !== expectedUserId) {
        if (opId && proposerClientId !== this.#host.localClientId) {
          const rej: OrderedRejectedWire = {
            kind: 'ordered.rejected',
            opId,
            reason: 'Sender identity mismatch',
          };
          this.#host.mesh.sendTo(proposerClientId, 'ordered', rej);
        }
        return;
      }
    }

    if (this.#appliedOrderedOps.has(envelope.payload.opId)) {
      const prior = this.#committedOrderedEvents.get(envelope.payload.opId);
      if (proposerClientId !== this.#host.localClientId) {
        if (prior) {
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
        } else {
          // The op was committed long ago and evicted from the 500-event replay cache.
          // Send a snapshot plus an explicit commit ack so the retrying proposer settles.
          const snapResp: SnapshotResponseWire = {
            kind: 'sync.snapshot_response',
            snapshot: this.exportSnapshot(),
          };
          this.#host.mesh.sendTo(proposerClientId, 'ordered', snapResp);
          const alreadyMsg: OrderedAlreadyCommittedWire = {
            kind: 'ordered.already_committed',
            opId: envelope.payload.opId,
            seq: this.#lastSeq,
            persistedSeq: this.#persistedSeq,
          };
          this.#host.mesh.sendTo(proposerClientId, 'ordered', alreadyMsg);
        }
      }
      return;
    }

    const op = envelope.payload;
    const seq = this.#lastSeq + 1;
    const epoch = this.#host.getEpoch();
    this.#host.hlc.receive(op.hlc);
    const orderedHlc = this.#host.hlc.tick();
    const previewStamp: VersionStamp = { seq, hlc: orderedHlc };

    const validationFailure = this.#validateProposalAtomic(op, previewStamp);
    if (validationFailure) {
      const pending = this.#pendingConfirmations.get(op.opId);
      if (pending) {
        this.#pendingConfirmations.delete(op.opId);
        if (
          this.#pendingConfirmations.size === 0 &&
          this.#pendingEventualConfirmations.size === 0
        ) {
          this.#clearConfirmationWatchdog();
        }
        pending.reject(
          validationFailure.kind === 'conflict'
            ? new StateConflictError(
                validationFailure.message,
                validationFailure.code ?? 'VERSION_CONFLICT'
              )
            : new TypeError(validationFailure.message)
        );
      } else if (proposerClientId !== this.#host.localClientId) {
        const rej: OrderedRejectedWire = {
          kind: 'ordered.rejected',
          opId: op.opId,
          reason: validationFailure.message,
          ...(validationFailure.code ? { code: validationFailure.code } : {}),
        };
        this.#host.mesh.sendTo(proposerClientId, 'ordered', rej);
      }
      return;
    }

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
      ...(op.value !== undefined ? { value: decodeWireValue(op.value) } : {}),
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
      this.#schedulePersistenceFlush();
    }
  }

  #schedulePersistenceFlush(): void {
    if (
      this.#destroyed ||
      this.#flushScheduled ||
      this.#host.persistenceMode !== 'persisted'
    ) {
      return;
    }
    this.#flushScheduled = true;
    this.#broadcasterCommitChain = this.#broadcasterCommitChain
      .then(async () => {
        this.#flushScheduled = false;
        await this.#flushUnpersistedToServer();
      })
      .catch(() => {
        this.#flushScheduled = false;
      });
  }

  async #flushUnpersistedToServer(): Promise<void> {
    while (!this.#destroyed) {
      if (
        this.#host.persistenceMode !== 'persisted' ||
        this.#persistenceBlocked ||
        this.#host.getBroadcasterClientId() !== this.#host.localClientId
      ) {
        return;
      }
      if (this.#host.isServerWsConnected && !this.#host.isServerWsConnected()) {
        return;
      }
      if (this.#lastSeq <= this.#persistedSeq) {
        this.#pruneUnpersistedEvents();
        return;
      }

      const epoch = this.#host.getEpoch();
      const startSeq = this.#persistedSeq + 1;
      const endSeq = this.#lastSeq;

      const batch: CommittedEventItem[] = [];
      let hasContiguousRange = !this.#unpersistedOverflowed;
      if (hasContiguousRange) {
        for (let s = startSeq; s <= endSeq; s++) {
          const ev = this.#unpersistedEvents.get(s);
          if (!ev) {
            hasContiguousRange = false;
            break;
          }
          batch.push({
            seq: ev.seq,
            senderId: ev.envelope.senderId,
            ...(ev.envelope.kid ? { kid: ev.envelope.kid } : {}),
            eventType: 'action',
            payload: ev.envelope.payload,
            ...(ev.envelope.signature ? { signature: ev.envelope.signature } : {}),
          });
        }
      }

      try {
        if (hasContiguousRange && batch.length > 0) {
          const chunk = batch.slice(0, 50);
          const committed = await this.#host.commitEventsToServer(epoch, chunk);
          if (this.#destroyed) return;
          this.#persistedSeq = Math.max(this.#persistedSeq, committed.lastSeq);
          this.#pruneUnpersistedEvents();
          this.#resolvePersistedConfirmations();
          const persistedMsg: OrderedPersistedWire = {
            kind: 'ordered.persisted',
            epoch: committed.epoch,
            lastSeq: this.#persistedSeq,
          };
          this.#host.mesh.broadcast('ordered', persistedMsg);

          this.#eventsSinceSnapshot += chunk.length;
          const threshold = this.#host.snapshotEventThreshold ?? 25;
          if (
            threshold > 0 &&
            this.#eventsSinceSnapshot >= threshold &&
            this.#persistedSeq >= this.#lastSeq
          ) {
            await this.commitSnapshot();
          }
          continue;
        }

        // Unpersisted buffer overflowed or server sequence is behind our oldest
        // buffered event: sync full state back via a snapshot commit.
        await this.commitSnapshot();
        if (this.#destroyed) return;
        continue;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('Server error 403')) {
          this.#persistenceBlocked = true;
        } else if (msg.includes('Invalid event sequence number')) {
          this.#host.onPersistenceDesync?.();
        }
        // Keep unpersisted events buffered for the next reconnect / broadcaster sync.
        return;
      }
    }
  }

  #recordUnpersistedEvent(event: OrderedEventWire): void {
    if (
      this.#host.persistenceMode !== 'persisted' ||
      event.seq <= this.#persistedSeq
    ) {
      return;
    }
    this.#unpersistedEvents.set(event.seq, event);
    if (this.#unpersistedEvents.size > this.#maxUnpersistedEvents) {
      let lowestSeq = Number.POSITIVE_INFINITY;
      for (const s of this.#unpersistedEvents.keys()) {
        if (s < lowestSeq) {
          lowestSeq = s;
        }
      }
      if (lowestSeq !== Number.POSITIVE_INFINITY) {
        this.#unpersistedEvents.delete(lowestSeq);
        this.#unpersistedOverflowed = true;
      }
    }
  }

  #pruneUnpersistedEvents(): void {
    for (const seq of Array.from(this.#unpersistedEvents.keys())) {
      if (seq <= this.#persistedSeq) {
        this.#unpersistedEvents.delete(seq);
      }
    }
    if (this.#lastSeq <= this.#persistedSeq) {
      this.#unpersistedOverflowed = false;
    }
  }

  #recordOrderedSeqHistory(event: OrderedEventWire): void {
    const opId = event.envelope.payload.opId;
    this.#recentOrderedSeqHistory.set(event.seq, {
      epoch: event.epoch,
      opId,
    });
    if (this.#recentOrderedSeqHistory.size > 128) {
      const oldestSeq = this.#recentOrderedSeqHistory.keys().next().value;
      if (oldestSeq !== undefined) {
        this.#recentOrderedSeqHistory.delete(oldestSeq);
      }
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
    if (meta.source !== 'replay') {
      this.#recordUnpersistedEvent(event);
      this.#recordOrderedSeqHistory(event);
    }
    this.#host.hlc.receive(event.hlc);
    const stamp: VersionStamp = { seq: event.seq, hlc: event.hlc };

    const { result } = this.#applyCommittedOp(op, stamp, true, meta);

    const pending = this.#pendingConfirmations.get(op.opId);
    if (pending) {
      pending.appliedSeq = event.seq;
      pending.appliedResult = result;
      pending.sentAt = this.#host.clock.performance.now();
      if (this.#host.persistenceMode === 'p2p_only') {
        this.#pendingConfirmations.delete(op.opId);
        if (
          this.#pendingConfirmations.size === 0 &&
          this.#pendingEventualConfirmations.size === 0
        ) {
          this.#clearConfirmationWatchdog();
        }
        pending.resolve(result);
      } else {
        this.#resolvePersistedConfirmations();
      }
    }

    this.#drainFutureOps();
  }

  #resolvePersistedConfirmations(): void {
    for (const [opId, pending] of this.#pendingConfirmations) {
      if (
        pending.appliedSeq !== null &&
        pending.appliedSeq <= this.#persistedSeq
      ) {
        this.#pendingConfirmations.delete(opId);
        pending.resolve(pending.appliedResult);
      }
    }
    if (
      this.#pendingConfirmations.size === 0 &&
      this.#pendingEventualConfirmations.size === 0
    ) {
      this.#clearConfirmationWatchdog();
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
      if (!data || !data.payload || typeof data.seq !== 'number') {
        continue;
      }
      const envelope: SignedEnvelope<StateOpPayload> = {
        senderId: ev.user_id,
        ...(data.kid ? { kid: data.kid } : {}),
        payload: data.payload,
        ...(data.signature ? { signature: data.signature } : {}),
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
            ? { value: decodeWireValue(data.payload.value) }
            : {}),
        }
      );
      this.#persistedSeq = Math.max(this.#persistedSeq, data.seq);
    }
    this.#drainFutureOps();
  }

  #applySnapshot(
    snapshot: SerializedSharedState,
    source: 'snapshot' | 'remote',
    forceReset: boolean = false
  ): void {
    this.#lastSeq = forceReset
      ? snapshot.lastSeq
      : Math.max(this.#lastSeq, snapshot.lastSeq);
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
    this.#drainFutureOps();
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
    this.#drainFutureOps();
  }

  #mergeListRecords(
    local: StateTreeNode,
    remotePositions: Record<string, ListPositionRecord>,
    remoteItemMeta: Record<string, ListItemMeta>,
    minStamp: VersionStamp | null
  ): boolean {
    if (!local.positions) local.positions = {};
    if (!local.itemMeta) local.itemMeta = {};
    let changed = false;

    for (const [posId, pos] of Object.entries(remotePositions)) {
      if (local.positions[posId]) continue;
      if (minStamp && compareVersion(pos.insertStamp, minStamp) <= 0) continue;
      if (pos.insertStamp.seq < local.orderedSeq) continue;
      local.positions[posId] = cloneValue(pos);
      changed = true;
    }

    for (const [itemId, rMeta] of Object.entries(remoteItemMeta)) {
      const lMeta = local.itemMeta[itemId];
      if (!lMeta) {
        const bestStamp = maxStamp(
          rMeta.valueStamp,
          maxStamp(rMeta.moveStamp, rMeta.deleteStamp)
        );
        if (minStamp && bestStamp && compareVersion(bestStamp, minStamp) <= 0) {
          continue;
        }
        local.itemMeta[itemId] = cloneValue(rMeta);
        changed = true;
        continue;
      }
      if (compareVersion(rMeta.valueStamp, lMeta.valueStamp) > 0) {
        lMeta.value = cloneValue(rMeta.value);
        lMeta.valueStamp = cloneValue(rMeta.valueStamp);
        changed = true;
      }
      if (compareVersion(rMeta.moveStamp, lMeta.moveStamp) > 0) {
        lMeta.activePosId = rMeta.activePosId;
        lMeta.moveStamp = cloneValue(rMeta.moveStamp);
        changed = true;
      }
      if (rMeta.deleted && !lMeta.deleted) {
        lMeta.deleted = true;
        lMeta.deleteStamp = rMeta.deleteStamp
          ? cloneValue(rMeta.deleteStamp)
          : undefined;
        changed = true;
      }
    }
    return changed;
  }

  #mergeSerializedTree(
    local: StateTreeNode,
    remoteRaw: SerializedTreeNode,
    path: string[],
    changedPaths: string[][]
  ): void {
    // Normalize any legacy remote list snapshots through deserializeTreeNode.
    const remote =
      remoteRaw.kind === 'list' && !remoteRaw.positions
        ? serializeTreeNode(deserializeTreeNode(remoteRaw))
        : remoteRaw;

    if (remote.orderedSeq > local.orderedSeq) {
      local.orderedSeq = remote.orderedSeq;
    }
    if (remote.lastModStamp) {
      local.lastModStamp = maxStamp(local.lastModStamp, remote.lastModStamp);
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
      if (remote.parentStamp !== undefined) {
        local.parentStamp = cloneStamp(remote.parentStamp);
      }
      local.lastModStamp = maxStamp(local.lastModStamp, stamp);

      if (remote.kind === 'deleted') {
        clearNodePayload(local);
        local.kind = 'deleted';
        changedPaths.push(path);
        recomputeNodeTracking(local);
        return;
      }

      if (remote.kind === 'primitive') {
        clearNodePayload(local);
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
        if (remote.boundMax && compareVersion(remote.boundMax.stamp, stamp) > 0) {
          local.boundMax = cloneValue(remote.boundMax);
        }
        if (remote.boundMin && compareVersion(remote.boundMin.stamp, stamp) > 0) {
          local.boundMin = cloneValue(remote.boundMin);
        }
        changedPaths.push(path);
        recomputeNodeTracking(local);
        return;
      }

      if (remote.kind === 'list') {
        clearNodePayload(local);
        local.kind = 'list';
        local.positions = cloneValue(remote.positions ?? {});
        local.itemMeta = cloneValue(remote.itemMeta ?? {});
        changedPaths.push(path);
        recomputeNodeTracking(local);
        return;
      }

      if (remote.kind === 'set') {
        clearNodePayload(local);
        local.kind = 'set';
        local.setEntries = cloneValue(remote.setEntries ?? {});
        changedPaths.push(path);
        recomputeNodeTracking(local);
        return;
      }

      if (remote.kind === 'object') {
        if (local.kind !== 'object' || !local.children) {
          clearNodePayload(local);
          local.kind = 'object';
          local.children = new Map();
        } else {
          for (const [k, existingChild] of Array.from(local.children.entries())) {
            if (remote.children && k in remote.children) continue;
            if (!pruneIncompatibleSubtree(existingChild, stamp)) {
              local.children.delete(k);
            }
          }
        }
        changedPaths.push(path);
      }
    }

    // Same or older writeStamp: merge commutative records and object children.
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
    } else if (remote.kind === 'primitive') {
      if (local.kind === 'empty') {
        local.kind = 'primitive';
        local.baseValue = cloneValue(remote.baseValue);
      }
      if (local.kind === 'primitive') {
        let changed = false;
        if (remote.adds) {
          if (!local.adds) local.adds = {};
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
            changed = true;
          }
        }
        if (
          remote.boundMax &&
          (!local.writeStamp ||
            compareVersion(remote.boundMax.stamp, local.writeStamp) > 0) &&
          remote.boundMax.stamp.seq >= local.orderedSeq &&
          (!local.boundMax || remote.boundMax.value > local.boundMax.value)
        ) {
          local.boundMax = cloneValue(remote.boundMax);
          changed = true;
        }
        if (
          remote.boundMin &&
          (!local.writeStamp ||
            compareVersion(remote.boundMin.stamp, local.writeStamp) > 0) &&
          remote.boundMin.stamp.seq >= local.orderedSeq &&
          (!local.boundMin || remote.boundMin.value < local.boundMin.value)
        ) {
          local.boundMin = cloneValue(remote.boundMin);
          changed = true;
        }
        if (changed) {
          changedPaths.push(path);
        }
      }
    } else if (remote.kind === 'list' && remote.positions && remote.itemMeta) {
      if (local.kind === 'empty') {
        local.kind = 'list';
        local.positions = {};
        local.itemMeta = {};
      }
      if (local.kind === 'list') {
        const changed = this.#mergeListRecords(
          local,
          remote.positions,
          remote.itemMeta,
          local.writeStamp
        );
        if (changed) {
          changedPaths.push(path);
        }
      }
    } else if (remote.kind === 'set' && remote.setEntries) {
      if (local.kind === 'empty') {
        local.kind = 'set';
        local.setEntries = {};
      }
      if (local.kind === 'set') {
        if (!local.setEntries) local.setEntries = {};
        let changed = false;
        for (const [k, rEntry] of Object.entries(remote.setEntries)) {
          for (const [tag, tagStamp] of Object.entries(rEntry.tags)) {
            if (
              local.writeStamp &&
              compareVersion(tagStamp, local.writeStamp) <= 0
            ) {
              continue;
            }
            if (tagStamp.seq < local.orderedSeq) continue;
            if (!local.setEntries[k]) {
              local.setEntries[k] = { value: cloneValue(rEntry.value), tags: {} };
            }
            if (!local.setEntries[k].tags[tag]) {
              local.setEntries[k].tags[tag] = cloneValue(tagStamp);
              changed = true;
            }
          }
        }
        if (changed) {
          changedPaths.push(path);
        }
      }
    }

    recomputeNodeTracking(local);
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
          if (
            this.#pendingConfirmations.size === 0 &&
            this.#pendingEventualConfirmations.size === 0
          ) {
            this.#clearConfirmationWatchdog();
          }
          if (msg.code || msg.reason.startsWith('Conflict:')) {
            pending.reject(
              new StateConflictError(
                msg.reason,
                msg.code ?? 'VERSION_CONFLICT'
              )
            );
          } else {
            pending.reject(new TypeError(msg.reason));
          }
        }
        return;
      }
      case 'ordered.already_committed': {
        const knownBroadcaster = this.#host.getBroadcasterClientId();
        if (knownBroadcaster && fromClientId !== knownBroadcaster) {
          return;
        }
        if (msg.persistedSeq > this.#persistedSeq) {
          this.#persistedSeq = msg.persistedSeq;
          this.#pruneUnpersistedEvents();
          this.#resolvePersistedConfirmations();
        }
        const pending = this.#pendingConfirmations.get(msg.opId);
        if (pending) {
          pending.appliedSeq = msg.seq;
          if (
            this.#host.persistenceMode === 'p2p_only' ||
            this.#persistedSeq >= msg.seq
          ) {
            this.#pendingConfirmations.delete(msg.opId);
            if (
              this.#pendingConfirmations.size === 0 &&
              this.#pendingEventualConfirmations.size === 0
            ) {
              this.#clearConfirmationWatchdog();
            }
            pending.resolve(pending.appliedResult);
          }
        }
        return;
      }
      case 'ordered.event': {
        const isLocalBroadcaster =
          this.#host.getBroadcasterClientId() === this.#host.localClientId;
        const catchingUpHandoff =
          isLocalBroadcaster &&
          this.#awaitingHandoffSeq !== null &&
          msg.seq <= this.#awaitingHandoffSeq &&
          msg.epoch < this.#host.getEpoch();
        if (isLocalBroadcaster && !catchingUpHandoff) {
          // We are the active broadcaster; ignore stale ordered.event packets
          // from a superseded broadcaster epoch.
          return;
        }
        const knownEpoch = this.#host.getEpoch();
        const effectiveEpoch = Math.max(knownEpoch, this.#highestSeenEpoch);
        if (!catchingUpHandoff && msg.epoch < effectiveEpoch) {
          return;
        }
        if (!catchingUpHandoff && msg.epoch > knownEpoch) {
          // Buffer future-epoch ordered.events until the server (or retiring
          // broadcaster) confirms the new broadcaster for `msg.epoch`, so a rogue
          // peer cannot spoof a high epoch number while legitimate early P2P
          // events are never dropped.
          if (this.#futureEpochOrderedEvents.length < 256) {
            this.#futureEpochOrderedEvents.push({ event: msg, fromClientId });
          }
          return;
        }
        if (!catchingUpHandoff && msg.epoch === knownEpoch) {
          const knownBroadcaster = this.#host.getBroadcasterClientId();
          if (knownBroadcaster && fromClientId !== knownBroadcaster) {
            return;
          }
        }
        if (this.#shouldSign('ordered')) {
          const valid = await this.#verifyOriginatorEnvelope(msg.envelope);
          if (!valid || this.#destroyed) return;
        } else if (!msg.envelope || typeof msg.envelope.senderId !== 'number') {
          return;
        }
        // Re-check epoch after async verification in case we moved to a newer epoch.
        const stillLocalBroadcaster =
          this.#host.getBroadcasterClientId() === this.#host.localClientId;
        const stillCatchingUp =
          stillLocalBroadcaster &&
          this.#awaitingHandoffSeq !== null &&
          msg.seq <= this.#awaitingHandoffSeq &&
          msg.epoch < this.#host.getEpoch();
        const postVerifyEpoch = Math.max(
          this.#host.getEpoch(),
          this.#highestSeenEpoch
        );
        if (
          (stillLocalBroadcaster && !stillCatchingUp) ||
          (!stillCatchingUp && msg.epoch < postVerifyEpoch)
        ) {
          return;
        }

        const existingSeqEntry =
          this.#recentOrderedSeqHistory.get(msg.seq) ??
          (() => {
            const unpersisted = this.#unpersistedEvents.get(msg.seq);
            return unpersisted
              ? {
                  epoch: unpersisted.epoch,
                  opId: unpersisted.envelope.payload.opId,
                }
              : undefined;
          })();
        const hasSplitEpochCollision = Boolean(
          existingSeqEntry &&
            existingSeqEntry.epoch < msg.epoch &&
            existingSeqEntry.opId !== msg.envelope.payload.opId
        );
        const hasSeqGap =
          !stillCatchingUp && this.#isReady && msg.seq > this.#lastSeq + 1;

        if (hasSplitEpochCollision || hasSeqGap) {
          this.#awaitingAuthoritativeSnapshot = true;
          this.#authoritativeSnapshotSourceClientId = fromClientId;
          if (this.#postSnapshotOrderedEvents.length < 256) {
            this.#postSnapshotOrderedEvents.push({ event: msg, fromClientId });
          }
          if (hasSplitEpochCollision) {
            // Any locally pending ops that were only applied on the orphaned
            // lower-epoch branch must be re-proposed to the authoritative broadcaster.
            for (const pending of this.#pendingConfirmations.values()) {
              if (
                pending.appliedSeq !== null &&
                pending.appliedSeq >= msg.seq
              ) {
                pending.appliedSeq = null;
                pending.appliedResult = undefined;
                const propMsg: OrderedProposeWire = {
                  kind: 'ordered.propose',
                  envelope: pending.envelope,
                };
                this.#host.mesh.sendTo(fromClientId, 'ordered', propMsg);
              }
            }
          }
          const req: SnapshotRequestWire = { kind: 'sync.snapshot_request' };
          this.#host.mesh.sendTo(fromClientId, 'ordered', req);
          return;
        }

        if (this.#awaitingAuthoritativeSnapshot) {
          if (this.#postSnapshotOrderedEvents.length < 256) {
            this.#postSnapshotOrderedEvents.push({ event: msg, fromClientId });
          }
          return;
        }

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
          ...(op.value !== undefined
            ? { value: decodeWireValue(op.value) }
            : {}),
        });
        if (
          this.#awaitingHandoffSeq !== null &&
          this.#lastSeq >= this.#awaitingHandoffSeq
        ) {
          this.#completeHandoffCatchup();
        }
        return;
      }
      case 'ordered.persisted': {
        if (msg.lastSeq > this.#persistedSeq) {
          this.#persistedSeq = msg.lastSeq;
          this.#pruneUnpersistedEvents();
          this.#resolvePersistedConfirmations();
        }
        if (
          msg.lastSeq > this.#lastSeq &&
          fromClientId !== this.#host.localClientId
        ) {
          const req: SnapshotRequestWire = { kind: 'sync.snapshot_request' };
          this.#host.mesh.sendTo(fromClientId, 'ordered', req);
        }
        return;
      }
      case 'eventual.op': {
        const isLocalBroadcaster =
          this.#host.getBroadcasterClientId() === this.#host.localClientId;
        if (this.#shouldSign('eventual')) {
          const valid = await this.#verifyOriginatorEnvelope(msg.envelope);
          if (this.#destroyed) return;
          if (!valid) {
            if (
              isLocalBroadcaster &&
              msg.envelope?.payload?.opId &&
              fromClientId !== this.#host.localClientId
            ) {
              this.#recordBroadcasterEventualAck(
                fromClientId,
                msg.evSeq,
                msg.minPendingEvSeq,
                {
                  opId: msg.envelope.payload.opId,
                  status: 'rejected',
                  reason: 'Invalid originator signature',
                }
              );
            }
            return;
          }
        } else {
          if (!msg.envelope || typeof msg.envelope.senderId !== 'number') {
            return;
          }
          const senderPeer = this.#host.mesh.getPeerEntry(fromClientId);
          if (!senderPeer || senderPeer.userId !== msg.envelope.senderId) {
            if (
              isLocalBroadcaster &&
              msg.envelope?.payload?.opId &&
              fromClientId !== this.#host.localClientId
            ) {
              this.#recordBroadcasterEventualAck(
                fromClientId,
                msg.evSeq,
                msg.minPendingEvSeq,
                {
                  opId: msg.envelope.payload.opId,
                  status: 'rejected',
                  reason: 'Sender identity mismatch',
                }
              );
            }
            return;
          }
        }
        const op = msg.envelope.payload;
        const meta: StateChangeMeta = {
          op: op.op,
          source: 'remote',
          consistency: 'eventual',
          fromUserId: msg.envelope.senderId,
          fromClientId,
          ...(op.item !== undefined ? { item: cloneValue(op.item) } : {}),
          ...(op.delta !== undefined ? { delta: op.delta } : {}),
          ...(op.value !== undefined
            ? { value: decodeWireValue(op.value) }
            : {}),
        };
        if (op.baseSeq > this.#lastSeq) {
          this.#bufferFutureEventualOp(
            op,
            meta,
            fromClientId,
            msg.evSeq,
            msg.minPendingEvSeq
          );
          return;
        }
        const activeBroadcasterNow =
          this.#host.getBroadcasterClientId() === this.#host.localClientId &&
          this.#transferTargetClientId === null &&
          (this.#awaitingHandoffSeq === null ||
            this.#lastSeq >= this.#awaitingHandoffSeq);
        if (activeBroadcasterNow && fromClientId !== this.#host.localClientId) {
          this.#processBroadcasterEventualOp(
            op,
            meta,
            fromClientId,
            msg.evSeq,
            msg.minPendingEvSeq
          );
        } else {
          this.#applyEventualOp(op, meta);
        }
        return;
      }
      case 'eventual.ack': {
        const knownBroadcaster = this.#host.getBroadcasterClientId();
        if (knownBroadcaster && fromClientId !== knownBroadcaster) {
          return;
        }
        if (msg.rejected) {
          for (const rej of msg.rejected) {
            const pending = this.#pendingEventualConfirmations.get(rej.opId);
            if (!pending) continue;
            this.#pendingEventualConfirmations.delete(rej.opId);
            if (rej.status === 'conflict') {
              pending.reject(
                new StateConflictError(
                  rej.reason || 'Eventual write conflicted with newer state',
                  rej.code ?? 'ORDERED_SUPERSEDED'
                )
              );
            } else if (rej.status === 'type_error') {
              pending.reject(
                new TypeError(rej.reason || 'Invalid eventual mutation')
              );
            } else {
              pending.reject(
                new Error(
                  rej.reason || 'Eventual mutation rejected by broadcaster'
                )
              );
            }
          }
        }
        for (const [opId, pending] of Array.from(
          this.#pendingEventualConfirmations.entries()
        )) {
          if (pending.evSeq <= msg.upToSeq) {
            this.#pendingEventualConfirmations.delete(opId);
            pending.resolve();
          }
        }
        if (
          this.#pendingConfirmations.size === 0 &&
          this.#pendingEventualConfirmations.size === 0
        ) {
          this.#clearConfirmationWatchdog();
        }
        return;
      }
      case 'transient.op': {
        const op = msg.op;
        const meta: StateChangeMeta = {
          op: op.op,
          source: 'remote',
          consistency: 'transient',
          fromUserId: msg.fromUserId,
          fromClientId: msg.fromClientId || fromClientId,
          ...(op.item !== undefined ? { item: cloneValue(op.item) } : {}),
          ...(op.delta !== undefined ? { delta: op.delta } : {}),
          ...(op.value !== undefined
            ? { value: decodeWireValue(op.value) }
            : {}),
        };
        if (op.baseSeq > this.#lastSeq) {
          this.#bufferFutureTransientOp(op, meta, fromClientId);
          return;
        }
        this.#applyTransientOp(op, meta);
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
      case 'sync.handoff_snapshot': {
        if (msg.snapshot.lastSeq > this.#lastSeq) {
          this.#mergeSnapshot(msg.snapshot, 'snapshot');
          if (!this.#isReady) {
            this.#markReady();
          }
        }
        if (
          this.#awaitingHandoffSeq !== null &&
          this.#lastSeq >= this.#awaitingHandoffSeq
        ) {
          this.#completeHandoffCatchup();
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
        if (this.#awaitingAuthoritativeSnapshot) {
          const expectedSource =
            this.#authoritativeSnapshotSourceClientId ??
            this.#host.getBroadcasterClientId();
          if (expectedSource && fromClientId !== expectedSource) {
            return;
          }
          this.#awaitingAuthoritativeSnapshot = false;
          this.#authoritativeSnapshotSourceClientId = null;
          // Discard orphaned lower-epoch unpersisted events and seq history.
          for (const [seq, ev] of Array.from(this.#unpersistedEvents.entries())) {
            if (seq > this.#persistedSeq) {
              this.#appliedOrderedOps.delete(ev.envelope.payload.opId);
              this.#unpersistedEvents.delete(seq);
            }
          }
          for (const [seq, entry] of Array.from(
            this.#recentOrderedSeqHistory.entries()
          )) {
            if (entry.epoch < this.#highestSeenEpoch) {
              this.#appliedOrderedOps.delete(entry.opId);
              this.#recentOrderedSeqHistory.delete(seq);
            }
          }
          this.#applySnapshot(msg.snapshot, 'snapshot', true);
          if (!this.#isReady) {
            this.#markReady();
          }
          const buffered = this.#postSnapshotOrderedEvents;
          this.#postSnapshotOrderedEvents = [];
          buffered.sort((a, b) => a.event.seq - b.event.seq);
          for (const { event: ev, fromClientId: evFrom } of buffered) {
            if (ev.epoch < this.#highestSeenEpoch) {
              continue;
            }
            if (ev.seq <= this.#lastSeq) {
              const pending = this.#pendingConfirmations.get(
                ev.envelope.payload.opId
              );
              if (pending) {
                pending.appliedSeq = ev.seq;
                if (this.#host.persistenceMode === 'p2p_only') {
                  this.#pendingConfirmations.delete(pending.opId);
                  pending.resolve(pending.appliedResult);
                } else {
                  this.#resolvePersistedConfirmations();
                }
              }
              continue;
            }
            const op = ev.envelope.payload;
            this.#applyOrderedEvent(ev, {
              op: op.op,
              source:
                ev.envelope.senderId === this.#host.localUserId
                  ? 'local'
                  : 'remote',
              consistency: 'ordered',
              seq: ev.seq,
              fromUserId: ev.envelope.senderId,
              fromClientId: evFrom,
              ...(op.item !== undefined ? { item: cloneValue(op.item) } : {}),
              ...(op.delta !== undefined ? { delta: op.delta } : {}),
              ...(op.value !== undefined
                ? { value: decodeWireValue(op.value) }
                : {}),
            });
          }
          return;
        }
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

    const broadcasterId = this.#host.getBroadcasterClientId();
    if (
      broadcasterId === this.#host.localClientId &&
      this.#host.persistenceMode === 'persisted' &&
      this.#persistedSeq > 0
    ) {
      const persistedMsg: OrderedPersistedWire = {
        kind: 'ordered.persisted',
        epoch: this.#host.getEpoch(),
        lastSeq: this.#persistedSeq,
      };
      this.#host.mesh.sendTo(peer.clientId, 'ordered', persistedMsg);
    }

    if (!this.#isReady) {
      if (broadcasterId && broadcasterId !== this.#host.localClientId) {
        const req: SnapshotRequestWire = { kind: 'sync.snapshot_request' };
        this.#host.mesh.sendTo(broadcasterId, 'ordered', req);
      }
    }

    if (
      broadcasterId &&
      peer.clientId === broadcasterId &&
      !this.#reconnecting &&
      !this.#disconnected &&
      (this.#pendingConfirmations.size > 0 ||
        this.#pendingEventualConfirmations.size > 0)
    ) {
      this.#flushPendingConfirmations();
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
      if (!keyRecord && this.#host.getKnownUserPublicKeys) {
        keyRecord = this.#host
          .getKnownUserPublicKeys(envelope.senderId)
          .find((k) => k.kid === envelope.kid && k.revoked_at === null);
      }
      if (!keyRecord) {
        return false;
      }
      publicKey = await importPublicKey(
        keyRecord.public_key_jwk,
        this.#host.crypto.subtle,
        keyRecord.algorithm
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
    for (let len = changedPath.length; len >= 0; len--) {
      const prefixKey = encodePath(changedPath.slice(0, len));
      if (this.#listeners.has(prefixKey)) {
        notified.add(prefixKey);
      }
    }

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
