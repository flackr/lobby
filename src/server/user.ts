import bcrypt from 'bcrypt';
import type { ClockAPI } from '../common/interfaces.ts';
import { getRowCount, type PGInterface } from './types.ts';
import type { TransportInterface, LimitsConfig } from './server.ts';
import { randomBytes } from 'crypto';
import type {
  AdminOnlineRoomEntry,
  AdminUserDetailResponse,
  AdminUserEntry,
  AdminUserRoomItem,
  AdminUsersListResponse,
  AdminUsersSummary,
  AuthScope,
  AuthTokenResponse,
  KeyAlgorithm,
  PersistenceMode,
  RoomVisibility,
  UserAccessLevel,
  UserInfo,
  User,
  Session,
  UserKeyBundle,
  UserPublicKey,
} from '../common/types.ts';
import {
  VALID_AUTH_SCOPES,
  VALID_KEY_ALGORITHMS,
  VALID_USER_ACCESS_LEVELS,
} from '../common/types.ts';
import type { VerificationEmail } from './db.ts';
import {
  recordDeletedRoomStatistics,
  type DeletedRoomStatsInfo,
} from './maintenance.ts';
import {
  normalizeHexColor,
  validateAvatarConfig,
  type AvatarConfig,
} from '../common/avatar.ts';
import {
  bytesToBase64Url,
  DEFAULT_KEY_ALGORITHM,
  inferKeyAlgorithmFromJwk,
  sanitizePublicJwk,
  validatePublicKeyJwk,
} from '../common/crypto.ts';

export type RegistrationData = {
  username: string | null;
  password: string | null;
  alias: string;
  email: string | null;
};
export type UpgradeAccountData = {
  username: string;
  password: string;
  alias?: string | null;
  email?: string | null;
};
export type LoginData = {
  username: string;
  password: string;
};
export type RegistrationResult = {
  resultCode: number;
  message: string;
  sessionId?: string;
  key?: UserKeyBundle | null;
};
export type VerificationData = {
  code: string;
  email: string;
};
export type AuthorizeRequestData = {
  redirectUri: string;
  scope: string;
  baseUrl?: string | null;
  state?: string | null;
  codeChallenge?: string | null;
  codeChallengeMethod?: string | null;
};
export type AuthorizeResult = {
  resultCode: number;
  message: string;
  code?: string;
  redirectUri?: string;
  baseUrl?: string;
  scopes?: AuthScope[];
  state?: string | null;
};
export type TokenExchangeData = {
  code: string;
  redirectUri: string;
  codeVerifier?: string | null;
  algorithm?: KeyAlgorithm;
  publicKeyJwk?: JsonWebKey | null;
};
export type TokenExchangeResult = {
  resultCode: number;
  message: string;
  data?: AuthTokenResponse;
};
export type RegisterKeyData = {
  algorithm?: KeyAlgorithm;
  publicKeyJwk: JsonWebKey | null;
};
export type RegisterKeyResult = {
  resultCode: number;
  message: string;
  key?: UserKeyBundle;
};
export type UpdateProfileData = {
  alias?: string;
  preferredColor?: string | null;
  avatar?: AvatarConfig | null;
};
export type UpdateProfileResult = {
  resultCode: number;
  message: string;
  user?: Pick<
    User,
    'id' | 'username' | 'alias' | 'preferred_color' | 'avatar'
  >;
};

export type AuthenticationHandlerConfig = {
  db: PGInterface;
  clock: ClockAPI;
  transport: TransportInterface;
  emailFrom: string;
  safeNames: boolean;
  limits: LimitsConfig;
  crypto: Crypto;
  bcryptSaltRounds?: number;
  inactiveSessionDays?: number;
};

interface UserKeyRow {
  kid: string;
  user_id: number;
  session_id: number | null;
  base_url: string | null;
  algorithm: KeyAlgorithm;
  public_key_jwk: JsonWebKey;
  created_at: Date;
  retired_at: Date | null;
  revoked_at: Date | null;
}

interface AuthCodeRow {
  code: string;
  user_id: number;
  base_url: string;
  redirect_uri: string;
  scopes: AuthScope[];
  code_challenge: string | null;
  created_at: Date;
  expires_at: Date;
  used_at: Date | null;
  is_expired: boolean;
  server_time: string;
}

const SALT_ROUNDS = 12;
const ONE_HOUR_MS = 60 * 60 * 1000;
const textEncoder = new TextEncoder();

function generateSessionId() {
  return randomBytes(32).toString('hex');
}

function generateKeyId() {
  return randomBytes(16).toString('hex');
}

function generateAuthCode() {
  return randomBytes(32).toString('base64url');
}

export function isFirstPartySession(session: Session): boolean {
  return !session.url && (!session.scopes || session.scopes.length === 0);
}

export function hasScope(session: Session, required: AuthScope): boolean {
  if (isFirstPartySession(session)) {
    return true;
  }
  const scopes = session.scopes || [];
  if (scopes.includes(required)) {
    return true;
  }
  if (required === 'rooms:read' && scopes.includes('rooms')) {
    return true;
  }
  if (required === 'friends:read' && scopes.includes('friends')) {
    return true;
  }
  return false;
}

function parseScopes(raw: string): AuthScope[] | null {
  if (!raw || typeof raw !== 'string') {
    return null;
  }
  const parts = raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    return null;
  }
  const unique = Array.from(new Set(parts));
  for (const scope of unique) {
    if (!VALID_AUTH_SCOPES.includes(scope as AuthScope)) {
      return null;
    }
  }
  return unique as AuthScope[];
}

function normalizeBasePath(pathname: string): string {
  const withoutIndex = pathname.replace(/\/index\.html?$/i, '/');
  if (!withoutIndex || withoutIndex === '/') {
    return '/';
  }
  return withoutIndex.endsWith('/') ? withoutIndex.slice(0, -1) : withoutIndex;
}

function resolveBaseUrl(
  redirectUri: string,
  explicitBaseUrl?: string | null
): { redirectUri: string; baseUrl: string } | null {
  let parsedRedirect: URL;
  try {
    parsedRedirect = new URL(redirectUri);
  } catch {
    return null;
  }
  if (
    parsedRedirect.protocol !== 'http:' &&
    parsedRedirect.protocol !== 'https:'
  ) {
    return null;
  }

  const redirectPath = normalizeBasePath(parsedRedirect.pathname);
  if (!explicitBaseUrl) {
    return {
      redirectUri: parsedRedirect.toString(),
      baseUrl:
        redirectPath === '/'
          ? parsedRedirect.origin
          : `${parsedRedirect.origin}${redirectPath}`,
    };
  }

  let parsedBase: URL;
  try {
    parsedBase = new URL(explicitBaseUrl);
  } catch {
    return null;
  }
  if (parsedBase.origin !== parsedRedirect.origin) {
    return null;
  }
  const basePath = normalizeBasePath(parsedBase.pathname);
  if (
    basePath !== '/' &&
    redirectPath !== basePath &&
    !redirectPath.startsWith(`${basePath}/`)
  ) {
    return null;
  }
  return {
    redirectUri: parsedRedirect.toString(),
    baseUrl:
      basePath === '/' ? parsedBase.origin : `${parsedBase.origin}${basePath}`,
  };
}

async function verifyPkceS256(
  verifier: string,
  challenge: string,
  subtle: SubtleCrypto
): Promise<boolean> {
  if (!verifier || typeof verifier !== 'string') {
    return false;
  }
  const digest = await subtle.digest('SHA-256', textEncoder.encode(verifier));
  const computed = bytesToBase64Url(new Uint8Array(digest));
  return computed === challenge;
}

function pruneTimestamps(
  timestamps: number[],
  windowMs: number,
  now: number
): number[] {
  const cutoff = now - windowMs;
  let firstValid = 0;
  while (firstValid < timestamps.length && timestamps[firstValid] <= cutoff) {
    firstValid++;
  }
  return firstValid > 0 ? timestamps.slice(firstValid) : timestamps;
}

export class AuthenticationHandler {
  #config: AuthenticationHandlerConfig;
  #inactiveSessionDays: number;
  #verificationEmailTimestamps: number[] = [];
  #verificationEmailTimestampsByIP: Map<string, number[]> = new Map();
  #failedLoginTimestampsByIP: Map<string, number[]> = new Map();
  #failedLoginTimestampsByUser: Map<string, number[]> = new Map();

  constructor(config: AuthenticationHandlerConfig) {
    this.#config = config;
    this.#inactiveSessionDays = Math.max(1, config.inactiveSessionDays ?? 30);
  }

  #getPruned(map: Map<string, number[]>, key: string, now: number): number[] {
    const existing = map.get(key);
    if (!existing) return [];
    const pruned = pruneTimestamps(existing, ONE_HOUR_MS, now);
    if (pruned.length === 0) {
      map.delete(key);
    } else if (pruned !== existing) {
      map.set(key, pruned);
    }
    return pruned;
  }

  #recordEvent(map: Map<string, number[]>, key: string, now: number): void {
    const pruned = this.#getPruned(map, key, now);
    pruned.push(now);
    map.set(key, pruned);
  }

  async #checkVerificationEmailLimits(
    address: string,
    email: string
  ): Promise<{ allowed: boolean; message?: string }> {
    const now = this.#config.clock.performance.now();
    this.#verificationEmailTimestamps = pruneTimestamps(
      this.#verificationEmailTimestamps,
      ONE_HOUR_MS,
      now
    );
    if (
      this.#verificationEmailTimestamps.length >=
      this.#config.limits.maxVerificationEmailsPerHour
    ) {
      return {
        allowed: false,
        message: 'Too many verification emails sent; please try again later',
      };
    }

    const ipTimestamps = this.#getPruned(
      this.#verificationEmailTimestampsByIP,
      address,
      now
    );
    if (ipTimestamps.length >= this.#config.limits.maxVerificationEmailsPerIPPerHour) {
      return {
        allowed: false,
        message: 'Too many verification emails from this IP; please try again later',
      };
    }

    const cooldownSeconds = this.#config.limits.verificationEmailCooldownSeconds;
    if (cooldownSeconds > 0) {
      const recentEmail = await this.#config.db.query(
        `SELECT 1 FROM verification_emails
         WHERE email = $1
           AND created_at > now() - ($2 * INTERVAL '1 second');`,
        [email, cooldownSeconds]
      );
      if (recentEmail.rows.length > 0) {
        return {
          allowed: false,
          message: 'Verification email recently sent; please wait before retrying',
        };
      }
    }

    return { allowed: true };
  }

  async registerUser(address: string, data: RegistrationData): Promise<RegistrationResult> {
    const {
      username,
      password,
      email,
      alias,
    } = data;

    const result = await this.#config.db.query<{created: number}>(
      `SELECT COUNT(id) AS created FROM users
       WHERE created_at >= now() - INTERVAL '60 minutes' AND created_ip_address = $1`,
      [address]
    );
    if (result.rows.length > 0 &&
        result.rows[0].created >= this.#config.limits.maxCreatedUsersPerIPPerHour) {
      return {
        resultCode: 429,
        message: 'Too many requests',
      };
    }

    // Input validation
    if (username && (username.length < 3 || username.length > 50 ||
        !/^[a-zA-Z0-9_-]+$/.test(username))) {
      return {
        resultCode: 400,
        message: 'Invalid username',
      };
    }
    if (password && (password.length < 6 || password.length > 128)) {
      return {
        resultCode: 400,
        message: 'Invalid password',
      };
    }
    if (email && (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      return {
        resultCode: 400,
        message: 'Invalid email address',
      };
    }
    if (alias.length < 2 || alias.length > 50) {
      return {
        resultCode: 400,
        message: 'Invalid alias',
      };
    }

    // Check for safe name if enabled (always allow default "Guest" alias).
    if (this.#config.safeNames && alias.toLowerCase() !== 'guest') {
      const safeNameCheck = await this.#config.db.query(
        `SELECT 1 FROM safe_names WHERE name = $1;`,
        [alias.toLowerCase()]
      );
      if (safeNameCheck.rows.length == 0) {
        return {
          resultCode: 400,
          message: 'Alias is not allowed',
        };
      }
    }

    // Enforce verification email limits before creating the user if an email was supplied.
    if (email) {
      const emailLimit = await this.#checkVerificationEmailLimits(address, email);
      if (!emailLimit.allowed) {
        return {
          resultCode: 429,
          message: emailLimit.message || 'Too many verification emails',
        };
      }
    }

    const hash = password
      ? await bcrypt.hash(password, this.#config.bcryptSaltRounds ?? SALT_ROUNDS)
      : null;
    const user =
      username != null
        ? await this.#config.db.query<User>(
            `INSERT INTO users (verification_email, hashed_password, username, alias, created_ip_address)
             VALUES ($1, $2, $3, $4, $5) RETURNING *;`,
            [email ?? null, hash, username, alias, address]
          )
        : await this.#config.db.query<User>(
            `INSERT INTO users (verification_email, hashed_password, alias, created_ip_address)
             VALUES ($1, $2, $3, $4) RETURNING *;`,
            [email ?? null, hash, alias, address]
          );
    if (user.rows.length === 0) {
      return {
        resultCode: 500,
        message: 'Failed to create user',
      };
    }
    const userId = user.rows[0].id;

    const sessionId = generateSessionId();
    const session = await this.#config.db.query<Session>(
      `INSERT INTO sessions (session_key, user_id, created_at, active_ip_address, updated_at)
       VALUES ($1, $2, now(), $3, now());`,
      [
        sessionId,
        userId,
        address,
      ]
    );
    if (getRowCount(session) === 0) {
      return {
        resultCode: 500,
        message: 'Failed to initialize session',
      };
    }
    if (email) {
      await this.sendVerificationEmail(address, email, username || alias);
    }
    return {
      resultCode: 200,
      message: 'Registration successful.',
      sessionId: sessionId,
    };
  }

  async upgradeGuestAccount(
    address: string,
    session: Session,
    data: UpgradeAccountData
  ): Promise<RegistrationResult> {
    if (!isFirstPartySession(session)) {
      return {
        resultCode: 403,
        message: 'Forbidden: First-party session required',
      };
    }

    const existingResult = await this.#config.db.query<
      Pick<
        User,
        'id' | 'username' | 'alias' | 'hashed_password' | 'email' | 'verification_email'
      >
    >(
      `SELECT id, username, alias, hashed_password, email, verification_email
       FROM users WHERE id = $1;`,
      [session.user_id]
    );
    if (existingResult.rows.length === 0) {
      return {
        resultCode: 404,
        message: 'User not found',
      };
    }
    const existing = existingResult.rows[0];
    if (existing.hashed_password !== null) {
      return {
        resultCode: 409,
        message: 'Account is already a full account',
      };
    }

    const username = (data.username || '').trim();
    const password = data.password || '';
    const alias =
      data.alias !== undefined && data.alias !== null && data.alias.trim().length > 0
        ? data.alias.trim()
        : existing.alias;
    const email =
      data.email !== undefined && data.email !== null && data.email.trim().length > 0
        ? data.email.trim()
        : null;

    if (
      username.length < 3 ||
      username.length > 50 ||
      !/^[a-zA-Z0-9_-]+$/.test(username) ||
      username.toLowerCase().startsWith('user-')
    ) {
      return {
        resultCode: 400,
        message: 'Invalid username',
      };
    }
    if (password.length < 6 || password.length > 128) {
      return {
        resultCode: 400,
        message: 'Invalid password',
      };
    }
    if (
      email &&
      (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    ) {
      return {
        resultCode: 400,
        message: 'Invalid email address',
      };
    }
    if (alias.length < 2 || alias.length > 50) {
      return {
        resultCode: 400,
        message: 'Invalid alias',
      };
    }

    // Check safe name if enabled (always allow default "Guest" alias).
    if (this.#config.safeNames && alias.toLowerCase() !== 'guest') {
      const safeNameCheck = await this.#config.db.query(
        `SELECT 1 FROM safe_names WHERE name = $1;`,
        [alias.toLowerCase()]
      );
      if (safeNameCheck.rows.length === 0) {
        return {
          resultCode: 400,
          message: 'Alias is not allowed',
        };
      }
    }

    // Check whether username is already taken by another user.
    const takenCheck = await this.#config.db.query<{ id: number }>(
      `SELECT id FROM users WHERE username = $1 AND id <> $2;`,
      [username, session.user_id]
    );
    if (takenCheck.rows.length > 0) {
      return {
        resultCode: 409,
        message: 'Username is already taken',
      };
    }

    if (email) {
      const emailLimit = await this.#checkVerificationEmailLimits(address, email);
      if (!emailLimit.allowed) {
        return {
          resultCode: 429,
          message: emailLimit.message || 'Too many verification emails',
        };
      }
    }

    const hash = await bcrypt.hash(
      password,
      this.#config.bcryptSaltRounds ?? SALT_ROUNDS
    );

    let updated: { rows: { id: number }[] };
    try {
      updated = await this.#config.db.query<{ id: number }>(
        `UPDATE users
         SET username = $1,
             hashed_password = $2,
             alias = $3,
             verification_email = $4,
             active_at = now()
         WHERE id = $5 AND hashed_password IS NULL
         RETURNING id;`,
        [
          username,
          hash,
          alias,
          email ?? existing.verification_email,
          session.user_id,
        ]
      );
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === '23505') {
        return {
          resultCode: 409,
          message: 'Username is already taken',
        };
      }
      throw err;
    }

    if (updated.rows.length === 0) {
      return {
        resultCode: 409,
        message: 'Account is already a full account',
      };
    }

    if (email) {
      await this.sendVerificationEmail(address, email, username);
    }

    return {
      resultCode: 200,
      message: 'Account upgraded successfully.',
    };
  }

  async resendVerificationEmail(
    address: string,
    session: Session
  ): Promise<RegistrationResult> {
    const userResult = await this.#config.db.query<User>(
      `SELECT username, alias, verification_email FROM users WHERE id = $1;`,
      [session.user_id]
    );
    if (userResult.rows.length === 0 || !userResult.rows[0].verification_email) {
      return {
        resultCode: 400,
        message: 'No pending email verification',
      };
    }
    const { username, alias, verification_email: email } = userResult.rows[0];
    const emailLimit = await this.#checkVerificationEmailLimits(address, email);
    if (!emailLimit.allowed) {
      return {
        resultCode: 429,
        message: emailLimit.message || 'Too many verification emails',
      };
    }
    await this.sendVerificationEmail(address, email, username || alias);
    return {
      resultCode: 200,
      message: 'Verification email sent.',
    };
  }

  async sendVerificationEmail(
    address: string,
    email: string,
    username: string
  ): Promise<void> {
    const now = this.#config.clock.performance.now();
    this.#verificationEmailTimestamps = pruneTimestamps(
      this.#verificationEmailTimestamps,
      ONE_HOUR_MS,
      now
    );
    this.#verificationEmailTimestamps.push(now);
    this.#recordEvent(this.#verificationEmailTimestampsByIP, address, now);

    const codeChars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    const codeLength = 6;
    const expiryMinutes = this.#config.limits.verificationCodeMinutes;
    let verificationCode = '';
    for (let i = 0; i < codeLength; i++) {
      const randIndex = Math.floor(Math.random() * codeChars.length);
      verificationCode += codeChars[randIndex];
    }
    const emailBody = `Hi ${username},

Thanks for signing up to Lobby!

To verify your email address, please enter the following code on the site:

    ${verificationCode}

This code will expire in ${expiryMinutes} minutes.

If you didn’t request this, you can safely ignore this message — no action is needed.

Enjoy!`;
    await this.#config.db.query(
      `INSERT INTO verification_emails (email, verification_code)
       VALUES ($1, $2)
       ON CONFLICT (email) DO UPDATE
       SET verification_code = EXCLUDED.verification_code,
           created_at = now();`,
      [
        email,
        verificationCode,
      ]
    );
    await this.#config.transport.sendMail({
      to: email,
      subject: 'Verify your email for Lobby',
      text: emailBody,
      from: this.#config.emailFrom,
      html: emailBody.replace(/\n/g, '<br>'),
    });
  }

  async verifyEmail(session: Session, data: VerificationData): Promise<boolean> {
    const code = data.code.trim().toLowerCase();
    const email = data.email.trim();
    const record = await this.#config.db.query<VerificationEmail>(
      `SELECT * FROM verification_emails
       WHERE email = $1 AND verification_code = $2
         AND created_at >= now() - ($3 * INTERVAL '1 minute');`,
      [email, code, this.#config.limits.verificationCodeMinutes]
    );
    if (record.rows.length == 0) {
      return false;
    }
    const user = await this.#config.db.query<User>(
      `UPDATE users
       SET email = $1, verification_email = NULL
       WHERE id = $2 AND verification_email = $1
       RETURNING id;`,
      [email, session.user_id]
    );
    return user.rows.length > 0;
  }

  async getSession(address: string, sessionId?: string): Promise<Session | null> {
    if (!sessionId) {
      return null;
    }
    const session = await this.#config.db.query<Session>(
      `UPDATE sessions s
       SET updated_at = now(), active_ip_address = $2
       FROM users u
       WHERE s.session_key = $1
         AND s.updated_at >= now() - ($3 * INTERVAL '1 day')
         AND u.id = s.user_id
         AND u.banned_at IS NULL
       RETURNING s.*;`,
      [sessionId, address, this.#inactiveSessionDays]
    );
    if (session.rows.length === 0) {
      return null;
    }
    await this.#config.db.query(
      `UPDATE users SET active_at = now() WHERE id = $1;`,
      [session.rows[0].user_id]
    );
    return session.rows[0];
  }

  /**
   * Refreshes `users.active_at` (and optionally `sessions.updated_at`) for
   * long-lived connections such as active WebSocket game sessions.
   */
  async touchUserActivity(userId: number, sessionId?: number): Promise<void> {
    await this.#config.db.query(
      `UPDATE users SET active_at = now() WHERE id = $1;`,
      [userId]
    );
    if (sessionId !== undefined) {
      await this.#config.db.query(
        `UPDATE sessions SET updated_at = now() WHERE id = $1;`,
        [sessionId]
      );
    }
  }

  /**
   * Returns `true` only when `session` is a first-party Lobby login session
   * (`session.url` is unset, not a third-party delegated game token) belonging
   * to a user whose `access_level` is `'admin'`.
   */
  async isAdminSession(session: Session | null): Promise<boolean> {
    if (!session || session.url) {
      return false;
    }
    const res = await this.#config.db.query<{ access_level: UserAccessLevel }>(
      `SELECT access_level FROM users WHERE id = $1;`,
      [session.user_id]
    );
    return res.rows.length > 0 && res.rows[0].access_level === 'admin';
  }

  async setUserAccessLevel(
    userId: number,
    accessLevel: UserAccessLevel
  ): Promise<boolean> {
    if (!VALID_USER_ACCESS_LEVELS.includes(accessLevel)) {
      throw new Error(`Invalid access level: ${accessLevel}`);
    }
    const res = await this.#config.db.query<{ id: number }>(
      `UPDATE users SET access_level = $1 WHERE id = $2 RETURNING id;`,
      [accessLevel, userId]
    );
    return res.rows.length > 0;
  }

  async loginUser(address: string, data: LoginData): Promise<RegistrationResult> {
    const { username, password } = data;
    const now = this.#config.clock.performance.now();

    const ipFailures = this.#getPruned(
      this.#failedLoginTimestampsByIP,
      address,
      now
    );
    if (ipFailures.length >= this.#config.limits.maxFailedLoginsPerIPPerHour) {
      return {
        resultCode: 429,
        message: 'Too many login attempts',
      };
    }

    const userFailures = this.#getPruned(
      this.#failedLoginTimestampsByUser,
      username,
      now
    );
    if (userFailures.length >= this.#config.limits.maxFailedLoginsPerUserPerHour) {
      return {
        resultCode: 429,
        message: 'Too many login attempts',
      };
    }

    const userResult = await this.#config.db.query<User>(
      `SELECT * FROM users WHERE username = $1;`,
      [username]
    );
    if (userResult.rows.length == 0 || !userResult.rows[0].hashed_password ||
        !await bcrypt.compare(password, userResult.rows[0].hashed_password)) {
      this.#recordEvent(this.#failedLoginTimestampsByIP, address, now);
      if (username) {
        this.#recordEvent(this.#failedLoginTimestampsByUser, username, now);
      }
      return {
        resultCode: 401,
        message: 'Invalid username or password',
      };
    }
    const user = userResult.rows[0];
    if (user.banned_at) {
      return {
        resultCode: 403,
        message: user.ban_reason
          ? `Account is suspended: ${user.ban_reason}`
          : 'Account is suspended',
      };
    }
    const sessionId = generateSessionId();
    const session = await this.#config.db.query<Session>(
      `INSERT INTO sessions (session_key, user_id, created_at, active_ip_address, updated_at)
       VALUES ($1, $2, now(), $3, now());`,
      [
        sessionId,
        user.id,
        address,
      ]
    );
    if (getRowCount(session) === 0) {
      return {
        resultCode: 500,
        message: 'Failed to initialize session',
      };
    }
    await this.#config.db.query(
      `UPDATE users SET active_at = now() WHERE id = $1;`,
      [user.id]
    );
    return {
      resultCode: 200,
      message: 'Login successful.',
      sessionId: sessionId,
    };
  }

  async #getSessionActiveKey(sessionId: number): Promise<UserKeyBundle | null> {
    const keyResult = await this.#config.db.query<UserKeyRow>(
      `SELECT kid, user_id, session_id, base_url, algorithm, public_key_jwk, created_at, retired_at, revoked_at
       FROM user_keys
       WHERE session_id = $1 AND retired_at IS NULL AND revoked_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1;`,
      [sessionId]
    );
    if (keyResult.rows.length === 0) {
      return null;
    }
    const row = keyResult.rows[0];
    return {
      kid: row.kid,
      algorithm: row.algorithm,
      publicKeyJwk: row.public_key_jwk,
      baseUrl: row.base_url,
    };
  }

  async registerSessionKey(
    session: Session,
    data: RegisterKeyData
  ): Promise<RegisterKeyResult> {
    const inferred =
      data.publicKeyJwk && typeof data.publicKeyJwk === 'object'
        ? inferKeyAlgorithmFromJwk(data.publicKeyJwk)
        : null;
    const algorithm = data.algorithm ?? inferred ?? DEFAULT_KEY_ALGORITHM;
    if (!VALID_KEY_ALGORITHMS.includes(algorithm)) {
      return {
        resultCode: 400,
        message: 'Unsupported key algorithm',
      };
    }
    if (
      !(await validatePublicKeyJwk(
        data.publicKeyJwk,
        this.#config.crypto.subtle,
        algorithm
      ))
    ) {
      return {
        resultCode: 400,
        message: 'Invalid cryptographic public key',
      };
    }

    const sanitizedPublicKey = sanitizePublicJwk(data.publicKeyJwk!);
    const kid = generateKeyId();
    const baseUrl = session.url ?? null;

    // Retire and detach any previous active key on this same session before registering the replacement.
    await this.#config.db.query(
      `UPDATE user_keys
       SET retired_at = COALESCE(retired_at, now()),
           session_id = NULL
       WHERE session_id = $1 AND retired_at IS NULL AND revoked_at IS NULL;`,
      [session.id]
    );

    await this.#config.db.query(
      `INSERT INTO user_keys (kid, user_id, session_id, base_url, algorithm, public_key_jwk)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb);`,
      [
        kid,
        session.user_id,
        session.id,
        baseUrl,
        algorithm,
        JSON.stringify(sanitizedPublicKey),
      ]
    );

    return {
      resultCode: 200,
      message: 'Signing key registered.',
      key: {
        kid,
        algorithm,
        publicKeyJwk: sanitizedPublicKey,
        baseUrl,
      },
    };
  }

  async getUserPublicKeys(
    userId: number,
    options?: { baseUrl?: string | null; activeOnly?: boolean }
  ): Promise<UserPublicKey[]> {
    const clauses: string[] = ['user_id = $1'];
    const params: unknown[] = [userId];
    if (options?.baseUrl !== undefined) {
      if (options.baseUrl === null) {
        clauses.push('base_url IS NULL');
      } else {
        params.push(options.baseUrl);
        clauses.push(`base_url = $${params.length}`);
      }
    }
    if (options?.activeOnly) {
      clauses.push('retired_at IS NULL AND revoked_at IS NULL');
    }
    const result = await this.#config.db.query<UserPublicKey>(
      `SELECT kid, user_id, session_id, base_url, algorithm, public_key_jwk, created_at, retired_at, revoked_at
       FROM user_keys
       WHERE ${clauses.join(' AND ')}
       ORDER BY created_at DESC;`,
      params
    );
    return result.rows;
  }

  async revokeUserKey(
    session: Session,
    kid: string
  ): Promise<{ revoked: boolean; sessionId: number | null }> {
    if (!kid) {
      return { revoked: false, sessionId: null };
    }
    const result = isFirstPartySession(session)
      ? await this.#config.db.query<{ kid: string; session_id: number | null }>(
          `UPDATE user_keys
           SET revoked_at = now(),
               session_id = NULL
           WHERE kid = $1 AND user_id = $2 AND revoked_at IS NULL
           RETURNING kid, (SELECT session_id FROM user_keys WHERE kid = $1) AS session_id;`,
          [kid, session.user_id]
        )
      : await this.#config.db.query<{ kid: string; session_id: number | null }>(
          `UPDATE user_keys
           SET revoked_at = now(),
               session_id = NULL
           WHERE kid = $1 AND user_id = $2 AND session_id = $3 AND revoked_at IS NULL
           RETURNING kid, $3::integer AS session_id;`,
          [kid, session.user_id, session.id]
        );
    if (result.rows.length === 0) {
      return { revoked: false, sessionId: null };
    }
    return {
      revoked: true,
      sessionId: result.rows[0].session_id ?? null,
    };
  }

  async createAuthCode(
    session: Session,
    data: AuthorizeRequestData
  ): Promise<AuthorizeResult> {
    if (!isFirstPartySession(session)) {
      return {
        resultCode: 403,
        message: 'Delegated tokens cannot issue authorization codes',
      };
    }

    const resolved = resolveBaseUrl(data.redirectUri, data.baseUrl);
    if (!resolved) {
      return {
        resultCode: 400,
        message: 'Invalid redirect_uri or base_url',
      };
    }

    const scopes = parseScopes(data.scope);
    if (!scopes) {
      return {
        resultCode: 400,
        message: 'Invalid or empty scope',
      };
    }

    const codeChallenge = data.codeChallenge || null;
    if (
      codeChallenge &&
      data.codeChallengeMethod &&
      data.codeChallengeMethod !== 'S256'
    ) {
      return {
        resultCode: 400,
        message: 'Unsupported code_challenge_method (only S256 is supported)',
      };
    }

    const code = generateAuthCode();
    await this.#config.db.query(
      `INSERT INTO auth_codes (code, user_id, base_url, redirect_uri, scopes, code_challenge, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, now() + ($7 * INTERVAL '1 minute'));`,
      [
        code,
        session.user_id,
        resolved.baseUrl,
        resolved.redirectUri,
        scopes,
        codeChallenge,
        this.#config.limits.authCodeMinutes,
      ]
    );

    return {
      resultCode: 200,
      message: 'Authorization code issued.',
      code,
      redirectUri: resolved.redirectUri,
      baseUrl: resolved.baseUrl,
      scopes,
      state: data.state ?? null,
    };
  }

  async exchangeAuthCode(
    address: string,
    data: TokenExchangeData
  ): Promise<TokenExchangeResult> {
    if (!data.code || !data.redirectUri) {
      return {
        resultCode: 400,
        message: 'Missing code or redirect_uri',
      };
    }

    let normalizedRedirectUri: string;
    try {
      normalizedRedirectUri = new URL(data.redirectUri).toString();
    } catch {
      return {
        resultCode: 400,
        message: 'Invalid redirect_uri',
      };
    }

    const codeResult = await this.#config.db.query<AuthCodeRow>(
      `SELECT code, user_id, base_url, redirect_uri, scopes, code_challenge,
              created_at, expires_at, used_at,
              (expires_at < now()) AS is_expired,
              (EXTRACT(EPOCH FROM now()) * 1000)::BIGINT AS server_time
       FROM auth_codes
       WHERE code = $1;`,
      [data.code]
    );
    if (codeResult.rows.length === 0) {
      return {
        resultCode: 400,
        message: 'Invalid authorization code',
      };
    }

    const authCode = codeResult.rows[0];
    if (authCode.used_at !== null || authCode.is_expired) {
      return {
        resultCode: 400,
        message: 'Authorization code has expired or already been used',
      };
    }
    if (authCode.redirect_uri !== normalizedRedirectUri) {
      return {
        resultCode: 400,
        message: 'Mismatched redirect_uri',
      };
    }

    if (authCode.code_challenge) {
      const validPkce = await verifyPkceS256(
        data.codeVerifier || '',
        authCode.code_challenge,
        this.#config.crypto.subtle
      );
      if (!validPkce) {
        return {
          resultCode: 400,
          message: 'Invalid PKCE code_verifier',
        };
      }
    }

    // Validate optional client-generated public key before consuming the auth code.
    const inferredAlg =
      data.publicKeyJwk && typeof data.publicKeyJwk === 'object'
        ? inferKeyAlgorithmFromJwk(data.publicKeyJwk)
        : null;
    const algorithm = data.algorithm ?? inferredAlg ?? DEFAULT_KEY_ALGORITHM;
    let sanitizedPublicKey: JsonWebKey | null = null;
    if (data.publicKeyJwk !== undefined && data.publicKeyJwk !== null) {
      if (!VALID_KEY_ALGORITHMS.includes(algorithm)) {
        return {
          resultCode: 400,
          message: 'Unsupported key algorithm',
        };
      }
      if (
        !(await validatePublicKeyJwk(
          data.publicKeyJwk,
          this.#config.crypto.subtle,
          algorithm
        ))
      ) {
        return {
          resultCode: 400,
          message: 'Invalid cryptographic public key',
        };
      }
      sanitizedPublicKey = sanitizePublicJwk(data.publicKeyJwk);
    } else if (data.algorithm && !VALID_KEY_ALGORITHMS.includes(data.algorithm)) {
      return {
        resultCode: 400,
        message: 'Unsupported key algorithm',
      };
    }

    // Atomically mark the authorization code as used to prevent replays.
    const markUsed = await this.#config.db.query<{ code: string }>(
      `UPDATE auth_codes
       SET used_at = now()
       WHERE code = $1 AND used_at IS NULL AND expires_at >= now()
       RETURNING code;`,
      [data.code]
    );
    if (markUsed.rows.length === 0) {
      return {
        resultCode: 400,
        message: 'Authorization code has expired or already been used',
      };
    }

    const userResult = await this.#config.db.query<
      Pick<
        User,
        | 'id'
        | 'username'
        | 'alias'
        | 'preferred_color'
        | 'avatar'
        | 'banned_at'
        | 'ban_reason'
      >
    >(
      `SELECT id, username, alias, preferred_color, avatar, banned_at, ban_reason FROM users WHERE id = $1;`,
      [authCode.user_id]
    );
    if (userResult.rows.length === 0) {
      return {
        resultCode: 400,
        message: 'User not found',
      };
    }
    if (userResult.rows[0].banned_at) {
      return {
        resultCode: 403,
        message: userResult.rows[0].ban_reason
          ? `Account is suspended: ${userResult.rows[0].ban_reason}`
          : 'Account is suspended',
      };
    }

    const token = generateSessionId();
    const sessionInsert = await this.#config.db.query<{ id: number }>(
      `INSERT INTO sessions (session_key, url, user_id, scopes, created_at, active_ip_address, updated_at)
       VALUES ($1, $2, $3, $4, now(), $5, now())
       RETURNING id;`,
      [token, authCode.base_url, authCode.user_id, authCode.scopes, address]
    );
    if (sessionInsert.rows.length === 0) {
      return {
        resultCode: 500,
        message: 'Failed to create delegated session',
      };
    }
    const createdSessionId = sessionInsert.rows[0].id;
    await this.#config.db.query(
      `UPDATE users SET active_at = now() WHERE id = $1;`,
      [authCode.user_id]
    );

    let key: UserKeyBundle | null = null;
    if (sanitizedPublicKey) {
      const kid = generateKeyId();
      await this.#config.db.query(
        `INSERT INTO user_keys (kid, user_id, session_id, base_url, algorithm, public_key_jwk)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb);`,
        [
          kid,
          authCode.user_id,
          createdSessionId,
          authCode.base_url,
          algorithm,
          JSON.stringify(sanitizedPublicKey),
        ]
      );
      key = {
        kid,
        algorithm,
        publicKeyJwk: sanitizedPublicKey,
        baseUrl: authCode.base_url,
      };
    }

    return {
      resultCode: 200,
      message: 'Token issued.',
      data: {
        token,
        tokenType: 'Bearer',
        baseUrl: authCode.base_url,
        scopes: authCode.scopes,
        user: {
          id: userResult.rows[0].id,
          username: userResult.rows[0].username,
          alias: userResult.rows[0].alias,
          preferred_color: userResult.rows[0].preferred_color ?? null,
          avatar: userResult.rows[0].avatar ?? null,
        },
        key,
        serverTime: Number(authCode.server_time),
      },
    };
  }

  async logoutSession(session: Session, id: number): Promise<boolean> {
    if (!isFirstPartySession(session) && id !== session.id) {
      return false;
    }
    await this.#config.db.query(
      `UPDATE user_keys
       SET retired_at = COALESCE(retired_at, now())
       WHERE session_id = $1 AND user_id = $2;`,
      [id, session.user_id]
    );
    await this.#config.db.query(
      `DELETE FROM sessions WHERE id = $1 AND user_id = $2;`,
      [id, session.user_id]
    );
    return true;
  }

  async logoutOtherSessions(
    session: Session
  ): Promise<{ allowed: boolean; revokedSessionIds: number[] }> {
    if (!isFirstPartySession(session)) {
      return { allowed: false, revokedSessionIds: [] };
    }
    await this.#config.db.query(
      `UPDATE user_keys
       SET retired_at = COALESCE(retired_at, now())
       WHERE user_id = $1 AND session_id IS NOT NULL AND session_id <> $2;`,
      [session.user_id, session.id]
    );
    const deleted = await this.#config.db.query<{ id: number }>(
      `DELETE FROM sessions
       WHERE user_id = $1 AND id <> $2
       RETURNING id;`,
      [session.user_id, session.id]
    );
    return {
      allowed: true,
      revokedSessionIds: deleted.rows.map((r) => r.id),
    };
  }

  async updateUserProfile(
    session: Session,
    data: UpdateProfileData
  ): Promise<UpdateProfileResult> {
    if (!isFirstPartySession(session)) {
      return {
        resultCode: 403,
        message: 'Forbidden: First-party session required',
      };
    }

    const updates: string[] = [];
    const params: unknown[] = [];

    if (data.alias !== undefined) {
      const alias = typeof data.alias === 'string' ? data.alias.trim() : '';
      if (alias.length < 2 || alias.length > 50) {
        return {
          resultCode: 400,
          message: 'Invalid alias',
        };
      }
      if (this.#config.safeNames && alias.toLowerCase() !== 'guest') {
        const safeNameCheck = await this.#config.db.query(
          `SELECT 1 FROM safe_names WHERE name = $1;`,
          [alias.toLowerCase()]
        );
        if (safeNameCheck.rows.length === 0) {
          return {
            resultCode: 400,
            message: 'Alias is not allowed',
          };
        }
      }
      params.push(alias);
      updates.push(`alias = $${params.length}`);
    }

    if (data.preferredColor !== undefined) {
      if (data.preferredColor === null || data.preferredColor === '') {
        params.push(null);
        updates.push(`preferred_color = $${params.length}`);
      } else {
        const normalized = normalizeHexColor(data.preferredColor);
        if (!normalized) {
          return {
            resultCode: 400,
            message: 'Invalid preferredColor: expected #rrggbb hex color',
          };
        }
        params.push(normalized);
        updates.push(`preferred_color = $${params.length}`);
      }
    }

    if (data.avatar !== undefined) {
      if (data.avatar === null) {
        params.push(null);
        updates.push(`avatar = $${params.length}::jsonb`);
      } else {
        const validated = validateAvatarConfig(data.avatar);
        if (!validated.ok) {
          return {
            resultCode: 400,
            message: validated.message ?? 'Invalid avatar',
          };
        }
        params.push(JSON.stringify(validated.value));
        updates.push(`avatar = $${params.length}::jsonb`);
      }
    }

    if (updates.length === 0) {
      return {
        resultCode: 400,
        message: 'No profile fields provided to update',
      };
    }

    updates.push('active_at = now()');
    params.push(session.user_id);

    const updated = await this.#config.db.query<
      Pick<User, 'id' | 'username' | 'alias' | 'preferred_color' | 'avatar'>
    >(
      `UPDATE users
       SET ${updates.join(', ')}
       WHERE id = $${params.length}
       RETURNING id, username, alias, preferred_color, avatar;`,
      params
    );
    if (updated.rows.length === 0) {
      return {
        resultCode: 404,
        message: 'User not found',
      };
    }
    return {
      resultCode: 200,
      message: 'Profile updated.',
      user: {
        ...updated.rows[0],
        preferred_color: updated.rows[0].preferred_color ?? null,
        avatar: updated.rows[0].avatar ?? null,
      },
    };
  }

  async getUserInfo(session: Session): Promise<UserInfo> {
    const userData = await this.#config.db.query<User & { is_guest: boolean }>(
      `SELECT id, email, username, alias, preferred_color, avatar, verification_email,
              created_ip_address, created_at, active_at,
              (hashed_password IS NULL) AS is_guest
      FROM users WHERE id = $1;`,
      [session.user_id]
    );
    if (userData.rows.length == 0) {
      throw new Error('User not found');
    }

    const { is_guest: isGuest, ...userRow } = userData.rows[0];
    const activeKey = await this.#getSessionActiveKey(session.id);

    if (!isFirstPartySession(session)) {
      return {
        user: userRow,
        isGuest: Boolean(isGuest),
        currentSessionId: session.id,
        sessions: [],
        activeKey,
        baseUrl: session.url ?? null,
        scopes: session.scopes ?? [],
      };
    }

    // Don't include session_key for security reasons.
    const sessions = await this.#config.db.query<Session>(
      `SELECT id, url, scopes, user_id, created_at, active_ip_address, updated_at FROM sessions
       WHERE user_id = $1
       ORDER BY updated_at DESC;`,
      [session.user_id]
    );

    return {
      user: userRow,
      isGuest: Boolean(isGuest),
      currentSessionId: session.id,
      sessions: sessions.rows,
      activeKey,
      baseUrl: null,
      scopes: null,
    };
  }

  // ---------------- Admin User Management ----------------

  async adminListUsers(options?: {
    search?: string;
    filter?: string;
    sort?: string;
    dir?: string;
    page?: number;
    pageSize?: number;
    onlinePresence?: Map<
      number,
      { connections: number; rooms: AdminOnlineRoomEntry[] }
    >;
  }): Promise<AdminUsersListResponse> {
    const rawSearch = (options?.search || '').trim();
    const searchExact = rawSearch.length > 0 ? rawSearch : null;
    const escapedLike = rawSearch
      .replace(/\\/g, '\\\\')
      .replace(/%/g, '\\%')
      .replace(/_/g, '\\_');
    const searchLike = rawSearch.length > 0 ? `%${escapedLike}%` : null;

    const validFilters = [
      'all',
      'full',
      'guest',
      'admin',
      'verified',
      'unverified',
      'banned',
      'online',
    ];
    const filter =
      options?.filter && validFilters.includes(options.filter)
        ? options.filter
        : 'all';

    const validSortFields = ['active', 'created', 'username', 'id'];
    const sortField =
      options?.sort && validSortFields.includes(options.sort)
        ? options.sort
        : 'active';
    const sortDir = options?.dir === 'asc' ? 'asc' : 'desc';
    const sortKey = `${sortField}_${sortDir}`;

    const pageSize = Math.min(
      200,
      Math.max(1, Math.floor(options?.pageSize ?? 50))
    );
    const page = Math.max(1, Math.floor(options?.page ?? 1));
    const offset = (page - 1) * pageSize;

    const presence = options?.onlinePresence ?? new Map();
    const onlineUserIds = Array.from(presence.keys());

    const summaryRes = await this.#config.db.query<{
      total_users: string | number;
      full_users: string | number;
      guest_users: string | number;
      verified_users: string | number;
      admin_users: string | number;
      banned_users: string | number;
      active_24h: string | number;
    }>(
      `SELECT
         COUNT(*) AS total_users,
         COUNT(*) FILTER (WHERE hashed_password IS NOT NULL) AS full_users,
         COUNT(*) FILTER (WHERE hashed_password IS NULL) AS guest_users,
         COUNT(*) FILTER (WHERE email IS NOT NULL) AS verified_users,
         COUNT(*) FILTER (WHERE access_level = 'admin') AS admin_users,
         COUNT(*) FILTER (WHERE banned_at IS NOT NULL) AS banned_users,
         COUNT(*) FILTER (WHERE active_at >= now() - INTERVAL '24 hours') AS active_24h
       FROM users;`
    );
    const sRow = summaryRes.rows[0];
    const summary: AdminUsersSummary = {
      totalUsers: Number(sRow?.total_users ?? 0),
      fullUsers: Number(sRow?.full_users ?? 0),
      guestUsers: Number(sRow?.guest_users ?? 0),
      verifiedUsers: Number(sRow?.verified_users ?? 0),
      adminUsers: Number(sRow?.admin_users ?? 0),
      bannedUsers: Number(sRow?.banned_users ?? 0),
      active24h: Number(sRow?.active_24h ?? 0),
      onlineUsers: onlineUserIds.length,
    };

    const countRes = await this.#config.db.query<{ total: string | number }>(
      `SELECT COUNT(*) AS total
       FROM users u
       WHERE (
         $1::text IS NULL
         OR CAST(u.id AS TEXT) = $1
         OR u.username ILIKE $2 ESCAPE '\\'
         OR u.alias ILIKE $2 ESCAPE '\\'
         OR COALESCE(u.email, '') ILIKE $2 ESCAPE '\\'
         OR COALESCE(u.verification_email, '') ILIKE $2 ESCAPE '\\'
         OR host(u.created_ip_address) ILIKE $2 ESCAPE '\\'
       )
       AND (
         $3::text = 'all'
         OR ($3 = 'full' AND u.hashed_password IS NOT NULL)
         OR ($3 = 'guest' AND u.hashed_password IS NULL)
         OR ($3 = 'admin' AND u.access_level = 'admin')
         OR ($3 = 'verified' AND u.email IS NOT NULL)
         OR ($3 = 'unverified' AND u.email IS NULL)
         OR ($3 = 'banned' AND u.banned_at IS NOT NULL)
         OR ($3 = 'online' AND u.id = ANY($4::integer[]))
       );`,
      [searchExact, searchLike, filter, onlineUserIds]
    );
    const totalMatching = Number(countRes.rows[0]?.total ?? 0);

    const rowsRes = await this.#config.db.query<{
      id: number;
      username: string;
      alias: string;
      email: string | null;
      verification_email: string | null;
      access_level: UserAccessLevel;
      is_guest: boolean;
      banned_at: Date | string | null;
      ban_reason: string | null;
      created_ip: string;
      created_at: Date | string;
      active_at: Date | string;
      session_count: string | number;
      rooms_created: string | number;
    }>(
      `SELECT
         u.id,
         u.username,
         u.alias,
         u.email,
         u.verification_email,
         u.access_level,
         (u.hashed_password IS NULL) AS is_guest,
         u.banned_at,
         u.ban_reason,
         host(u.created_ip_address) AS created_ip,
         u.created_at,
         u.active_at,
         (
           SELECT COUNT(*)
           FROM sessions s
           WHERE s.user_id = u.id
             AND s.updated_at >= now() - ($8 * INTERVAL '1 day')
         ) AS session_count,
         (
           SELECT COUNT(*)
           FROM rooms r
           WHERE r.creator_user_id = u.id
         ) AS rooms_created
       FROM users u
       WHERE (
         $1::text IS NULL
         OR CAST(u.id AS TEXT) = $1
         OR u.username ILIKE $2 ESCAPE '\\'
         OR u.alias ILIKE $2 ESCAPE '\\'
         OR COALESCE(u.email, '') ILIKE $2 ESCAPE '\\'
         OR COALESCE(u.verification_email, '') ILIKE $2 ESCAPE '\\'
         OR host(u.created_ip_address) ILIKE $2 ESCAPE '\\'
       )
       AND (
         $3::text = 'all'
         OR ($3 = 'full' AND u.hashed_password IS NOT NULL)
         OR ($3 = 'guest' AND u.hashed_password IS NULL)
         OR ($3 = 'admin' AND u.access_level = 'admin')
         OR ($3 = 'verified' AND u.email IS NOT NULL)
         OR ($3 = 'unverified' AND u.email IS NULL)
         OR ($3 = 'banned' AND u.banned_at IS NOT NULL)
         OR ($3 = 'online' AND u.id = ANY($4::integer[]))
       )
       ORDER BY
         CASE WHEN $5 = 'id_asc' THEN u.id END ASC,
         CASE WHEN $5 = 'id_desc' THEN u.id END DESC,
         CASE WHEN $5 = 'username_asc' THEN lower(u.username) END ASC,
         CASE WHEN $5 = 'username_desc' THEN lower(u.username) END DESC,
         CASE WHEN $5 = 'created_asc' THEN u.created_at END ASC,
         CASE WHEN $5 = 'created_desc' THEN u.created_at END DESC,
         CASE WHEN $5 = 'active_asc' THEN u.active_at END ASC,
         CASE WHEN $5 = 'active_desc' THEN u.active_at END DESC,
         u.id DESC
       LIMIT $6 OFFSET $7;`,
      [
        searchExact,
        searchLike,
        filter,
        onlineUserIds,
        sortKey,
        pageSize,
        offset,
        this.#inactiveSessionDays,
      ]
    );

    const toIso = (v: Date | string | null | undefined): string | null =>
      v == null ? null : v instanceof Date ? v.toISOString() : new Date(v).toISOString();

    const users: AdminUserEntry[] = rowsRes.rows.map((row) => {
      const live = presence.get(row.id);
      return {
        id: row.id,
        username: row.username,
        alias: row.alias,
        email: row.email,
        verificationEmail: row.verification_email,
        accessLevel: row.access_level,
        isGuest: Boolean(row.is_guest),
        bannedAt: toIso(row.banned_at),
        banReason: row.ban_reason,
        createdIp: row.created_ip,
        createdAt: toIso(row.created_at) || '',
        activeAt: toIso(row.active_at) || '',
        sessionCount: Number(row.session_count ?? 0),
        roomsCreated: Number(row.rooms_created ?? 0),
        onlineConnections: live?.connections ?? 0,
        onlineRooms: live?.rooms ?? [],
      };
    });

    return {
      summary,
      users,
      totalMatching,
      page,
      pageSize,
    };
  }

  async adminGetUserDetail(
    userId: number,
    onlinePresence?: Map<
      number,
      { connections: number; rooms: AdminOnlineRoomEntry[] }
    >
  ): Promise<AdminUserDetailResponse | null> {
    const userRes = await this.#config.db.query<{
      id: number;
      username: string;
      alias: string;
      email: string | null;
      verification_email: string | null;
      access_level: UserAccessLevel;
      is_guest: boolean;
      banned_at: Date | string | null;
      ban_reason: string | null;
      created_ip: string;
      created_at: Date | string;
      active_at: Date | string;
    }>(
      `SELECT
         id,
         username,
         alias,
         email,
         verification_email,
         access_level,
         (hashed_password IS NULL) AS is_guest,
         banned_at,
         ban_reason,
         host(created_ip_address) AS created_ip,
         created_at,
         active_at
       FROM users
       WHERE id = $1;`,
      [userId]
    );
    if (userRes.rows.length === 0) {
      return null;
    }
    const row = userRes.rows[0];

    const sessionsRes = await this.#config.db.query<Session>(
      `SELECT id, url, scopes, user_id, created_at, active_ip_address, updated_at
       FROM sessions
       WHERE user_id = $1
         AND updated_at >= now() - ($2 * INTERVAL '1 day')
       ORDER BY updated_at DESC;`,
      [userId, this.#inactiveSessionDays]
    );

    const keysRes = await this.#config.db.query<{
      active_keys: string | number;
      retired_keys: string | number;
      revoked_keys: string | number;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE revoked_at IS NULL AND retired_at IS NULL) AS active_keys,
         COUNT(*) FILTER (WHERE retired_at IS NOT NULL AND revoked_at IS NULL) AS retired_keys,
         COUNT(*) FILTER (WHERE revoked_at IS NOT NULL) AS revoked_keys
       FROM user_keys
       WHERE user_id = $1;`,
      [userId]
    );

    const friendsRes = await this.#config.db.query<{ total: string | number }>(
      `SELECT COUNT(*) AS total FROM user_friends WHERE user_id = $1;`,
      [userId]
    );

    const roomsCountRes = await this.#config.db.query<{ total: string | number }>(
      `SELECT COUNT(*) AS total FROM rooms WHERE creator_user_id = $1;`,
      [userId]
    );

    const roomsRes = await this.#config.db.query<{
      id: number;
      name: string;
      base_url: string | null;
      visibility: RoomVisibility;
      persistence_mode: PersistenceMode;
      created_at: Date | string;
      updated_at: Date | string;
      closed_at: Date | string | null;
    }>(
      `SELECT id, name, base_url, visibility, persistence_mode, created_at, updated_at, closed_at
       FROM rooms
       WHERE creator_user_id = $1
       ORDER BY updated_at DESC, id DESC
       LIMIT 20;`,
      [userId]
    );

    const toIso = (v: Date | string | null | undefined): string | null =>
      v == null ? null : v instanceof Date ? v.toISOString() : new Date(v).toISOString();

    const live = onlinePresence?.get(userId);
    const user: AdminUserEntry = {
      id: row.id,
      username: row.username,
      alias: row.alias,
      email: row.email,
      verificationEmail: row.verification_email,
      accessLevel: row.access_level,
      isGuest: Boolean(row.is_guest),
      bannedAt: toIso(row.banned_at),
      banReason: row.ban_reason,
      createdIp: row.created_ip,
      createdAt: toIso(row.created_at) || '',
      activeAt: toIso(row.active_at) || '',
      sessionCount: sessionsRes.rows.length,
      roomsCreated: Number(roomsCountRes.rows[0]?.total ?? 0),
      onlineConnections: live?.connections ?? 0,
      onlineRooms: live?.rooms ?? [],
    };

    const recentRooms: AdminUserRoomItem[] = roomsRes.rows.map((r) => ({
      id: r.id,
      name: r.name,
      baseUrl: r.base_url || '(direct)',
      visibility: r.visibility,
      persistenceMode: r.persistence_mode,
      createdAt: toIso(r.created_at) || '',
      updatedAt: toIso(r.updated_at) || '',
      closedAt: toIso(r.closed_at),
    }));

    return {
      user,
      sessions: sessionsRes.rows,
      activeKeyCount: Number(keysRes.rows[0]?.active_keys ?? 0),
      retiredKeyCount: Number(keysRes.rows[0]?.retired_keys ?? 0),
      revokedKeyCount: Number(keysRes.rows[0]?.revoked_keys ?? 0),
      friendsCount: Number(friendsRes.rows[0]?.total ?? 0),
      recentRooms,
    };
  }

  async adminSetUserPassword(
    targetUserId: number,
    newPassword: string,
    options?: { revokeSessions?: boolean }
  ): Promise<{ resultCode: number; message: string; revokedSessions: number }> {
    const password = newPassword || '';
    if (password.length < 6 || password.length > 128) {
      return {
        resultCode: 400,
        message: 'Password must be between 6 and 128 characters',
        revokedSessions: 0,
      };
    }

    const hash = await bcrypt.hash(
      password,
      this.#config.bcryptSaltRounds ?? SALT_ROUNDS
    );
    const updated = await this.#config.db.query<{ id: number }>(
      `UPDATE users SET hashed_password = $1 WHERE id = $2 RETURNING id;`,
      [hash, targetUserId]
    );
    if (updated.rows.length === 0) {
      return {
        resultCode: 404,
        message: 'User not found',
        revokedSessions: 0,
      };
    }

    let revokedSessions = 0;
    if (options?.revokeSessions) {
      await this.#config.db.query(
        `UPDATE user_keys
         SET retired_at = COALESCE(retired_at, now())
         WHERE user_id = $1 AND session_id IS NOT NULL;`,
        [targetUserId]
      );
      const del = await this.#config.db.query<{ id: number }>(
        `DELETE FROM sessions WHERE user_id = $1 RETURNING id;`,
        [targetUserId]
      );
      revokedSessions = del.rows.length;
    }

    return {
      resultCode: 200,
      message: 'Password updated.',
      revokedSessions,
    };
  }

  async adminSetUserBan(
    adminUserId: number,
    targetUserId: number,
    banned: boolean,
    reason?: string | null
  ): Promise<{ resultCode: number; message: string }> {
    if (banned && adminUserId === targetUserId) {
      return {
        resultCode: 400,
        message: 'Cannot suspend your own account',
      };
    }

    const trimmedReason =
      reason !== undefined && reason !== null && reason.trim().length > 0
        ? reason.trim().slice(0, 500)
        : null;

    const updated = banned
      ? await this.#config.db.query<{ id: number }>(
          `UPDATE users
           SET banned_at = now(), ban_reason = $1
           WHERE id = $2
           RETURNING id;`,
          [trimmedReason, targetUserId]
        )
      : await this.#config.db.query<{ id: number }>(
          `UPDATE users
           SET banned_at = NULL, ban_reason = NULL
           WHERE id = $1
           RETURNING id;`,
          [targetUserId]
        );

    if (updated.rows.length === 0) {
      return {
        resultCode: 404,
        message: 'User not found',
      };
    }

    if (banned) {
      await this.#config.db.query(
        `UPDATE user_keys
         SET retired_at = COALESCE(retired_at, now())
         WHERE user_id = $1 AND session_id IS NOT NULL;`,
        [targetUserId]
      );
      await this.#config.db.query(
        `DELETE FROM sessions WHERE user_id = $1;`,
        [targetUserId]
      );
    }

    return {
      resultCode: 200,
      message: banned ? 'User suspended.' : 'User suspension lifted.',
    };
  }

  async adminSetUserAccessLevel(
    adminUserId: number,
    targetUserId: number,
    accessLevel: UserAccessLevel
  ): Promise<{ resultCode: number; message: string }> {
    if (!VALID_USER_ACCESS_LEVELS.includes(accessLevel)) {
      return {
        resultCode: 400,
        message: `Invalid access level. Expected one of: ${VALID_USER_ACCESS_LEVELS.join(', ')}`,
      };
    }
    if (adminUserId === targetUserId && accessLevel !== 'admin') {
      return {
        resultCode: 400,
        message: 'Cannot remove admin role from your own account',
      };
    }

    if (accessLevel !== 'admin') {
      const adminCount = await this.#config.db.query<{ total: string | number }>(
        `SELECT COUNT(*) AS total FROM users WHERE access_level = 'admin' AND id <> $1;`,
        [targetUserId]
      );
      if (Number(adminCount.rows[0]?.total ?? 0) === 0) {
        return {
          resultCode: 400,
          message: 'Cannot demote the last admin account',
        };
      }
    }

    const updated = await this.setUserAccessLevel(targetUserId, accessLevel);
    if (!updated) {
      return {
        resultCode: 404,
        message: 'User not found',
      };
    }
    return {
      resultCode: 200,
      message: `Access level updated to ${accessLevel}.`,
    };
  }

  async adminUpdateUserProfile(
    targetUserId: number,
    patch: {
      alias?: string | null;
      verifyEmail?: boolean;
      clearPendingEmail?: boolean;
    }
  ): Promise<{ resultCode: number; message: string }> {
    const existingRes = await this.#config.db.query<{
      id: number;
      alias: string;
      email: string | null;
      verification_email: string | null;
    }>(
      `SELECT id, alias, email, verification_email FROM users WHERE id = $1;`,
      [targetUserId]
    );
    if (existingRes.rows.length === 0) {
      return {
        resultCode: 404,
        message: 'User not found',
      };
    }
    const existing = existingRes.rows[0];

    let nextAlias = existing.alias;
    if (patch.alias !== undefined && patch.alias !== null) {
      const trimmed = patch.alias.trim();
      if (trimmed.length < 2 || trimmed.length > 50) {
        return {
          resultCode: 400,
          message: 'Alias must be between 2 and 50 characters',
        };
      }
      nextAlias = trimmed;
    }

    let nextEmail = existing.email;
    let nextVerificationEmail = existing.verification_email;
    if (patch.verifyEmail && existing.verification_email) {
      nextEmail = existing.verification_email;
      nextVerificationEmail = null;
    } else if (patch.clearPendingEmail) {
      nextVerificationEmail = null;
    }

    await this.#config.db.query(
      `UPDATE users
       SET alias = $1, email = $2, verification_email = $3
       WHERE id = $4;`,
      [nextAlias, nextEmail, nextVerificationEmail, targetUserId]
    );
    return {
      resultCode: 200,
      message: 'User profile updated.',
    };
  }

  async adminRevokeUserSessions(
    targetUserId: number,
    sessionId?: number
  ): Promise<{ resultCode: number; message: string; revokedCount: number }> {
    const existsRes = await this.#config.db.query<{ id: number }>(
      `SELECT id FROM users WHERE id = $1;`,
      [targetUserId]
    );
    if (existsRes.rows.length === 0) {
      return {
        resultCode: 404,
        message: 'User not found',
        revokedCount: 0,
      };
    }

    if (sessionId !== undefined) {
      await this.#config.db.query(
        `UPDATE user_keys
         SET retired_at = COALESCE(retired_at, now())
         WHERE user_id = $1 AND session_id = $2;`,
        [targetUserId, sessionId]
      );
    } else {
      await this.#config.db.query(
        `UPDATE user_keys
         SET retired_at = COALESCE(retired_at, now())
         WHERE user_id = $1 AND session_id IS NOT NULL;`,
        [targetUserId]
      );
    }
    const del =
      sessionId !== undefined
        ? await this.#config.db.query<{ id: number }>(
            `DELETE FROM sessions WHERE user_id = $1 AND id = $2 RETURNING id;`,
            [targetUserId, sessionId]
          )
        : await this.#config.db.query<{ id: number }>(
            `DELETE FROM sessions WHERE user_id = $1 RETURNING id;`,
            [targetUserId]
          );

    return {
      resultCode: 200,
      message:
        sessionId !== undefined
          ? 'Session revoked.'
          : 'All user sessions revoked.',
      revokedCount: del.rows.length,
    };
  }

  async adminDeleteUser(
    adminUserId: number,
    targetUserId: number,
    options?: {
      force?: boolean;
      onEvictRoom?: (roomId: number) => void;
    }
  ): Promise<{ resultCode: number; message: string }> {
    if (adminUserId === targetUserId) {
      return {
        resultCode: 400,
        message: 'Cannot delete your own account',
      };
    }

    const targetRes = await this.#config.db.query<{
      id: number;
      access_level: UserAccessLevel;
    }>(`SELECT id, access_level FROM users WHERE id = $1;`, [targetUserId]);
    if (targetRes.rows.length === 0) {
      return {
        resultCode: 404,
        message: 'User not found',
      };
    }

    if (targetRes.rows[0].access_level === 'admin') {
      const otherAdmins = await this.#config.db.query<{
        total: string | number;
      }>(
        `SELECT COUNT(*) AS total FROM users WHERE access_level = 'admin' AND id <> $1;`,
        [targetUserId]
      );
      if (Number(otherAdmins.rows[0]?.total ?? 0) === 0) {
        return {
          resultCode: 400,
          message: 'Cannot delete the last admin account',
        };
      }
    }

    const ownedRoomsRes = await this.#config.db.query<{ id: number }>(
      `SELECT id FROM rooms WHERE creator_user_id = $1;`,
      [targetUserId]
    );
    const roomUsersRes = await this.#config.db.query<{ total: string | number }>(
      `SELECT COUNT(*) AS total FROM room_users WHERE user_id = $1;`,
      [targetUserId]
    );
    const roomEventsRes = await this.#config.db.query<{
      total: string | number;
    }>(`SELECT COUNT(*) AS total FROM room_events WHERE user_id = $1;`, [
      targetUserId,
    ]);

    const ownedRoomIds = ownedRoomsRes.rows.map((r) => r.id);
    const memberships = Number(roomUsersRes.rows[0]?.total ?? 0);
    const events = Number(roomEventsRes.rows[0]?.total ?? 0);

    if (
      !options?.force &&
      (ownedRoomIds.length > 0 || memberships > 0 || events > 0)
    ) {
      return {
        resultCode: 409,
        message: `User has historical room data (${ownedRoomIds.length} owned room(s), ${memberships} membership(s), ${events} event(s)). Suspend the account instead, or use force delete to remove those references.`,
      };
    }

    if (options?.force) {
      for (const roomId of ownedRoomIds) {
        options.onEvictRoom?.(roomId);
      }
      if (ownedRoomIds.length > 0) {
        await this.#config.db.query(
          `DELETE FROM room_events WHERE room_id = ANY($1::integer[]);`,
          [ownedRoomIds]
        );
        await this.#config.db.query(
          `DELETE FROM room_users WHERE room_id = ANY($1::integer[]);`,
          [ownedRoomIds]
        );
        const deletedRooms = await this.#config.db.query<
          { id: number } & DeletedRoomStatsInfo
        >(
          `DELETE FROM rooms
           WHERE id = ANY($1::integer[])
           RETURNING
             id,
             (created_at >= date_trunc('day', now())) AS created_today,
             (updated_at >= date_trunc('day', now())) AS active_today;`,
          [ownedRoomIds]
        );
        if (deletedRooms.rows.length > 0) {
          await recordDeletedRoomStatistics(this.#config.db, deletedRooms.rows);
        }
      }
      await this.#config.db.query(
        `UPDATE room_events SET user_id = NULL WHERE user_id = $1;`,
        [targetUserId]
      );
      await this.#config.db.query(
        `DELETE FROM room_users WHERE user_id = $1;`,
        [targetUserId]
      );
    }

    await this.#config.db.query(`DELETE FROM users WHERE id = $1;`, [
      targetUserId,
    ]);
    return {
      resultCode: 200,
      message: 'User deleted.',
    };
  }
};
