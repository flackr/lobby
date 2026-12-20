import bcrypt from 'bcrypt';
import type { ClockAPI } from '../common/interfaces.ts';
import { getRowCount, type PGInterface } from './types.ts';
import type { TransportInterface, LimitsConfig } from './server.ts';
import { randomBytes } from 'crypto';
import type {
  AuthScope,
  AuthTokenResponse,
  KeyAlgorithm,
  UserAccessLevel,
  UserInfo,
  User,
  Session,
  UserKeyBundle,
  UserPublicKey,
} from '../common/types.ts';
import {
  VALID_AUTH_SCOPES,
  VALID_USER_ACCESS_LEVELS,
} from '../common/types.ts';
import type { VerificationEmail } from './db.ts';
import {
  bytesToBase64Url,
  DEFAULT_KEY_ALGORITHM,
  sanitizePublicJwk,
  validateKeyPairMatch,
} from '../common/crypto.ts';
import { decryptPrivateKey, encryptPrivateKey } from './crypto.ts';

export type RegistrationData = {
  username: string | null;
  password: string | null;
  alias: string;
  email: string | null;
  algorithm?: KeyAlgorithm;
  publicKeyJwk: JsonWebKey | null;
  privateKeyJwk: JsonWebKey | null;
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
};
export type TokenExchangeResult = {
  resultCode: number;
  message: string;
  data?: AuthTokenResponse;
};

export type AuthenticationHandlerConfig = {
  db: PGInterface;
  clock: ClockAPI;
  transport: TransportInterface;
  emailFrom: string;
  safeNames: boolean;
  limits: LimitsConfig;
  keyEncryptionSecret: string;
  crypto: Crypto;
  bcryptSaltRounds?: number;
};

interface UserKeyRow {
  kid: string;
  user_id: number;
  algorithm: KeyAlgorithm;
  public_key_jwk: JsonWebKey;
  encrypted_private_key: string;
  created_at: Date;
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
  #verificationEmailTimestamps: number[] = [];
  #verificationEmailTimestampsByIP: Map<string, number[]> = new Map();
  #failedLoginTimestampsByIP: Map<string, number[]> = new Map();
  #failedLoginTimestampsByUser: Map<string, number[]> = new Map();

  constructor(config: AuthenticationHandlerConfig) {
    this.#config = config;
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
      publicKeyJwk,
      privateKeyJwk,
      algorithm = DEFAULT_KEY_ALGORITHM,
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
    if (algorithm !== DEFAULT_KEY_ALGORITHM) {
      return {
        resultCode: 400,
        message: 'Unsupported key algorithm',
      };
    }
    if (
      !(await validateKeyPairMatch(
        publicKeyJwk,
        privateKeyJwk,
        this.#config.crypto.subtle
      ))
    ) {
      return {
        resultCode: 400,
        message: 'Invalid cryptographic key pair',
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

    const sanitizedPublicKey = sanitizePublicJwk(publicKeyJwk!);
    const encryptedPrivateKey = await encryptPrivateKey(
      privateKeyJwk!,
      this.#config.keyEncryptionSecret,
      this.#config.crypto
    );
    const kid = generateKeyId();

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
    await this.#config.db.query(
      `INSERT INTO user_keys (kid, user_id, algorithm, public_key_jwk, encrypted_private_key)
       VALUES ($1, $2, $3, $4::jsonb, $5);`,
      [
        kid,
        userId,
        algorithm,
        JSON.stringify(sanitizedPublicKey),
        encryptedPrivateKey,
      ]
    );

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
      key: {
        kid,
        algorithm,
        publicKeyJwk: sanitizedPublicKey,
        privateKeyJwk: privateKeyJwk!,
      },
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
      `UPDATE sessions
       SET updated_at = now(), active_ip_address = $2
       WHERE session_key = $1 AND updated_at >= now() - INTERVAL '7 days'
       RETURNING *;`,
      [sessionId, address]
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
    const key = await this.#getActiveKeyBundle(user.id);
    return {
      resultCode: 200,
      message: 'Login successful.',
      sessionId: sessionId,
      key,
    };
  }

  async #getActiveKeyBundle(userId: number): Promise<UserKeyBundle | null> {
    const keyResult = await this.#config.db.query<UserKeyRow>(
      `SELECT kid, user_id, algorithm, public_key_jwk, encrypted_private_key, created_at, revoked_at
       FROM user_keys
       WHERE user_id = $1 AND revoked_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1;`,
      [userId]
    );
    if (keyResult.rows.length === 0) {
      return null;
    }
    const row = keyResult.rows[0];
    const privateKeyJwk = await decryptPrivateKey(
      row.encrypted_private_key,
      this.#config.keyEncryptionSecret,
      this.#config.crypto
    );
    return {
      kid: row.kid,
      algorithm: row.algorithm,
      publicKeyJwk: row.public_key_jwk,
      privateKeyJwk,
    };
  }

  async getUserPublicKeys(userId: number): Promise<UserPublicKey[]> {
    const result = await this.#config.db.query<UserPublicKey>(
      `SELECT kid, user_id, algorithm, public_key_jwk, created_at, revoked_at
       FROM user_keys
       WHERE user_id = $1
       ORDER BY created_at DESC;`,
      [userId]
    );
    return result.rows;
  }

  async revokeUserKey(session: Session, kid: string): Promise<boolean> {
    if (!kid) {
      return false;
    }
    const result = await this.#config.db.query<{ kid: string }>(
      `UPDATE user_keys
       SET revoked_at = now()
       WHERE kid = $1 AND user_id = $2 AND revoked_at IS NULL
       RETURNING kid;`,
      [kid, session.user_id]
    );
    return result.rows.length > 0;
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
      Pick<User, 'id' | 'username' | 'alias'>
    >(`SELECT id, username, alias FROM users WHERE id = $1;`, [
      authCode.user_id,
    ]);
    if (userResult.rows.length === 0) {
      return {
        resultCode: 400,
        message: 'User not found',
      };
    }

    const token = generateSessionId();
    const sessionInsert = await this.#config.db.query<Session>(
      `INSERT INTO sessions (session_key, url, user_id, scopes, created_at, active_ip_address, updated_at)
       VALUES ($1, $2, $3, $4, now(), $5, now());`,
      [token, authCode.base_url, authCode.user_id, authCode.scopes, address]
    );
    if (getRowCount(sessionInsert) === 0) {
      return {
        resultCode: 500,
        message: 'Failed to create delegated session',
      };
    }

    const key = await this.#getActiveKeyBundle(authCode.user_id);
    return {
      resultCode: 200,
      message: 'Token issued.',
      data: {
        token,
        tokenType: 'Bearer',
        baseUrl: authCode.base_url,
        scopes: authCode.scopes,
        user: userResult.rows[0],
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
      `DELETE FROM sessions WHERE id = $1 AND user_id = $2;`,
      [id, session.user_id]
    );
    return true;
  }

  async getUserInfo(session: Session): Promise<UserInfo> {
    const userData = await this.#config.db.query<User & { is_guest: boolean }>(
      `SELECT id, email, username, alias, verification_email, created_ip_address, created_at, active_at,
              (hashed_password IS NULL) AS is_guest
      FROM users WHERE id = $1;`,
      [session.user_id]
    );
    if (userData.rows.length == 0) {
      throw new Error('User not found');
    }

    const { is_guest: isGuest, ...userRow } = userData.rows[0];
    const activeKey = await this.#getActiveKeyBundle(session.user_id);

    if (!isFirstPartySession(session)) {
      return {
        user: userRow,
        isGuest: Boolean(isGuest),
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
      sessions: sessions.rows,
      activeKey,
      baseUrl: null,
      scopes: null,
    };
  }


};
