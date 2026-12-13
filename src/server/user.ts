import bcrypt from 'bcrypt';
import type { ClockAPI } from '../common/interfaces.ts';
import type { PGInterface } from './types.ts';
import type { TransportInterface, LimitsConfig } from './server.ts';
import { randomBytes } from 'crypto';
import type {
  KeyAlgorithm,
  UserInfo,
  User,
  Session,
  UserKeyBundle,
  UserPublicKey,
} from '../common/types.ts';
import type { VerificationEmail } from './db.ts';
import {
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

export type AuthenticationHandlerConfig = {
  db: PGInterface;
  clock: ClockAPI;
  transport: TransportInterface;
  emailFrom: string;
  safeNames: boolean;
  limits: LimitsConfig;
  keyEncryptionSecret: string;
  crypto: Crypto;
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

const SALT_ROUNDS = 12;
const ONE_HOUR_MS = 60 * 60 * 1000;

function generateSessionId() {
  return randomBytes(32).toString('hex');
}

function generateKeyId() {
  return randomBytes(16).toString('hex');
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

    // Check for safe name if enabled.
    if (this.#config.safeNames) {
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

    const hash = password ? await bcrypt.hash(password, SALT_ROUNDS) : null;
    const fields = [
      ['verification_email', email],
      ['hashed_password', hash],
      ['username', username],
      ['alias', alias],
      ['created_ip_address', address]
    ].filter(pair => pair[1] != null);
    const user = await this.#config.db.query<User>(
      `INSERT INTO users (${fields.map(pair => pair[0]).join(', ')})
       VALUES (${fields.map((pair, index) => `$${index + 1}`).join(', ')}) RETURNING *;`,
      fields.map(pair => pair[1])
    );
    if (user.affectedRows == 0) {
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
    if (session.affectedRows == 0) {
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
    const { code, email } = data;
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
    return user.affectedRows > 0;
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
    if (session.affectedRows == 0) {
      return null;
    }
    return session.rows[0];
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
    if (session.affectedRows == 0) {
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
    return result.affectedRows > 0;
  }

  async logoutSession(session: Session, id: number): Promise<void> {
    await this.#config.db.query(
      `DELETE FROM sessions WHERE id = $1 AND user_id = $2;`,
      [id, session.user_id]
    );
  }

  async getUserInfo(session: Session): Promise<UserInfo> {
    const userData = await this.#config.db.query<User>(
      `SELECT id, email, username, alias, verification_email, created_ip_address, created_at, active_at
      FROM users WHERE id = $1;`,
      [session.user_id]
    );
    if (userData.rows.length == 0) {
      throw new Error('User not found');
    }

    // Don't include session_key for security reasons.
    const sessions = await this.#config.db.query<Session>(
      `SELECT id, url, user_id, created_at, active_ip_address, updated_at FROM sessions
       WHERE user_id = $1
       ORDER BY updated_at DESC;`,
      [session.user_id]
    );
    const activeKey = await this.#getActiveKeyBundle(session.user_id);

    return {
      user: userData.rows[0],
      sessions: sessions.rows,
      activeKey,
    };
  }


};
