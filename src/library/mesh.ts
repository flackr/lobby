import {
  bytesToBase64Url,
  importPublicKey,
  signEnvelope,
  verifyEnvelope,
} from '../common/crypto.ts';
import type {
  RTCDataChannelInterface,
  RTCPeerConnectionInterface,
} from '../common/interfaces.ts';
import type { PeerDirectoryEntry } from '../common/protocol.ts';
import type { SignedEnvelope } from '../common/types.ts';

export type MeshChannelName = 'ordered' | 'eventual' | 'transient';

const MESH_CHANNELS: readonly {
  name: MeshChannelName;
  init: RTCDataChannelInit;
}[] = [
  { name: 'ordered', init: { ordered: true } },
  { name: 'eventual', init: { ordered: true } },
  { name: 'transient', init: { ordered: false, maxRetransmits: 0 } },
];

export interface PeerMeshConfig {
  roomId: number;
  localClientId: string;
  localUserId: number;
  localKid: string;
  localPrivateKey: CryptoKey;
  RTCPeerConnection: new () => RTCPeerConnectionInterface;
  crypto: Crypto;
  sendSignal: (
    type: 'signal.offer' | 'signal.answer' | 'signal.ice',
    targetClientId: string,
    data: RTCSessionDescriptionInit | RTCIceCandidateInit
  ) => void;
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

interface PeerConnectionRecord {
  entry: PeerDirectoryEntry;
  pc: RTCPeerConnectionInterface;
  channels: Partial<Record<MeshChannelName, RTCDataChannelInterface>>;
  pendingIceCandidates: RTCIceCandidateInit[];
  localNonce: string;
  helloSent: boolean;
  verified: boolean;
  ready: boolean;
  closed: boolean;
  outboundQueue: { channel: MeshChannelName; payload: string }[];
  inboundBuffer: { channel: MeshChannelName; data: unknown }[];
}

export type MeshMessageListener = (
  fromClientId: string,
  channel: MeshChannelName,
  data: unknown
) => void;

export type MeshPeerListener = (entry: PeerDirectoryEntry) => void;
export type MeshPeerLeftListener = (clientId: string) => void;

export class PeerMesh {
  #config: PeerMeshConfig;
  #peers: Map<string, PeerConnectionRecord> = new Map();
  #messageListeners: Set<MeshMessageListener> = new Set();
  #peerReadyListeners: Set<MeshPeerListener> = new Set();
  #peerLeftListeners: Set<MeshPeerLeftListener> = new Set();
  #authFailedListeners: Set<(clientId: string) => void> = new Set();
  #closed: boolean = false;

  constructor(config: PeerMeshConfig) {
    this.#config = config;
  }

  onMessage(listener: MeshMessageListener): () => void {
    this.#messageListeners.add(listener);
    return () => this.#messageListeners.delete(listener);
  }

  onPeerReady(listener: MeshPeerListener): () => void {
    this.#peerReadyListeners.add(listener);
    return () => this.#peerReadyListeners.delete(listener);
  }

  onPeerLeft(listener: MeshPeerLeftListener): () => void {
    this.#peerLeftListeners.add(listener);
    return () => this.#peerLeftListeners.delete(listener);
  }

  onAuthFailed(listener: (clientId: string) => void): () => void {
    this.#authFailedListeners.add(listener);
    return () => this.#authFailedListeners.delete(listener);
  }

  getPeerEntry(clientId: string): PeerDirectoryEntry | undefined {
    return this.#peers.get(clientId)?.entry;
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

  /**
   * Resolves once all currently tracked peers (or the specified peer IDs)
   * have open data channels and completed Web Crypto authentication.
   */
  async waitForPeers(targetClientIds?: string[]): Promise<void> {
    const targets = targetClientIds
      ? targetClientIds.filter((id) => id !== this.#config.localClientId)
      : Array.from(this.#peers.keys());

    const allReady = () => targets.every((id) => this.isPeerReady(id));
    if (allReady()) {
      return;
    }

    await new Promise<void>((resolve) => {
      const check = () => {
        if (allReady() || this.#closed) {
          unsubReady();
          unsubLeft();
          resolve();
        }
      };
      const unsubReady = this.onPeerReady(check);
      const unsubLeft = this.onPeerLeft(check);
    });
  }

  addPeer(entry: PeerDirectoryEntry): void {
    if (this.#closed || entry.clientId === this.#config.localClientId) {
      return;
    }
    if (this.#peers.has(entry.clientId)) {
      this.#peers.get(entry.clientId)!.entry = entry;
      return;
    }
    const isOfferer = this.#config.localClientId < entry.clientId;
    const record = this.#createPeerRecord(entry);
    if (isOfferer) {
      void this.#initiateOffer(record);
    }
  }

  removePeer(clientId: string): void {
    const record = this.#peers.get(clientId);
    if (!record) {
      return;
    }
    this.#peers.delete(clientId);
    if (!record.closed) {
      record.closed = true;
      record.pc.close();
    }
    for (const listener of this.#peerLeftListeners) {
      listener(clientId);
    }
  }

  async handleSignal(
    type: 'signal.offer' | 'signal.answer' | 'signal.ice',
    fromClientId: string,
    data: RTCSessionDescriptionInit | RTCIceCandidateInit
  ): Promise<void> {
    if (this.#closed) {
      return;
    }
    const record = this.#peers.get(fromClientId);
    if (!record || record.closed) {
      return;
    }

    if (type === 'signal.offer') {
      await record.pc.setRemoteDescription(data as RTCSessionDescriptionInit);
      await this.#flushPendingIce(record);
      const answer = await record.pc.createAnswer();
      await record.pc.setLocalDescription(answer);
      this.#config.sendSignal('signal.answer', fromClientId, answer);
      return;
    }

    if (type === 'signal.answer') {
      await record.pc.setRemoteDescription(data as RTCSessionDescriptionInit);
      await this.#flushPendingIce(record);
      return;
    }

    if (type === 'signal.ice') {
      const candidate = data as RTCIceCandidateInit;
      if (record.pc.remoteDescription) {
        await record.pc.addIceCandidate(candidate);
      } else {
        record.pendingIceCandidates.push(candidate);
      }
    }
  }

  sendTo(
    targetClientId: string,
    channel: MeshChannelName,
    message: unknown
  ): void {
    const record = this.#peers.get(targetClientId);
    if (!record || record.closed) {
      return;
    }
    const serialized = JSON.stringify(message);
    if (!record.ready) {
      if (channel !== 'transient') {
        record.outboundQueue.push({ channel, payload: serialized });
      }
      return;
    }
    const dc = record.channels[channel];
    if (dc && dc.readyState === 'open') {
      dc.send(serialized);
    }
  }

  broadcast(
    channel: MeshChannelName,
    message: unknown,
    excludeClientId?: string
  ): void {
    for (const clientId of this.#peers.keys()) {
      if (clientId === excludeClientId) continue;
      this.sendTo(clientId, channel, message);
    }
  }

  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    for (const clientId of Array.from(this.#peers.keys())) {
      this.removePeer(clientId);
    }
    this.#messageListeners.clear();
    this.#peerReadyListeners.clear();
    this.#peerLeftListeners.clear();
    this.#authFailedListeners.clear();
  }

  #createPeerRecord(entry: PeerDirectoryEntry): PeerConnectionRecord {
    const pc = new this.#config.RTCPeerConnection();
    const nonceBytes = this.#config.crypto.getRandomValues(new Uint8Array(16));
    const record: PeerConnectionRecord = {
      entry,
      pc,
      channels: {},
      pendingIceCandidates: [],
      localNonce: bytesToBase64Url(nonceBytes),
      helloSent: false,
      verified: false,
      ready: false,
      closed: false,
      outboundQueue: [],
      inboundBuffer: [],
    };
    this.#peers.set(entry.clientId, record);

    pc.addEventListener('icecandidate', (event) => {
      if (event.candidate && !record.closed) {
        this.#config.sendSignal(
          'signal.ice',
          entry.clientId,
          event.candidate.toJSON()
        );
      }
    });

    pc.addEventListener('datachannel', (event) => {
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

    return record;
  }

  async #initiateOffer(record: PeerConnectionRecord): Promise<void> {
    for (const def of MESH_CHANNELS) {
      const channel = record.pc.createDataChannel(def.name, def.init);
      this.#attachChannel(record, def.name, channel);
    }
    const offer = await record.pc.createOffer();
    await record.pc.setLocalDescription(offer);
    this.#config.sendSignal('signal.offer', record.entry.clientId, offer);
  }

  async #flushPendingIce(record: PeerConnectionRecord): Promise<void> {
    const queued = record.pendingIceCandidates.splice(0);
    for (const candidate of queued) {
      await record.pc.addIceCandidate(candidate);
    }
  }

  #attachChannel(
    record: PeerConnectionRecord,
    name: MeshChannelName,
    channel: RTCDataChannelInterface
  ): void {
    record.channels[name] = channel;

    const handleOpen = () => {
      if (record.closed) return;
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
      if (record.closed) return;
      let parsed: unknown;
      try {
        const raw =
          typeof event.data === 'string'
            ? event.data
            : String(event.data);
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

      if (!record.ready) {
        if (name !== 'transient') {
          record.inboundBuffer.push({ channel: name, data: parsed });
        }
        return;
      }

      for (const listener of this.#messageListeners) {
        listener(record.entry.clientId, name, parsed);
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
        (k) => k.kid === env.kid && k.revoked_at === null
      );
      if (!matchingKey) {
        this.#failPeerAuth(record);
        return;
      }

      try {
        const publicKey = await importPublicKey(
          matchingKey.public_key_jwk,
          this.#config.crypto.subtle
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
    if (record.ready || record.closed || !record.verified) {
      return;
    }
    const orderedOpen = record.channels.ordered?.readyState === 'open';
    const eventualOpen = record.channels.eventual?.readyState === 'open';
    const transientOpen = record.channels.transient?.readyState === 'open';
    if (!orderedOpen || !eventualOpen || !transientOpen) {
      return;
    }

    record.ready = true;

    // Flush queued outbound messages.
    const outbound = record.outboundQueue.splice(0);
    for (const item of outbound) {
      const dc = record.channels[item.channel];
      if (dc && dc.readyState === 'open') {
        dc.send(item.payload);
      }
    }

    for (const listener of this.#peerReadyListeners) {
      listener(record.entry);
    }

    // Deliver any buffered inbound messages that arrived before auth finished.
    const inbound = record.inboundBuffer.splice(0);
    for (const item of inbound) {
      for (const listener of this.#messageListeners) {
        listener(record.entry.clientId, item.channel, item.data);
      }
    }
  }
}
