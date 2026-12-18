# Lobby Shared Data Structures & Modification Commands

This document specifies the shared data structures exposed by `room.state` (`SharedState` in [`src/library/sync.ts`](../src/library/sync.ts)), their conflict-resolution semantics across consistency modes, and proposed extensions for concurrent-safe list editing and additional primitives.

> **Status Legend:** Commands marked **Implemented** work in `src/library/sync.ts` today. Commands marked **Proposed** are design targets under discussion before implementation.

---

## 1. Unified Consistency & Ordering Model

Every node in `room.state` is addressed via property navigation (`state.players.alice.score`) or `.at(key)` (for dynamic keys or reserved method names like `set`, `push`, `get`, `on`).

Every mutation targets a node and chooses one of three consistency modes (default: **`eventual`**):

| Mode | Accessor | Transport | Ordering & Conflict Rule | Persisted? |
| :--- | :--- | :--- | :--- | :--- |
| **`ordered`** | `node.ordered.<op>()` | Reliable WebRTC → Broadcaster → Peers | Broadcaster assigns strict global `seq` (and HLC); server commits in `persisted` rooms | Yes (in `persisted` rooms) |
| **`eventual`** *(default)* | `node.<op>()` or `node.eventual.<op>()` | Reliable WebRTC direct P2P broadcast | Causal version stamp `(baseSeq, hlc)`; CRDT/LWW merge converges identically everywhere | Included in snapshots |
| **`transient`** | `node.transient.<op>()` | Unreliable, unordered WebRTC (`maxRetransmits: 0`) | Ephemeral overlay; rejected if older than node's `orderedSeq` or latest `(seq, hlc)` | Never |

### Causal Precedence `(seq, hlc)`
- Every node tracks `orderedSeq` (the highest ordered `seq` that modified the node or any of its ancestors).
- An `eventual` or `transient` mutation carries the sender's `baseSeq` at call time and an HLC timestamp anchored to `room.now()`.
- If an `ordered` update with a higher `seq` has already superseded that path, stale `eventual`/`transient` updates from an earlier `baseSeq` are rejected—ensuring mixed-consistency operations stay causally coherent.

### Observing Changes
Any node (root, nested object, list, or leaf) can be observed with `node.on((node, change) => ...)`, returning an `unsubscribe()` function:
- `change` carries `{ op, path, relativePath, source, consistency, seq, fromUserId, fromClientId, value, item, delta }`.
- Observers on an ancestor fire whenever that node or any descendant changes, with `change.relativePath` identifying the exact child affected.

---

## 2. Core Data Structures

### 2.1 Objects / Dictionaries (`{}`)

Nested key-value maps whose child keys can be mutated independently without clobbering sibling keys.

#### Implemented Commands
| Command | Modes | Semantics |
| :--- | :--- | :--- |
| `node.get()` | Read | Returns a cloned plain JS object (merging defaults, durable state, and active transient overlays). |
| `node.set(obj)` | `ordered`, `eventual`, `transient` | Replaces the entire object node (and recursively initializes child nodes) using LWW `(seq, hlc)`. |
| `node.delete()` | `ordered`, `eventual`, `transient` | Marks the node deleted (tombstone at `(seq, hlc)` so concurrent older writes cannot resurrect it). |
| `node.at(key)` | Navigation | Returns the child `StateNode` for any string key (safe for user IDs, emoji, or reserved names). |
| `node.on(fn)` | Subscribe | Fires on any mutation at this object or any nested descendant. |

#### Proposed Commands
| Command | Modes | Semantics |
| :--- | :--- | :--- |
| `node.patch(partial)` | `ordered`, `eventual`, `transient` | Updates only the keys present in `partial` without erasing sibling keys (unlike `set(obj)` which replaces the whole map). |
| `node.setIfAbsent(value)` | `ordered` | Sets the key only if currently unset/deleted; rejects if another player already claimed it (e.g., claiming a player seat or picking up a unique item). |
| `node.compareAndSet(expected, next)` | `ordered` | Atomically updates the node to `next` only if the broadcaster's current value deep-equals `expected`, otherwise rejects. |

---

### 2.2 Primitives & Counters (Numbers, Strings, Booleans, `null`)

Leaf values supporting LWW assignment plus commutative numeric accumulation.

#### Implemented Commands
| Command | Modes | Semantics |
| :--- | :--- | :--- |
| `node.get()` | Read | Returns the current primitive value (for numbers with pending `add` ops, returns `baseValue + sum(adds)`). |
| `node.set(value)` | `ordered`, `eventual`, `transient` | LWW assignment by `(seq, hlc)`. Setting a number resets its `baseValue` and supersedes older `add` deltas from earlier versions. |
| `node.add(delta)` | `ordered`, `eventual` | Commutative numeric addition (PN-counter semantics via per-`opId` delta map). Concurrent `add(+1)` and `add(+3)` from different peers always converge to `+4`. Rejects on non-numeric nodes. |
| `node.delete()` | `ordered`, `eventual`, `transient` | Deletes the leaf key. |

#### Proposed Commands
| Command | Modes | Semantics |
| :--- | :--- | :--- |
| `node.max(value)` / `node.min(value)` | `ordered`, `eventual` | Commutative monotonic register (keeps `Math.max` / `Math.min`). Ideal for high scores, best lap times, or earliest timestamps without requiring `ordered`. |
| `node.add(delta, { min, max })` | `ordered` | Clamped numeric delta evaluated at the broadcaster (e.g. HP clamped to `0..100`, or currency that cannot drop below `0`). |
| `node.toggle()` | `ordered` | Flips a boolean at the broadcaster without race conditions from concurrent `set(!current)`. |

---

### 2.3 Lists / Ordered Arrays (`[]`)

#### Implemented Commands
| Command | Modes | Semantics |
| :--- | :--- | :--- |
| `node.get()` | Read | Returns a cloned JS array of current elements. |
| `node.set(array)` | `ordered`, `eventual`, `transient` | Replaces the entire array via LWW `(seq, hlc)` (clears prior pushes from earlier versions). |
| `node.push(item)` | `ordered`, `eventual` | Appends `item` to the list. Concurrent pushes are deterministically ordered by `(ordered, seq, hlc, opId)`. Rejects if the node is not an array. |
| `node.delete()` | `ordered`, `eventual`, `transient` | Deletes the list node. |

#### The Gap: Concurrent Insertions, Removals & Reordering
Currently, lists are **append-only** (`push`) unless replaced wholesale via `set(newArray)`. Plain index-based operations sent over the network fail under concurrency:

```text
Initial list: [A, B, C, D]
- Peer 1 wants to remove C      -> sends removeAt(2)
- Peer 2 inserts X at front     -> sends insertAt(0, X)  => [X, A, B, C, D]
- Peer 1's removeAt(2) arrives  -> deletes index 2 (B instead of C!)
```

Even in `ordered` mode, if a client resolves its action against a stale index before the broadcaster processes an earlier insert/remove from another peer, index-based wire commands operate on the wrong element.

#### Proposed Design: Transparent Element-ID CRDT Sequence (RGA)

To make insertions, removals, and moves immune to concurrent edits elsewhere in the array **without forcing game developers to manage element IDs**, Lobby assigns every list element an **internal, immutable `itemId`** (e.g., the `opId` of the operation that created it) and links it relative to a neighboring element rather than a numeric index:

```ts
interface ListElementRecord {
  id: string;                 // Internal immutable element ID (e.g. opId)
  afterId: string | null;     // Anchor element ID (null = head / start of list)
  value: unknown;             // Element payload (or nested StateTreeNode)
  insertStamp: VersionStamp;  // Deterministic tie-breaker for concurrent inserts at same anchor
  moveStamp?: VersionStamp;   // Latest move timestamp (if reordered)
  deleted: boolean;           // Tombstone flag (keeps anchor valid for concurrent inserts)
  deleteStamp?: VersionStamp;
}
```

**How Lobby resolves items to internal IDs transparently:**
- When `list.get()`, `list.on(...)` (`change.item`), or `list.push(item)` / `insert*(..., item)` returns or accepts an **object item**, Lobby associates that object reference with its internal `itemId` in a **`WeakMap<object, string>`**. No extra properties are added to the developer's objects (`Object.keys`, `JSON.stringify`, and equality checks stay clean, and memory is garbage-collected automatically).
- Because the `WeakMap` tracks object identity, even if a list contains two structurally identical objects (e.g., two `{ suit: 'hearts', rank: 'A' }` cards), passing the exact object reference from `list.get()` resolves unambiguously to its own internal `itemId`.
- For **primitive items** (strings, numbers, booleans) or cloned objects not present in the `WeakMap`, Lobby falls back to matching the first live element by value equality (or the developer can use `removeAt(index)` / `insertAt(index, item)` / `moveAt(from, to)` when working with duplicate primitives).

How concurrent operations behave under RGA:
1. **Concurrent `remove` + `insert`:**
   - When Peer 1 calls `list.remove(itemC)` (or `list.removeAt(2)`), the SDK resolves `itemC` locally to its internal `idC` and sends `{ op: 'list.remove', itemId: idC }`.
   - When Peer 2 concurrently calls `list.unshift(itemX)` (`{ op: 'list.insert', afterId: null, item: itemX }`), `itemX` is inserted at the head while `idC` is tombstoned—**`itemC` is removed and `itemB` is untouched on every peer.**
   - Removing the same item concurrently on two peers is completely idempotent.
2. **Concurrent `insert` after a concurrently deleted element:**
   - Because removed elements remain as lightweight tombstones in the sequence tree until snapshot compaction (or `set([])`), an `insertAfter(itemC, itemY)` still knows exactly where `idC` sat and places `itemY` cleanly between `itemB` and `itemD`.
3. **Concurrent `insert` at the exact same spot:**
   - Two peers inserting after the same anchor item are ordered deterministically by `(seq, hlc, itemId)` so all peers converge to the exact same array order.
4. **Concurrent `move` (reordering):**
   - `moveAfter(item, anchorItem)` updates the element's internal `afterId` using an LWW `moveStamp` (detecting/breaking cycles deterministically via `itemId` order), preventing an item from ever being duplicated if two peers reorder it simultaneously (unlike `remove + insert`).

#### Proposed List Commands
| Command | Modes | Wire Target | Semantics |
| :--- | :--- | :--- | :--- |
| `list.push(item)` | `ordered`, `eventual` | Tail anchor / append | Appends `item` with an internal `itemId` (immediately registered in the `WeakMap` for object items so follow-up calls like `insertAfter(item, next)` work synchronously). |
| `list.unshift(item)` | `ordered`, `eventual` | `afterId: null` | Prepends `item` to the start of the list. |
| `list.insertAfter(anchorItem, item)` | `ordered`, `eventual` | Resolved `afterId \| null` | Inserts `item` immediately after `anchorItem` (`null` = start of list). |
| `list.insertBefore(anchorItem, item)` | `ordered`, `eventual` | Resolved predecessor `afterId` | Inserts `item` immediately before `anchorItem` (`null` = end of list). |
| `list.insertAt(index, item)` | `ordered`, `eventual` | Locally resolved `afterId` | Resolves `index` to the neighboring element's internal `afterId` at call time before sending. |
| `list.remove(item)` | `ordered`, `eventual` | Resolved `itemId` | Marks `item`'s internal `itemId` deleted (tombstone). Immune to concurrent index shifts; idempotent. |
| `list.removeAt(index)` | `ordered`, `eventual` | Locally resolved `itemId` | Resolves `index` to its internal `itemId` at call time before sending. |
| `list.moveAfter(item, anchorItem)` | `ordered`, `eventual` | Resolved `itemId`, `afterId \| null` | Moves `item` immediately after `anchorItem` (`null` = start of list) without duplicating it under concurrent moves. |
| `list.moveAt(fromIndex, toIndex)` | `ordered`, `eventual` | Locally resolved `itemId`, `afterId` | Convenience wrapper for index-based drag-and-drop / hand reordering. |
| `list.pop()` / `list.shift()` | `ordered` | Broadcaster-evaluated | Atomically removes and returns the last / first live element at the broadcaster (e.g., drawing a card from a deck so two players never draw the same card). |
| `list.item(item)` | Navigation | Resolved `itemId` | *(Optional)* Accesses an individual list element as a child `StateNode` so fields inside an item (e.g. `deck.item(card).faceUp.set(true)`) can update without replacing the element. |

> **Tombstone Compaction Note:** When a list is reset via `list.set([])` (or when a broadcaster writes a compacted snapshot after all connected peers have acknowledged up to `seq`), old tombstones can be garbage-collected safely.

---

### 2.4 Sets — Unordered Unique Collections *(Proposed)*

Today, games represent sets using objects (`state.readyPlayers.at(userId).set(true)` and `.delete()`). A first-class **OR-Set (Observed-Remove Set)** provides cleaner ergonomics for tags, ready rosters, active buffs, or unlocked items:

| Command | Modes | Semantics |
| :--- | :--- | :--- |
| `set.add(value)` | `ordered`, `eventual` | Adds a unique value tagged with an `opId`. Concurrent `add(x)` and `remove(x)` follow **add-wins** semantics (only removes tags observed at the time of `remove`). |
| `set.remove(value)` | `ordered`, `eventual` | Removes all currently observed add-tags for `value`. |
| `set.has(value)` / `set.get()` | Read | Checks membership or returns the deduplicated array/set of current values. |
| `set.clear()` | `ordered`, `eventual` | Removes all currently observed elements without erasing concurrent additions from other peers. |

---

### 2.5 Atomic Multi-Path Transactions *(Proposed, `ordered` Only)*

Many game rules mutate multiple paths that must never be observed half-applied (e.g., deducting gold from `players[id].gold` and pushing an item into `players[id].inventory`, or moving a piece from `board.a1` to `board.a2`):

```ts
await state.ordered.transaction((tx) => {
  tx.players.at(userId).gold.add(-50);
  tx.players.at(userId).inventory.push({ kind: 'shield' });
});
```

- Bundled into a single signed `ordered` event with one `seq` number.
- Applied atomically on the broadcaster and every peer (all sub-ops succeed together, or the entire transaction rejects).

---

### 2.6 Built-In Room Metadata (`room.description`)

Outside of `room.state`, `LobbyRoom` exposes a synchronized room description node (**Implemented**):
- `room.description.get()` / `room.description.set(str | null)` / `room.description.on((node, change) => ...)`
- Uses LWW HLC synchronization across the P2P mesh; the active broadcaster automatically persists updates to `rooms.description` in PostgreSQL via `room.update` so room listings (`listRooms()`) show live game metadata (e.g., current level, mode, or match settings).

---

## 3. Command Summary Matrix

| Data Structure | Command | `ordered` | `eventual` | `transient` | Status |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **Any Node** | `get()`, `on(fn)` | Read | Read | Read | **Implemented** |
| **Any Node** | `set(value)`, `delete()` | Yes | Yes | Yes | **Implemented** |
| **Object / Map** | `at(key)` / property nav | Nav | Nav | Nav | **Implemented** |
| **Object / Map** | `patch(partial)` | Yes | Yes | Yes | Proposed |
| **Object / Map** | `setIfAbsent(v)`, `compareAndSet(exp, next)` | Yes | — | — | Proposed |
| **Number** | `add(delta)` | Yes | Yes | — | **Implemented** |
| **Number** | `min(v)`, `max(v)` | Yes | Yes | — | Proposed |
| **Number** | `add(delta, { min, max })` | Yes | — | — | Proposed |
| **Boolean** | `toggle()` | Yes | — | — | Proposed |
| **List / Array** | `push(item)` | Yes | Yes | — | **Implemented** |
| **List / Array** | `unshift`, `insertAfter`, `insertBefore`, `insertAt` | Yes | Yes | — | Proposed |
| **List / Array** | `remove(item)`, `removeAt(index)` | Yes | Yes | — | Proposed |
| **List / Array** | `moveAfter(item, anchor)`, `moveAt(from, to)` | Yes | Yes | — | Proposed |
| **List / Array** | `pop()`, `shift()` | Yes | — | — | Proposed |
| **List / Array** | `item(item)` | Nav | Nav | — | Proposed |
| **Set** | `add(v)`, `remove(v)`, `clear()`, `has(v)` | Yes | Yes | — | Proposed |
| **Root (`state`)** | `transaction(fn)` | Yes | — | — | Proposed |
| **Room Meta** | `room.description.get/set/on` | — | Yes (+DB) | — | **Implemented** |
