import type { AvatarConfig } from './avatar.ts';

export type KeyAlgorithm = 'ECDSA-P256' | 'Ed25519';

export const VALID_KEY_ALGORITHMS: readonly KeyAlgorithm[] = [
  'ECDSA-P256',
  'Ed25519',
];

export type SigningMode = 'all' | 'ordered' | 'none';

export const VALID_SIGNING_MODES: readonly SigningMode[] = [
  'all',
  'ordered',
  'none',
];

export type AuthScope =
  | 'profile'
  | 'rooms'
  | 'rooms:read'
  | 'friends'
  | 'friends:read';

export type ApprovalLevel = 'denied' | 'p2p_only' | 'relayed' | 'persisted';
export type UserAccessLevel = 'user' | 'admin';
export type PersistenceMode = 'p2p_only' | 'persisted';
export type RoomVisibility = 'public' | 'friends' | 'private';
export type RoomEventType = 'joined' | 'left' | 'snapshot' | 'action' | 'message';

export interface TurnPolicy {
  data: boolean;
  audio: boolean;
  video: boolean;
}

export const DEFAULT_TURN_POLICY: Readonly<TurnPolicy> = {
  data: true,
  audio: true,
  video: false,
};

export const VALID_AUTH_SCOPES: readonly AuthScope[] = [
  'profile',
  'rooms',
  'rooms:read',
  'friends',
  'friends:read',
];

export const VALID_APPROVAL_LEVELS: readonly ApprovalLevel[] = [
  'denied',
  'p2p_only',
  'relayed',
  'persisted',
];

export const VALID_USER_ACCESS_LEVELS: readonly UserAccessLevel[] = [
  'user',
  'admin',
];

export const VALID_PERSISTENCE_MODES: readonly PersistenceMode[] = [
  'p2p_only',
  'persisted',
];

export const VALID_ROOM_VISIBILITIES: readonly RoomVisibility[] = [
  'public',
  'friends',
  'private',
];

export interface User {
  id: number;
  email: string | null;
  username: string;
  hashed_password: string | null;
  alias: string;
  preferred_color?: string | null;
  avatar?: AvatarConfig | null;
  verification_email: string | null;
  access_level?: UserAccessLevel;
  banned_at?: Date | string | null;
  ban_reason?: string | null;
  created_ip_address: string;
  created_at: Date;
  active_at: Date;
}

export interface Session {
  id: number;
  session_key?: string;
  url?: string | null;
  scopes?: AuthScope[] | null;
  user_id: number;
  created_at: Date;
  active_ip_address: string;
  updated_at: Date;
}

export interface UserPublicKey {
  kid: string;
  user_id: number;
  session_id?: number | null;
  base_url?: string | null;
  algorithm: KeyAlgorithm;
  public_key_jwk: JsonWebKey;
  created_at: Date;
  retired_at?: Date | null;
  revoked_at: Date | null;
}

export interface UserKeyBundle {
  kid: string;
  algorithm: KeyAlgorithm;
  publicKeyJwk: JsonWebKey;
  baseUrl?: string | null;
}

export type UserInfo = {
  user: User;
  isGuest?: boolean;
  currentSessionId?: number;
  sessions: Session[];
  activeKey: UserKeyBundle | null;
  baseUrl?: string | null;
  scopes?: AuthScope[] | null;
};

export interface AuthTokenResponse {
  token: string;
  tokenType: 'Bearer';
  baseUrl: string;
  scopes: AuthScope[];
  user: Pick<User, 'id' | 'username' | 'alias' | 'preferred_color' | 'avatar'>;
  key: UserKeyBundle | null;
  serverTime: number;
}

export interface SignedEnvelope<T = unknown> {
  senderId: number;
  kid?: string;
  payload: T;
  signature?: string;
}

export interface FriendEntry {
  user_id: number;
  username: string;
  alias: string;
  preferred_color?: string | null;
  avatar?: AvatarConfig | null;
  created_at: Date;
}

export interface RoomSummary {
  id: number;
  code: string | null;
  creator_user_id: number;
  url: string;
  base_url: string | null;
  name: string;
  description: string | null;
  visibility: RoomVisibility;
  persistence_mode: PersistenceMode;
  signing_mode?: SigningMode;
  broadcaster_epoch: number;
  play_time_ms?: number;
  stored_events?: number;
  stored_bytes?: number;
  active_players?: number;
  created_at: Date;
  updated_at: Date;
  closed_at: Date | null;
}

export interface RoomMember {
  room_id: number;
  user_id: number;
  username: string;
  alias: string;
  preferred_color?: string | null;
  avatar?: AvatarConfig | null;
  joined_at: Date;
  left_at: Date | null;
}

export interface RoomEventRecord {
  id: string | number;
  room_id: number;
  user_id: number | null;
  event_type: RoomEventType;
  event_data: unknown;
  event_timestamp: Date;
  created_at: Date;
}

export interface RoomJoinResult {
  room: RoomSummary;
  members: RoomMember[];
  snapshot: RoomEventRecord | null;
  events: RoomEventRecord[];
}

export interface AdminOnlineRoomEntry {
  roomId: number;
  baseUrl: string;
  isBroadcaster: boolean;
}

export interface AdminUserEntry {
  id: number;
  username: string;
  alias: string;
  email: string | null;
  verificationEmail: string | null;
  accessLevel: UserAccessLevel;
  isGuest: boolean;
  bannedAt: string | null;
  banReason: string | null;
  createdIp: string;
  createdAt: string;
  activeAt: string;
  sessionCount: number;
  roomsCreated: number;
  onlineConnections: number;
  onlineRooms: AdminOnlineRoomEntry[];
}

export interface AdminUsersSummary {
  totalUsers: number;
  fullUsers: number;
  guestUsers: number;
  verifiedUsers: number;
  adminUsers: number;
  bannedUsers: number;
  active24h: number;
  onlineUsers: number;
}

export interface AdminUsersListResponse {
  summary: AdminUsersSummary;
  users: AdminUserEntry[];
  totalMatching: number;
  page: number;
  pageSize: number;
}

export interface AdminUserRoomItem {
  id: number;
  name: string;
  baseUrl: string;
  visibility: RoomVisibility;
  persistenceMode: PersistenceMode;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface AdminUserDetailResponse {
  user: AdminUserEntry;
  sessions: Session[];
  activeKeyCount: number;
  retiredKeyCount?: number;
  revokedKeyCount: number;
  friendsCount: number;
  recentRooms: AdminUserRoomItem[];
}
