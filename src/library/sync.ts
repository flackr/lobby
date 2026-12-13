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

export interface OrderedFieldDef<T> {
  kind: 'ordered';
  initial: T;
}

export interface OrderedListFieldDef<T> {
  kind: 'orderedList';
  initial: T[];
}

export interface LwwFieldDef<T> {
  kind: 'lww';
  initial: T;
}

export interface CounterMapFieldDef {
  kind: 'counterMap';
}

export interface TransientFieldDef<T> {
  kind: 'transient';
  _phantom?: T;
}

export type FieldDef =
  | OrderedFieldDef<unknown>
  | OrderedListFieldDef<unknown>
  | LwwFieldDef<unknown>
  | CounterMapFieldDef
  | TransientFieldDef<unknown>;

export type StateSchema = Record<string, FieldDef>;

export type FieldValue<D extends FieldDef> = D extends OrderedFieldDef<infer T>
  ? T
  : D extends OrderedListFieldDef<infer T>
    ? T[]
    : D extends LwwFieldDef<infer T>
      ? T
      : D extends CounterMapFieldDef
        ? Record<string, number>
        : D extends TransientFieldDef<infer T>
          ? Record<string, T>
          : never;

export type OrderedKeys<S extends StateSchema> = {
  [K in keyof S]: S[K] extends OrderedFieldDef<unknown> ? K : never;
}[keyof S];

export type OrderedListKeys<S extends StateSchema> = {
  [K in keyof S]: S[K] extends OrderedListFieldDef<unknown> ? K : never;
}[keyof S];

export type SettableKeys<S extends StateSchema> = {
  [K in keyof S]: S[K] extends
    | OrderedFieldDef<unknown>
    | OrderedListFieldDef<unknown>
    | LwwFieldDef<unknown>
    ? K
    : never;
}[keyof S];

export type CounterMapKeys<S extends StateSchema> = {
  [K in keyof S]: S[K] extends CounterMapFieldDef ? K : never;
}[keyof S];

export type TransientKeys<S extends StateSchema> = {
  [K in keyof S]: S[K] extends TransientFieldDef<unknown> ? K : never;
}[keyof S];

export const State = {
  ordered<T>(initial: T): OrderedFieldDef<T> {
    return { kind: 'ordered', initial };
  },
  orderedList<T>(initial: T[] = []): OrderedListFieldDef<T> {
    return { kind: 'orderedList', initial };
  },
  lww<T>(initial: T): LwwFieldDef<T> {
    return { kind: 'lww', initial };
  },
  counterMap(): CounterMapFieldDef {
    return { kind: 'counterMap' };
  },
  transient<T = unknown>(): TransientFieldDef<T> {
    return { kind: 'transient' };
  },
};

export interface StateChangeMeta {
  source: 'local' | 'remote' | 'snapshot' | 'replay';
  seq?: number;
  fromUserId?: number;
  fromClientId?: string;
}

export type OrderedProposalPayload =
  | {
      opId: string;
      kind: 'ordered.set';
      field: string;
      value: unknown;
    }
  | {
      opId: string;
      kind: 'ordered.push';
      field: string;
      item: unknown;
    };

export interface LwwOpPayload {
  opId: string;
  kind: 'lww.set';
  field: string;
  value: unknown;
  hlc: HlcTimestamp;
}

export interface CounterMapAddPayload {
  opId: string;
  kind: 'counterMap.add';
  field: string;
  key: string;
  delta: number;
  hlc: HlcTimestamp;
}

interface OrderedEventWire {
  kind: 'ordered.event';
  epoch: number;
  seq: number;
  envelope: SignedEnvelope<OrderedProposalPayload>;
}

interface OrderedProposeWire {
  kind: 'ordered.propose';
  envelope: SignedEnvelope<OrderedProposalPayload>;
}

interface OrderedPersistedWire {
  kind: 'ordered.persisted';
  epoch: number;
  lastSeq: number;
}

interface EventualOpWire {
  kind: 'eventual.op';
  envelope: SignedEnvelope<LwwOpPayload | CounterMapAddPayload>;
}

interface CrdtSyncWire {
  kind: 'crdt.sync';
  lww: Record<string, { value: unknown; hlc: HlcTimestamp | null }>;
  counterMap: Record<
    string,
    { applied: Record<string, { key: string; delta: number }> }
  >;
}

interface TransientUpdateWire {
  kind: 'transient.update';
  field: string;
  value: unknown;
  fromClientId: string;
  fromUserId: number;
}

interface SnapshotRequestWire {
  kind: 'sync.snapshot_request';
}

interface SnapshotResponseWire {
  kind: 'sync.snapshot_response';
  snapshot: SerializedSharedState;
}

export interface SerializedSharedState {
  lastSeq: number;
  hlcWatermark: HlcTimestamp;
  ordered: Record<string, unknown>;
  lww: Record<string, { value: unknown; hlc: HlcTimestamp | null }>;
  counterMap: Record<
    string,
    { applied: Record<string, { key: string; delta: number }> }
  >;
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
  getBroadcasterClientId(): string | null;
  getEpoch(): number;
  commitEventsToServer(
    epoch: number,
    events: CommittedEventItem[]
  ): Promise<{ epoch: number; lastSeq: number }>;
  commitSnapshotToServer(
    epoch: number,
    lastSeq: number,
    state: SerializedSharedState,
    hlcWatermark: HlcTimestamp
  ): Promise<{ epoch: number; lastSeq: number }>;
  snapshotIntervalMs: number;
  snapshotEventThreshold: number;
  autoSnapshotTimer: boolean;
}

interface PendingConfirmation {
  opId: string;
  envelope: SignedEnvelope<OrderedProposalPayload>;
  appliedSeq: number | null;
  resolve: () => void;
  reject: (err: Error) => void;
}

function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export class SharedState<S extends StateSchema> {
  #schema: S;
  #host: SharedStateHost;
  #orderedValues: Record<string, unknown> = {};
  #lwwState: Record<string, { value: unknown; hlc: HlcTimestamp | null }> = {};
  #counterMapState: Record<
    string,
    {
      totals: Record<string, number>;
      applied: Record<string, { key: string; delta: number }>;
    }
  > = {};
  #transientState: Record<string, Record<string, unknown>> = {};

  #lastSeq: number = 0;
  #persistedSeq: number = 0;
  #eventsSinceSnapshot: number = 0;
  #lastSnapshotLocalTime: number = 0;
  #snapshotTimerId: number | null = null;
  #opCounter: number = 0;

  #appliedOrderedOpIds: Set<string> = new Set();
  #bufferedOrderedEvents: Map<number, OrderedEventWire> = new Map();
  #pendingConfirmations: Map<string, PendingConfirmation> = new Map();
  #commitChain: Promise<void> = Promise.resolve();

  #listeners: Map<string, Set<(...args: never[]) => void>> = new Map();
  #publicKeyCache: Map<string, CryptoKey> = new Map();
  #pendingInbound: Set<Promise<void>> = new Set();
  #unsubMesh: (() => void)[] = [];
  #destroyed: boolean = false;
  #isReady: boolean = false;

  #readyResolve!: () => void;
  ready: Promise<void>;

  #markReady(): void {
    if (!this.#isReady) {
      this.#isReady = true;
      this.#readyResolve();
    }
  }

  constructor(
    schema: S,
    host: SharedStateHost,
    initialServerHydration?: {
      snapshot: RoomEventRecord | null;
      events: RoomEventRecord[];
    }
  ) {
    this.#schema = schema;
    this.#host = host;
    this.#lastSnapshotLocalTime = host.clock.performance.now();
    this.ready = new Promise<void>((resolve) => {
      this.#readyResolve = resolve;
    });

    for (const [key, def] of Object.entries(schema)) {
      if (def.kind === 'ordered' || def.kind === 'orderedList') {
        this.#orderedValues[key] = cloneValue(def.initial);
      } else if (def.kind === 'lww') {
        this.#lwwState[key] = { value: cloneValue(def.initial), hlc: null };
      } else if (def.kind === 'counterMap') {
        this.#counterMapState[key] = { totals: {}, applied: {} };
      } else if (def.kind === 'transient') {
        this.#transientState[key] = {};
      }
    }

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
      host.mesh.onPeerLeft((clientId) => {
        this.#handlePeerLeft(clientId);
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
      // p2p_only mode: broadcaster starts ready immediately; late joiners request a live snapshot over WebRTC.
      const broadcasterId = host.getBroadcasterClientId();
      if (!broadcasterId || broadcasterId === host.localClientId) {
        this.#markReady();
      } else {
        const req: SnapshotRequestWire = { kind: 'sync.snapshot_request' };
        host.mesh.sendTo(broadcasterId, 'ordered', req);
      }
    }
  }

  get lastSeq(): number {
    return this.#lastSeq;
  }

  get persistedSeq(): number {
    return this.#persistedSeq;
  }

  get<K extends keyof S & string>(field: K): FieldValue<S[K]> {
    const def = this.#schema[field];
    if (!def) {
      throw new Error(`Unknown state field: ${field}`);
    }
    if (def.kind === 'ordered' || def.kind === 'orderedList') {
      return cloneValue(this.#orderedValues[field]) as FieldValue<S[K]>;
    }
    if (def.kind === 'lww') {
      return cloneValue(this.#lwwState[field].value) as FieldValue<S[K]>;
    }
    if (def.kind === 'counterMap') {
      return { ...this.#counterMapState[field].totals } as FieldValue<S[K]>;
    }
    return { ...this.#transientState[field] } as FieldValue<S[K]>;
  }

  on<K extends keyof S & string>(
    event: `change:${K}`,
    listener: (value: FieldValue<S[K]>, meta: StateChangeMeta) => void
  ): () => void;
  on(
    event: 'change',
    listener: (
      field: keyof S & string,
      value: unknown,
      meta: StateChangeMeta
    ) => void
  ): () => void;
  on(event: string, listener: (...args: never[]) => void): () => void {
    let set = this.#listeners.get(event);
    if (!set) {
      set = new Set();
      this.#listeners.set(event, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
    };
  }

  /**
   * Waits for any in-flight async inbound message verification/application to finish.
   */
  async flush(): Promise<void> {
    while (this.#pendingInbound.size > 0) {
      await Promise.all(Array.from(this.#pendingInbound));
    }
  }

  #emitChange(field: string, value: unknown, meta: StateChangeMeta): void {
    const fieldListeners = this.#listeners.get(`change:${field}`);
    if (fieldListeners) {
      for (const listener of fieldListeners) {
        (listener as (value: unknown, meta: StateChangeMeta) => void)(
          cloneValue(value),
          meta
        );
      }
    }
    const globalListeners = this.#listeners.get('change');
    if (globalListeners) {
      for (const listener of globalListeners) {
        (
          listener as (
            field: string,
            value: unknown,
            meta: StateChangeMeta
          ) => void
        )(field, cloneValue(value), meta);
      }
    }
  }

  #nextOpId(): string {
    return `${this.#host.localClientId}:${++this.#opCounter}`;
  }

  async set<K extends SettableKeys<S> & string>(
    field: K,
    value: FieldValue<S[K]>
  ): Promise<void> {
    const def = this.#schema[field];
    if (!def) {
      throw new Error(`Unknown state field: ${field}`);
    }

    if (def.kind === 'ordered' || def.kind === 'orderedList') {
      const opId = this.#nextOpId();
      const proposal: OrderedProposalPayload = {
        opId,
        kind: 'ordered.set',
        field,
        value: cloneValue(value),
      };
      return this.#submitOrderedProposal(proposal);
    }

    if (def.kind === 'lww') {
      const opId = this.#nextOpId();
      const hlc = this.#host.hlc.tick();
      const op: LwwOpPayload = {
        opId,
        kind: 'lww.set',
        field,
        value: cloneValue(value),
        hlc,
      };
      const envelope = await signEnvelope(
        this.#host.localUserId,
        this.#host.localKid,
        op,
        this.#host.localPrivateKey,
        this.#host.crypto.subtle
      );
      this.#applyLwwOp(op, {
        source: 'local',
        fromUserId: this.#host.localUserId,
        fromClientId: this.#host.localClientId,
      });
      const wire: EventualOpWire = { kind: 'eventual.op', envelope };
      this.#host.mesh.broadcast('eventual', wire);
      return;
    }

    throw new Error(`Field "${field}" does not support set()`);
  }

  /**
   * Appends an item to an orderedList field in strict global broadcaster order
   * without risk of overwriting concurrent appends from other peers.
   */
  async push<K extends OrderedListKeys<S> & string>(
    field: K,
    item: S[K] extends OrderedListFieldDef<infer T> ? T : never
  ): Promise<void> {
    const def = this.#schema[field];
    if (!def || def.kind !== 'orderedList') {
      throw new Error(`Field "${field}" is not an orderedList`);
    }
    const proposal: OrderedProposalPayload = {
      opId: this.#nextOpId(),
      kind: 'ordered.push',
      field,
      item: cloneValue(item),
    };
    return this.#submitOrderedProposal(proposal);
  }

  async #submitOrderedProposal(
    proposal: OrderedProposalPayload
  ): Promise<void> {
    const envelope = await signEnvelope(
      this.#host.localUserId,
      this.#host.localKid,
      proposal,
      this.#host.localPrivateKey,
      this.#host.crypto.subtle
    );

    return new Promise<void>((resolve, reject) => {
      this.#pendingConfirmations.set(proposal.opId, {
        opId: proposal.opId,
        envelope,
        appliedSeq: null,
        resolve,
        reject,
      });
      const broadcasterId = this.#host.getBroadcasterClientId();
      if (!broadcasterId || broadcasterId === this.#host.localClientId) {
        void this.#broadcasterProcessProposal(envelope);
      } else {
        const msg: OrderedProposeWire = { kind: 'ordered.propose', envelope };
        this.#host.mesh.sendTo(broadcasterId, 'ordered', msg);
      }
    });
  }

  async add<K extends CounterMapKeys<S> & string>(
    field: K,
    key: string,
    delta: number
  ): Promise<void> {
    const def = this.#schema[field];
    if (!def || def.kind !== 'counterMap') {
      throw new Error(`Field "${field}" is not a counterMap`);
    }
    const opId = this.#nextOpId();
    const hlc = this.#host.hlc.tick();
    const op: CounterMapAddPayload = {
      opId,
      kind: 'counterMap.add',
      field,
      key,
      delta,
      hlc,
    };
    const envelope = await signEnvelope(
      this.#host.localUserId,
      this.#host.localKid,
      op,
      this.#host.localPrivateKey,
      this.#host.crypto.subtle
    );
    this.#applyCounterMapAdd(op, {
      source: 'local',
      fromUserId: this.#host.localUserId,
      fromClientId: this.#host.localClientId,
    });
    const wire: EventualOpWire = { kind: 'eventual.op', envelope };
    this.#host.mesh.broadcast('eventual', wire);
  }

  sendTransient<K extends TransientKeys<S> & string>(
    field: K,
    value: S[K] extends TransientFieldDef<infer T> ? T : unknown
  ): void {
    const def = this.#schema[field];
    if (!def || def.kind !== 'transient') {
      throw new Error(`Field "${field}" is not a transient field`);
    }
    const cloned = cloneValue(value);
    this.#transientState[field][this.#host.localClientId] = cloned;
    this.#emitChange(field, this.#transientState[field], {
      source: 'local',
      fromUserId: this.#host.localUserId,
      fromClientId: this.#host.localClientId,
    });
    const wire: TransientUpdateWire = {
      kind: 'transient.update',
      field,
      value: cloned,
      fromClientId: this.#host.localClientId,
      fromUserId: this.#host.localUserId,
    };
    this.#host.mesh.broadcast('transient', wire);
  }

  exportSnapshot(): SerializedSharedState {
    const lww: SerializedSharedState['lww'] = {};
    for (const [field, entry] of Object.entries(this.#lwwState)) {
      lww[field] = {
        value: cloneValue(entry.value),
        hlc: entry.hlc ? { ...entry.hlc } : null,
      };
    }
    const counterMap: SerializedSharedState['counterMap'] = {};
    for (const [field, entry] of Object.entries(this.#counterMapState)) {
      counterMap[field] = { applied: cloneValue(entry.applied) };
    }
    return {
      lastSeq: this.#lastSeq,
      hlcWatermark: this.#host.hlc.watermark(),
      ordered: cloneValue(this.#orderedValues),
      lww,
      counterMap,
    };
  }

  async commitSnapshot(): Promise<void> {
    if (
      this.#destroyed ||
      this.#host.persistenceMode !== 'persisted' ||
      this.#host.getBroadcasterClientId() !== this.#host.localClientId
    ) {
      return;
    }
    this.#clearSnapshotTimer();
    const epoch = this.#host.getEpoch();
    const snapshot = this.exportSnapshot();
    this.#eventsSinceSnapshot = 0;
    this.#lastSnapshotLocalTime = this.#host.clock.performance.now();
    await this.#host.commitSnapshotToServer(
      epoch,
      snapshot.lastSeq,
      snapshot,
      snapshot.hlcWatermark
    );
  }

  onBroadcasterChanged(newBroadcasterClientId: string | null): void {
    if (this.#destroyed) {
      return;
    }
    if (newBroadcasterClientId !== this.#host.localClientId) {
      this.#clearSnapshotTimer();
    }

    // Re-submit any unapplied local ordered proposals to the new broadcaster.
    for (const pending of this.#pendingConfirmations.values()) {
      if (this.#appliedOrderedOpIds.has(pending.opId)) {
        continue;
      }
      if (newBroadcasterClientId === this.#host.localClientId) {
        void this.#broadcasterProcessProposal(pending.envelope);
      } else if (newBroadcasterClientId) {
        const msg: OrderedProposeWire = {
          kind: 'ordered.propose',
          envelope: pending.envelope,
        };
        this.#host.mesh.sendTo(newBroadcasterClientId, 'ordered', msg);
      }
    }

    // In p2p_only mode, if we were still waiting for an initial snapshot and the broadcaster changed, re-request.
    if (this.#host.persistenceMode === 'p2p_only' && !this.#isReady && newBroadcasterClientId) {
      if (newBroadcasterClientId === this.#host.localClientId) {
        this.#markReady();
      } else {
        const req: SnapshotRequestWire = { kind: 'sync.snapshot_request' };
        this.#host.mesh.sendTo(newBroadcasterClientId, 'ordered', req);
      }
    }
  }

  destroy(): void {
    this.#destroyed = true;
    this.#clearSnapshotTimer();
    for (const unsub of this.#unsubMesh) {
      unsub();
    }
    this.#unsubMesh = [];
    for (const pending of this.#pendingConfirmations.values()) {
      pending.reject(new Error('Room closed before mutation was confirmed'));
    }
    this.#pendingConfirmations.clear();
    this.#listeners.clear();
  }

  #clearSnapshotTimer(): void {
    if (this.#snapshotTimerId !== null) {
      this.#host.clock.clearTimeout(this.#snapshotTimerId);
      this.#snapshotTimerId = null;
    }
  }

  #maybeScheduleOrTriggerSnapshot(): void {
    if (
      this.#destroyed ||
      this.#host.persistenceMode !== 'persisted' ||
      this.#host.getBroadcasterClientId() !== this.#host.localClientId
    ) {
      return;
    }

    const elapsed =
      this.#host.clock.performance.now() - this.#lastSnapshotLocalTime;
    const hitEventThreshold =
      this.#host.snapshotEventThreshold > 0 &&
      this.#eventsSinceSnapshot >= this.#host.snapshotEventThreshold;
    const hitTimeInterval =
      this.#host.snapshotIntervalMs > 0 &&
      elapsed >= this.#host.snapshotIntervalMs;

    if (hitEventThreshold || hitTimeInterval) {
      void this.commitSnapshot();
      return;
    }

    if (
      this.#host.autoSnapshotTimer &&
      this.#host.snapshotIntervalMs > 0 &&
      this.#snapshotTimerId === null
    ) {
      this.#snapshotTimerId = this.#host.clock.setTimeout(() => {
        this.#snapshotTimerId = null;
        void this.commitSnapshot();
      }, this.#host.snapshotIntervalMs);
    }
  }

  #hydrateFromServerRecords(
    snapshot: RoomEventRecord | null,
    events: RoomEventRecord[]
  ): void {
    if (snapshot && snapshot.event_data && typeof snapshot.event_data === 'object') {
      const data = snapshot.event_data as {
        state?: SerializedSharedState;
        lastSeq?: number;
      };
      if (data.state) {
        this.#applySerializedSnapshot(data.state, 'snapshot');
      } else if (typeof data.lastSeq === 'number') {
        this.#lastSeq = Math.max(this.#lastSeq, data.lastSeq);
      }
      this.#persistedSeq = Math.max(this.#persistedSeq, this.#lastSeq);
    }

    for (const ev of events) {
      if (!ev.event_data || typeof ev.event_data !== 'object') {
        continue;
      }
      const data = ev.event_data as {
        seq?: number;
        payload?: OrderedProposalPayload;
      };
      if (
        typeof data.seq === 'number' &&
        data.seq > this.#lastSeq &&
        data.payload &&
        (data.payload.kind === 'ordered.set' ||
          data.payload.kind === 'ordered.push')
      ) {
        this.#applyOrderedMutation(data.payload, data.seq, {
          source: 'replay',
          seq: data.seq,
          fromUserId: ev.user_id ?? undefined,
        });
        this.#lastSeq = data.seq;
        this.#persistedSeq = Math.max(this.#persistedSeq, data.seq);
      }
    }
  }

  #applySerializedSnapshot(
    snap: SerializedSharedState,
    source: 'snapshot'
  ): void {
    this.#host.hlc.importWatermark(snap.hlcWatermark);

    if (snap.lastSeq >= this.#lastSeq) {
      this.#lastSeq = snap.lastSeq;
      for (const [field, value] of Object.entries(snap.ordered || {})) {
        const kind = this.#schema[field]?.kind;
        if (kind === 'ordered' || kind === 'orderedList') {
          this.#orderedValues[field] = cloneValue(value);
          this.#emitChange(field, this.#orderedValues[field], {
            source,
            seq: snap.lastSeq,
          });
        }
      }
    }

    this.#mergeCrdtSnapshot(snap.lww || {}, snap.counterMap || {}, source);
  }

  #mergeCrdtSnapshot(
    lww: Record<string, { value: unknown; hlc: HlcTimestamp | null }>,
    counterMap: Record<
      string,
      { applied: Record<string, { key: string; delta: number }> }
    >,
    source: 'snapshot' | 'remote'
  ): void {
    for (const [field, incoming] of Object.entries(lww)) {
      const current = this.#lwwState[field];
      if (!current || !incoming.hlc) continue;
      this.#host.hlc.receive(incoming.hlc);
      if (!current.hlc || compareHlc(incoming.hlc, current.hlc) > 0) {
        current.value = cloneValue(incoming.value);
        current.hlc = { ...incoming.hlc };
        this.#emitChange(field, current.value, { source });
      }
    }

    for (const [field, incoming] of Object.entries(counterMap)) {
      const current = this.#counterMapState[field];
      if (!current) continue;
      let changed = false;
      for (const [opId, entry] of Object.entries(incoming.applied || {})) {
        if (current.applied[opId]) continue;
        current.applied[opId] = { key: entry.key, delta: entry.delta };
        current.totals[entry.key] =
          (current.totals[entry.key] || 0) + entry.delta;
        changed = true;
      }
      if (changed) {
        this.#emitChange(field, current.totals, { source });
      }
    }
  }

  #handlePeerReady(peer: PeerDirectoryEntry): void {
    // Share current CRDT (LWW + counterMap) state so late joiners converge immediately.
    const snap = this.exportSnapshot();
    const syncMsg: CrdtSyncWire = {
      kind: 'crdt.sync',
      lww: snap.lww,
      counterMap: snap.counterMap,
    };
    this.#host.mesh.sendTo(peer.clientId, 'eventual', syncMsg);

    // If still awaiting initial p2p_only snapshot, re-request now that a mesh path is open.
    if (this.#host.persistenceMode === 'p2p_only' && !this.#isReady) {
      const broadcasterId = this.#host.getBroadcasterClientId();
      if (broadcasterId && broadcasterId !== this.#host.localClientId) {
        const req: SnapshotRequestWire = { kind: 'sync.snapshot_request' };
        this.#host.mesh.sendTo(broadcasterId, 'ordered', req);
      }
    }
  }

  #handlePeerLeft(clientId: string): void {
    for (const [field, map] of Object.entries(this.#transientState)) {
      if (clientId in map) {
        delete map[clientId];
        this.#emitChange(field, map, {
          source: 'remote',
          fromClientId: clientId,
        });
      }
    }
  }

  async #verifyOriginatorEnvelope<T>(
    envelope: SignedEnvelope<T>
  ): Promise<boolean> {
    if (!envelope || typeof envelope.kid !== 'string') {
      return false;
    }
    const cacheKey = `${envelope.senderId}:${envelope.kid}`;
    let pubKey = this.#publicKeyCache.get(cacheKey);
    if (!pubKey) {
      let jwk: JsonWebKey | null = null;
      if (envelope.senderId === this.#host.localUserId) {
        const match = this.#host.localPublicKeys.find(
          (k) => k.kid === envelope.kid && k.revoked_at === null
        );
        jwk = match?.public_key_jwk ?? null;
      } else {
        for (const entry of this.#host.mesh.getAllPeerEntries()) {
          if (entry.userId === envelope.senderId) {
            const match = entry.publicKeys.find(
              (k) => k.kid === envelope.kid && k.revoked_at === null
            );
            if (match) {
              jwk = match.public_key_jwk;
              break;
            }
          }
        }
      }
      if (!jwk) {
        return false;
      }
      pubKey = await importPublicKey(jwk, this.#host.crypto.subtle);
      this.#publicKeyCache.set(cacheKey, pubKey);
    }

    return verifyEnvelope(
      envelope,
      pubKey,
      envelope.senderId,
      this.#host.crypto.subtle
    );
  }

  async #broadcasterProcessProposal(
    envelope: SignedEnvelope<OrderedProposalPayload>
  ): Promise<void> {
    if (
      this.#destroyed ||
      this.#host.getBroadcasterClientId() !== this.#host.localClientId
    ) {
      return;
    }
    const proposal = envelope.payload;
    if (
      !proposal ||
      (proposal.kind !== 'ordered.set' && proposal.kind !== 'ordered.push')
    ) {
      return;
    }
    if (this.#appliedOrderedOpIds.has(proposal.opId)) {
      return;
    }
    const fieldKind = this.#schema[proposal.field]?.kind;
    if (
      (proposal.kind === 'ordered.set' &&
        fieldKind !== 'ordered' &&
        fieldKind !== 'orderedList') ||
      (proposal.kind === 'ordered.push' && fieldKind !== 'orderedList')
    ) {
      return;
    }
    const valid = await this.#verifyOriginatorEnvelope(envelope);
    if (!valid) {
      return;
    }
    if (this.#appliedOrderedOpIds.has(proposal.opId)) {
      return;
    }

    const epoch = this.#host.getEpoch();
    const seq = ++this.#lastSeq;
    const isLocal = envelope.senderId === this.#host.localUserId;

    this.#applyOrderedMutation(proposal, seq, {
      source: isLocal ? 'local' : 'remote',
      seq,
      fromUserId: envelope.senderId,
    });

    const wire: OrderedEventWire = {
      kind: 'ordered.event',
      epoch,
      seq,
      envelope,
    };
    this.#host.mesh.broadcast('ordered', wire);

    if (this.#host.persistenceMode === 'p2p_only') {
      this.#resolveConfirmationIfReady(proposal.opId, seq, true);
      return;
    }

    // Persisted room: serialize commits to PostgreSQL in strict sequence order.
    const commitItem: CommittedEventItem = {
      seq,
      senderId: envelope.senderId,
      kid: envelope.kid,
      eventType: 'action',
      payload: proposal,
      signature: envelope.signature,
    };

    this.#commitChain = this.#commitChain
      .then(async () => {
        if (this.#destroyed) return;
        const ack = await this.#host.commitEventsToServer(epoch, [commitItem]);
        this.#persistedSeq = Math.max(this.#persistedSeq, ack.lastSeq);
        this.#eventsSinceSnapshot += 1;
        this.#resolveConfirmationsUpTo(this.#persistedSeq);

        const persistedWire: OrderedPersistedWire = {
          kind: 'ordered.persisted',
          epoch: ack.epoch,
          lastSeq: ack.lastSeq,
        };
        this.#host.mesh.broadcast('ordered', persistedWire);
        this.#maybeScheduleOrTriggerSnapshot();
      })
      .catch((err) => {
        const pending = this.#pendingConfirmations.get(proposal.opId);
        if (pending) {
          this.#pendingConfirmations.delete(proposal.opId);
          pending.reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
  }

  #applyOrderedMutation(
    proposal: OrderedProposalPayload,
    seq: number,
    meta: StateChangeMeta
  ): void {
    this.#appliedOrderedOpIds.add(proposal.opId);
    const fieldKind = this.#schema[proposal.field]?.kind;
    if (
      proposal.kind === 'ordered.set' &&
      (fieldKind === 'ordered' || fieldKind === 'orderedList')
    ) {
      this.#orderedValues[proposal.field] = cloneValue(proposal.value);
      this.#emitChange(proposal.field, this.#orderedValues[proposal.field], {
        ...meta,
        seq,
      });
    } else if (proposal.kind === 'ordered.push' && fieldKind === 'orderedList') {
      const list = (this.#orderedValues[proposal.field] as unknown[]) || [];
      list.push(cloneValue(proposal.item));
      this.#orderedValues[proposal.field] = list;
      this.#emitChange(proposal.field, list, {
        ...meta,
        seq,
      });
    }
    const pending = this.#pendingConfirmations.get(proposal.opId);
    if (pending) {
      pending.appliedSeq = seq;
      if (
        this.#host.persistenceMode === 'p2p_only' ||
        this.#persistedSeq >= seq
      ) {
        this.#pendingConfirmations.delete(proposal.opId);
        pending.resolve();
      }
    }
  }

  #resolveConfirmationIfReady(
    opId: string,
    seq: number,
    forcePersisted: boolean
  ): void {
    const pending = this.#pendingConfirmations.get(opId);
    if (!pending) return;
    pending.appliedSeq = seq;
    if (forcePersisted || this.#persistedSeq >= seq) {
      this.#pendingConfirmations.delete(opId);
      pending.resolve();
    }
  }

  #resolveConfirmationsUpTo(persistedSeq: number): void {
    for (const [opId, pending] of this.#pendingConfirmations) {
      if (pending.appliedSeq !== null && pending.appliedSeq <= persistedSeq) {
        this.#pendingConfirmations.delete(opId);
        pending.resolve();
      }
    }
  }

  #drainBufferedOrderedEvents(): void {
    while (this.#bufferedOrderedEvents.has(this.#lastSeq + 1)) {
      const next = this.#bufferedOrderedEvents.get(this.#lastSeq + 1)!;
      this.#bufferedOrderedEvents.delete(next.seq);
      this.#lastSeq = next.seq;
      const isLocal = next.envelope.senderId === this.#host.localUserId;
      this.#applyOrderedMutation(next.envelope.payload, next.seq, {
        source: isLocal ? 'local' : 'remote',
        seq: next.seq,
        fromUserId: next.envelope.senderId,
      });
    }
  }

  #applyLwwOp(op: LwwOpPayload, meta: StateChangeMeta): void {
    const current = this.#lwwState[op.field];
    if (!current) return;
    this.#host.hlc.receive(op.hlc);
    if (!current.hlc || compareHlc(op.hlc, current.hlc) > 0) {
      current.value = cloneValue(op.value);
      current.hlc = { ...op.hlc };
      this.#emitChange(op.field, current.value, meta);
    }
  }

  #applyCounterMapAdd(op: CounterMapAddPayload, meta: StateChangeMeta): void {
    const current = this.#counterMapState[op.field];
    if (!current || current.applied[op.opId]) return;
    this.#host.hlc.receive(op.hlc);
    current.applied[op.opId] = { key: op.key, delta: op.delta };
    current.totals[op.key] = (current.totals[op.key] || 0) + op.delta;
    this.#emitChange(op.field, current.totals, meta);
  }

  async #handleMeshMessage(
    fromClientId: string,
    channel: MeshChannelName,
    raw: unknown
  ): Promise<void> {
    if (this.#destroyed || !raw || typeof raw !== 'object') {
      return;
    }
    const msg = raw as { kind?: string };

    if (channel === 'ordered') {
      if (msg.kind === 'ordered.propose') {
        const wire = raw as OrderedProposeWire;
        await this.#broadcasterProcessProposal(wire.envelope);
        return;
      }

      if (msg.kind === 'ordered.event') {
        const wire = raw as OrderedEventWire;
        if (wire.epoch < this.#host.getEpoch()) {
          return;
        }
        if (wire.seq <= this.#lastSeq) {
          return;
        }
        const valid = await this.#verifyOriginatorEnvelope(wire.envelope);
        if (!valid) {
          return;
        }
        if (wire.seq === this.#lastSeq + 1) {
          this.#lastSeq = wire.seq;
          const isLocal = wire.envelope.senderId === this.#host.localUserId;
          this.#applyOrderedMutation(wire.envelope.payload, wire.seq, {
            source: isLocal ? 'local' : 'remote',
            seq: wire.seq,
            fromUserId: wire.envelope.senderId,
            fromClientId,
          });
          this.#drainBufferedOrderedEvents();
        } else if (wire.seq > this.#lastSeq + 1) {
          this.#bufferedOrderedEvents.set(wire.seq, wire);
        }
        return;
      }

      if (msg.kind === 'ordered.persisted') {
        const wire = raw as OrderedPersistedWire;
        if (wire.epoch >= this.#host.getEpoch()) {
          this.#persistedSeq = Math.max(this.#persistedSeq, wire.lastSeq);
          this.#resolveConfirmationsUpTo(this.#persistedSeq);
        }
        return;
      }

      if (msg.kind === 'sync.snapshot_request') {
        const response: SnapshotResponseWire = {
          kind: 'sync.snapshot_response',
          snapshot: this.exportSnapshot(),
        };
        this.#host.mesh.sendTo(fromClientId, 'ordered', response);
        return;
      }

      if (msg.kind === 'sync.snapshot_response') {
        const wire = raw as SnapshotResponseWire;
        this.#applySerializedSnapshot(wire.snapshot, 'snapshot');
        this.#drainBufferedOrderedEvents();
        this.#markReady();
        return;
      }
    }

    if (channel === 'eventual') {
      if (msg.kind === 'eventual.op') {
        const wire = raw as EventualOpWire;
        const valid = await this.#verifyOriginatorEnvelope(wire.envelope);
        if (!valid) {
          return;
        }
        const op = wire.envelope.payload;
        if (op.kind === 'lww.set') {
          this.#applyLwwOp(op, {
            source: 'remote',
            fromUserId: wire.envelope.senderId,
            fromClientId,
          });
        } else if (op.kind === 'counterMap.add') {
          this.#applyCounterMapAdd(op, {
            source: 'remote',
            fromUserId: wire.envelope.senderId,
            fromClientId,
          });
        }
        return;
      }

      if (msg.kind === 'crdt.sync') {
        const wire = raw as CrdtSyncWire;
        this.#mergeCrdtSnapshot(wire.lww, wire.counterMap, 'remote');
        return;
      }
    }

    if (channel === 'transient' && msg.kind === 'transient.update') {
      const wire = raw as TransientUpdateWire;
      if (this.#schema[wire.field]?.kind === 'transient') {
        this.#transientState[wire.field][fromClientId] = cloneValue(wire.value);
        this.#emitChange(wire.field, this.#transientState[wire.field], {
          source: 'remote',
          fromUserId: wire.fromUserId,
          fromClientId,
        });
      }
    }
  }
}
