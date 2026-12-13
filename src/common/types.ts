export type KeyAlgorithm = 'ECDSA-P256';

export interface User {
  id: number;
  email: string | null;
  username: string;
  hashed_password: string | null;
  alias: string;
  verification_email: string | null;
  created_ip_address: string;
  created_at: Date;
  active_at: Date;
}

export interface Session {
  id: number;
  session_key?: string;
  url?: string;
  user_id: number;
  created_at: Date;
  active_ip_address: string;
  updated_at: Date;
}

export interface UserPublicKey {
  kid: string;
  user_id: number;
  algorithm: KeyAlgorithm;
  public_key_jwk: JsonWebKey;
  created_at: Date;
  revoked_at: Date | null;
}

export interface UserKeyBundle {
  kid: string;
  algorithm: KeyAlgorithm;
  publicKeyJwk: JsonWebKey;
  privateKeyJwk: JsonWebKey;
}

export type UserInfo = {
  user: User;
  sessions: Session[];
  activeKey: UserKeyBundle | null;
};

export interface SignedEnvelope<T = unknown> {
  senderId: number;
  kid: string;
  payload: T;
  signature: string;
}
