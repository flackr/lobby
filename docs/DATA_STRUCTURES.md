# Lobby Shared Data Structures & Modification Commands

This document specifies the shared data structures exposed by `room.state` (`SharedState` in [`src/library/sync.ts`](../src/library/sync.ts)), their conflict-resolution semantics across consistency modes, and all supported modification commands.

---

## 1. Unified Consistency & Ordering Model

Every node in `room.state` is addressed via property navigation (`state.players.alice.score`) or `.at(key)` (for dynamic keys or reserved method names like `set`, `push`, `get`, `on`).

Every mutation targets a node and chooses one of three consistency modes (default: **`eventual`**):

| Mode | Accessor | Transport | Ordering & Conflict Rule | Persisted? |
| :--- | :--- | :--- | :--- | :--- |
| **`ordered`** | `node.ordered.<op>()` | Reliable WebRTC → Broadcaster → Peers | Broadcaster assigns strict global `seq` (and HLC); server commits in `persisted` rooms | Yes (in `persisted` rooms) |
| **`eventual`** *(default)* | `node.<op>()` or `node.eventual.<op>()` | Reliable WebRTC direct P2P broadcast | Causal version stamp `(baseSeq, hlc)`; CRDT/LWW merge converges identically everywhere | Included in snapshots |
| **`transient`** | `node.transient.<op>()` | Unreliable, unordered WebRTC (`maxRetransmits: 0`) | Ephemeral overlay; rejected if older than node's `orderedSeq` or latest `(seq, hlc)` | Never |

### Causal Precedence `(seq, hlc)`, Parent Replacement Guards & Optimistic Concurrency (`{ ifUnmodified: true }`)
- Every node tracks `orderedSeq` (the highest ordered `seq` that directly wrote/replaced the node), `writeStamp` (the `(seq, hlc)` stamp of its latest direct `set`/`delete`), and `lastModStamp` (the latest committed version stamp on the node or its subtree).
- An `eventual` or `transient` mutation carries the sender's `baseSeq` at call time and an HLC timestamp anchored to `room.now()`. If an `ordered` update with a higher `seq` has already superseded that path, stale `eventual`/`transient` updates are rejected.
- **Strict-ancestor replacement guard (`ordered` & `eventual`):** Every mutation on a nested path records the observed replacement version of its strict ancestors (`baseSeq` and `parentStamp`). If an ancestor object was concurrently replaced or deleted (`set` or `delete`) before the child mutation applies, the stale child write will **not** apply onto the new object (or resurrect a deleted parent) — `ordered` writes reject with `StateConflictError` (`code: 'ANCESTOR_MODIFIED'`), and `eventual` writes do not apply and reject with `StateConflictError` when the broadcaster responds. Concurrent writes to sibling keys on the same unchanged parent continue to succeed cleanly.
- **`{ ifUnmodified: true }` (`ordered` mode only):** Pass `{ ifUnmodified: true }` in `MutationOptions` on any ordered mutation (`set`, `patch`, `delete`, `add`, list/set ops, or inside a `transaction`) to enforce optimistic concurrency. The broadcaster verifies that the target node has not been modified since the version this client observed; if another peer modified it first (including ABA transitions), the promise rejects with `StateConflictError` (`code: 'VERSION_CONFLICT'`) so the caller can re-read and retry cleanly.

### Promise Settlement Guarantees & Typed Errors
- **`ordered` promises:** Sent once on the reliable ordered WebRTC channel and re-flushed automatically (`opId`-deduplicated) whenever the transport reconnects or the broadcaster changes. If confirmations stall on a silently black-holed connection past `confirmationStallTimeoutMs` (default `4000 ms`), Lobby tears down the stalled connection and escalates to recovery / broadcaster failover instead of spamming the same channel or hanging indefinitely.
- **`eventual` promises:** Update local state immediately (so synchronous UI and chained writes stay responsive), while the returned promise stays pending until at least the active broadcaster receives and acknowledges the op via coalesced cumulative sequence acks (`eventual.ack { upToSeq }`), re-flushing automatically across reconnects and handoffs.
- **Typed rejection errors** (exported from the SDK):
  - `RoomDisconnectedError` (`code`: `'ROOM_DISCONNECTED' | 'ROOM_LEFT' | 'ROOM_DESTROYED'`): rejects all pending `ordered` and `eventual` promises (and any new writes attempted while disconnected) as soon as `connectionStatus` becomes `'disconnected'`, the room closes, or `room.leave()` is called.
  - `StateConflictError` (`code`: `'VERSION_CONFLICT' | 'ANCESTOR_MODIFIED' | 'ORDERED_SUPERSEDED' | 'STATE_DIVERGED'`): rejects when `{ ifUnmodified: true }` fails, a parent object was replaced/deleted, a newer ordered write superseded an eventual op, or split-brain divergence invalidated unpersisted local events.
  - `TypeError`: rejects on structural/type mismatches (e.g., `add()` on a non-number or `push()` on a non-array).

### Observing Changes
Any node (root, nested object, list, set, or leaf) can be observed with `node.on((node, change) => ...)`, returning an `unsubscribe()` function:
- `change` carries `{ op, path, relativePath, source, consistency, seq, fromUserId, fromClientId, value, item, delta }`.
- Observers on an ancestor fire whenever that node or any descendant changes, with `change.relativePath` identifying the exact child affected.

---

## 2. Core Data Structures

### 2.1 Objects / Dictionaries (`{}`)

Nested key-value maps whose child keys can be mutated independently without clobbering sibling keys.

| Command | Modes | Semantics |
| :--- | :--- | :--- |
| `node.get()` | Read | Returns a cloned plain JS object (merging defaults, durable state, and active transient overlays). |
| `node.set(obj, opts?)` | `ordered`, `eventual`, `transient` | Replaces the entire object node (and recursively initializes child nodes) using LWW `(seq, hlc)`. |
| `node.patch(partial, opts?)` | `ordered`, `eventual`, `transient` | Recursively updates only keys present in `partial` without erasing sibling keys. Setting a key to `undefined` erases that key (`null` is preserved as a normal JSON value). For nested arrays, accepts either a sparse numeric-index object (`{ 1: 'x', 2: undefined }`) or an array diffed locally into element-ID list ops. |
| `node.delete(opts?)` | `ordered`, `eventual`, `transient` | Marks the node deleted (tombstone at `(seq, hlc)`). |
| `node.clear(opts?)` | `ordered`, `eventual` | Deletes all currently known keys in the object without erasing concurrent additions from other peers. |
| `node.at(key)` | Navigation | Returns the child `StateNode` for any string key (safe for user IDs, emoji, or reserved names). |
| `node.on(fn)` | Subscribe | Fires on any mutation at this object or any nested descendant. |

#### Patch Helper: `createPatch(prev, next)`
Lobby exports `createPatch(prev, next)` to generate a minimal recursive patch object between two snapshots:
- Changed leaf values appear as their new value.
- Removed object keys appear with value `undefined` (which `node.patch(...)` translates into explicit deletes).
- Unchanged keys/subtrees are omitted.
- For arrays, same-length index edits emit a sparse numeric-index patch (`{ 1: newVal }`), while insertions/removals preserve surviving object references so `node.patch(...)` matches them via internal element IDs.

```ts
const before = state.player.get();
const after = { ...before, hp: 75, shield: undefined };
const patch = createPatch(before, after);
if (patch) {
  await state.player.patch(patch);
}
```

---

### 2.2 Primitives, Counters & Monotonic Bounds (Numbers, Strings, Booleans, `null`)

| Command | Modes | Semantics |
| :--- | :--- | :--- |
| `node.get()` | Read | Returns the current primitive value. |
| `node.set(value, opts?)` | `ordered`, `eventual`, `transient` | LWW assignment by `(seq, hlc)`. Resets `baseValue` and supersedes older `add`/`setMax`/`setMin` updates from earlier versions. |
| `node.add(delta, opts?)` | `ordered`, `eventual` | Commutative numeric addition (PN-counter semantics via per-`opId` delta map). In `ordered` mode, optional `{ min, max }` clamps the resulting value atomically on the broadcaster (e.g. HP `0..100`). |
| `node.setMax(value, opts?)` | `ordered`, `eventual` | Commutative monotonic maximum register (`Math.max`). Ideal for high scores or latest milestones without requiring `ordered`. |
| `node.setMin(value, opts?)` | `ordered`, `eventual` | Commutative monotonic minimum register (`Math.min`). Ideal for best lap times or earliest timestamps. |
| `node.toggle(opts?)` | `ordered` | Atomically flips a boolean (`!current`) at the broadcaster without race conditions from concurrent `set(!current)`. |
| `node.delete(opts?)` | `ordered`, `eventual`, `transient` | Deletes the leaf key. |

---

### 2.3 Lists / Ordered Arrays (`[]`) — Transparent Element-ID CRDT Sequence (RGA)

Plain index-based operations sent over the network fail under concurrency (e.g., `removeAt(2)` colliding with a concurrent `unshift(x)` deletes the wrong item). Lobby solves this transparently using an internal **Replicated Growable Array (RGA)** so game developers work directly with items and never manage element IDs:

```ts
interface ListElementRecord {
  id: string;                 // Internal immutable element ID (e.g. opId)
  afterId: string | null;     // Anchor element ID (null = head / start of list)
  atTail?: boolean;           // Distinguishes tail appends (push) from head/middle inserts
  value: unknown;             // Element payload
  insertStamp: VersionStamp;  // Deterministic tie-breaker for concurrent inserts at same anchor
  valueStamp?: VersionStamp;  // LWW stamp for in-place item updates
  moveStamp?: VersionStamp;   // LWW stamp for concurrent-safe reordering
  deleted?: boolean;          // Tombstone flag (keeps anchor valid for concurrent inserts)
  deleteStamp?: VersionStamp;
}
```

**Transparent `WeakMap` item-ID resolution:**
- Every **object item** returned by `list.get()`, emitted in `change.item`, or passed to `push` / `unshift` / `insert*` is associated with its internal `itemId` in a `WeakMap<object, string>`. No extra properties are added to developer objects, and even structurally identical object instances resolve unambiguously to their own `itemId`.
- For **primitive items** (strings, numbers, booleans) or cloned objects not in the `WeakMap`, Lobby falls back to matching the first live element by deep equality (or use `*At(index)` helpers when disambiguating duplicate primitives).

| Command | Modes | Semantics |
| :--- | :--- | :--- |
| `list.get()` | Read | Returns a cloned JS array of current live elements (registering object items in the internal `WeakMap`). |
| `list.has(item)` | Read | Returns `true` if the item is currently live in the list. |
| `list.set(array, opts?)` | `ordered`, `eventual`, `transient` | Replaces the entire array via LWW `(seq, hlc)`. |
| `list.push(item, opts?)` | `ordered`, `eventual`, `transient` | Appends `item` to the end of the list. |
| `list.unshift(item, opts?)` | `ordered`, `eventual` | Prepends `item` to the start of the list (`afterId: null`). |
| `list.insertAfter(anchorItem, item, opts?)` | `ordered`, `eventual` | Inserts `item` immediately after `anchorItem` (`null` = start of list). Works even if `anchorItem` was concurrently removed. |
| `list.insertBefore(anchorItem, item, opts?)` | `ordered`, `eventual` | Inserts `item` immediately before `anchorItem` (`null` = end of list). |
| `list.insertAt(index, item, opts?)` | `ordered`, `eventual` | Resolves `index` locally to the neighboring element's internal `afterId` before sending. |
| `list.remove(item, opts?)` | `ordered`, `eventual` | Tombstones `item`'s internal `itemId`. Immune to concurrent index shifts; idempotent. |
| `list.removeAt(index, opts?)` | `ordered`, `eventual` | Resolves `index` locally to its internal `itemId` before sending. |
| `list.setItem(item, nextValue, opts?)` | `ordered`, `eventual` | Updates `item`'s value in place by its internal `itemId` (LWW) without disturbing list order. |
| `list.setAt(index, nextValue, opts?)` | `ordered`, `eventual` | Resolves `index` locally to its internal `itemId` and updates its value in place. |
| `list.moveAfter(item, anchorItem, opts?)` | `ordered`, `eventual` | Moves `item` immediately after `anchorItem` (`null` = start) using LWW `moveStamp` with cycle prevention—never duplicates items under concurrent moves. |
| `list.moveAt(fromIndex, toIndex, opts?)` | `ordered`, `eventual` | Resolves indices locally to internal IDs and moves the element. |
| `list.pop(opts?)` / `list.shift(opts?)` | `ordered` | Atomically removes and returns (`Promise<T \| undefined>`) the last / first live element at the broadcaster (e.g., drawing a card from a deck so two players never draw the same card). |
| `list.patch(sparseOrArray, opts?)` | `ordered`, `eventual` | Applies either a sparse numeric-index patch (`{ 1: 'new', 2: undefined }`) resolved locally to internal element IDs, or diffs a replacement array against current elements into minimal element-ID `remove`/`insert`/`move`/`setItem` ops. |
| `list.clear(opts?)` | `ordered`, `eventual` | Removes all currently live elements without erasing concurrent insertions from other peers. |

---

### 2.4 Sets — Observed-Remove Set (`Set<T>`)

Initialize a set node via `defineState({ readyPlayers: new Set<string>() })` or `state.readyPlayers.set(new Set(['alice']))`. Uses **add-wins Observed-Remove Set (OR-Set)** semantics so concurrent `add(x)` and `remove(x)` never lose the addition.

| Command | Modes | Semantics |
| :--- | :--- | :--- |
| `set.get()` | Read | Returns a fresh `Set<T>` of current live values. |
| `set.has(value)` | Read | Returns `true` if `value` is currently in the set. |
| `set.set(newSet, opts?)` | `ordered`, `eventual`, `transient` | Replaces the set via LWW `(seq, hlc)`. |
| `set.add(value, opts?)` | `ordered`, `eventual` | Adds `value` tagged with a unique `opId` (supports primitives and plain JSON objects). |
| `set.remove(value, opts?)` | `ordered`, `eventual` | Removes all currently observed add-tags for `value` (concurrent remote `add(value)` wins). |
| `set.clear(opts?)` | `ordered`, `eventual` | Removes all currently observed elements without erasing concurrent additions from other peers. |

---

### 2.5 Atomic Multi-Path Transactions (`ordered` Only)

Bundle multiple mutations across different paths into a single signed `ordered` event with one `seq` number:

```ts
await state.ordered.transaction((tx) => {
  tx.players.at(userId).gold.add(-50, { min: 0, ifUnmodified: true });
  tx.players.at(userId).inventory.push({ kind: 'shield' });
});
```

- Validated atomically on the broadcaster (all sub-ops succeed together under one `seq`, or if any sub-op fails type/version checks, the entire transaction rejects with zero partial state changes).

---

### 2.6 Built-In Room Metadata (`room.description`)

Outside of `room.state`, `LobbyRoom` exposes a synchronized room description node:
- `room.description.get()` / `room.description.set(str | null)` / `room.description.on((node, change) => ...)`
- Uses LWW HLC synchronization across the P2P mesh; the active broadcaster automatically persists updates to `rooms.description` in PostgreSQL via `room.update`.

---

## 3. Command Summary Matrix

| Data Structure | Command | `ordered` | `eventual` | `transient` |
| :--- | :--- | :---: | :---: | :---: |
| **Any Node** | `get()`, `on(fn)` | Read | Read | Read |
| **Any Node** | `set(value, opts?)`, `delete(opts?)` | Yes | Yes | Yes |
| **Any Node** | `{ ifUnmodified: true }` option | Yes | — | — |
| **Object / Map** | `at(key)` / property nav | Nav | Nav | Nav |
| **Object / Map** | `patch(partial, opts?)` | Yes | Yes | Yes |
| **Object / Map** | `clear(opts?)` | Yes | Yes | — |
| **Number** | `add(delta, opts?)` *(optional `{ min, max }` in `ordered`)* | Yes | Yes | Yes |
| **Number** | `setMax(value, opts?)`, `setMin(value, opts?)` | Yes | Yes | — |
| **Boolean** | `toggle(opts?)` | Yes | — | — |
| **List / Array** | `push(item, opts?)` | Yes | Yes | Yes |
| **List / Array** | `unshift`, `insertAfter`, `insertBefore`, `insertAt` | Yes | Yes | — |
| **List / Array** | `remove(item)`, `removeAt(index)` | Yes | Yes | — |
| **List / Array** | `setItem(item, v)`, `setAt(index, v)` | Yes | Yes | — |
| **List / Array** | `moveAfter(item, anchor)`, `moveAt(from, to)` | Yes | Yes | — |
| **List / Array** | `pop()`, `shift()` *(returns removed item)* | Yes | — | — |
| **List / Array** | `patch(sparseOrArray)`, `clear()`, `has(item)` | Yes | Yes | — |
| **Set** | `add(v)`, `remove(v)`, `clear()`, `has(v)` | Yes | Yes | — |
| **Root (`state`)** | `transaction(fn)` | Yes | — | — |
| **Room Meta** | `room.description.get/set/on` | — | Yes (+DB) | — |
