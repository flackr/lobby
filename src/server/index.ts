import pg from 'pg';
import nodemailer from 'nodemailer';
import 'dotenv/config';

import { Server } from './server.ts';
import {
  VALID_APPROVAL_LEVELS,
  type ApprovalLevel,
} from '../common/types.ts';
import {
  parseTurnConfigFromEnv,
  parseTurnPolicyString,
} from './turn.ts';
const { Pool } = pg;

const dbConfig = {
  host: process.env.DB_HOST,
  user: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  port: process.env.DB_PORT ? parseInt(process.env.DB_PORT, 10) : 5432,
};

const smtpConfig = {
  host: process.env.SMTP_HOST,
  secure: (process.env.SECURE || '').toLowerCase() == 'true',
  port: process.env.SMTP_PORT,
  auth: { user: process.env.SMTP_USERNAME, pass: process.env.SMTP_PASSWORD },
};

async function main() {
  run();
}

function parseIceServers(raw?: string): RTCIceServer[] | undefined {
  if (!raw || !raw.trim()) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error('ICE_SERVERS must be a JSON array or comma-separated URLs');
    }
    return parsed as RTCIceServer[];
  }
  const urls = trimmed
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);
  return urls.length > 0 ? urls.map((url) => ({ urls: url })) : undefined;
}

async function run() {
  for (const key in dbConfig) {
    if (dbConfig[key] === undefined) {
      throw Error('Missing database config var ' + key);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const transport = nodemailer.createTransport(smtpConfig as any);
  const pool = new Pool(dbConfig);
  //await pool.connect();
  console.log('Connected to PostgreSQL database.');
  const envApproval = process.env.DEFAULT_BASE_URL_APPROVAL as
    | ApprovalLevel
    | undefined;
  const defaultBaseUrlApproval =
    envApproval && VALID_APPROVAL_LEVELS.includes(envApproval)
      ? envApproval
      : undefined;

  const inactiveP2pRoomMinutes =
    process.env.CLEANUP_INACTIVE_P2P_ROOMS_MINUTES !== undefined
      ? parseInt(process.env.CLEANUP_INACTIVE_P2P_ROOMS_MINUTES, 10)
      : 5;
  const defaultTurnPolicy = parseTurnPolicyString(
    process.env.DEFAULT_TURN_POLICY
  );
  const turnConfig = parseTurnConfigFromEnv(process.env);
  const relayBeforeP2p = ['1', 'true', 'yes'].includes(
    (process.env.RELAY_BEFORE_P2P || '').trim().toLowerCase()
  );
  const server = new Server({
    port: parseInt(process.env.PORT),
    emailFrom: process.env.EMAIL_FROM,
    keyEncryptionSecret: process.env.KEY_ENCRYPTION_SECRET,
    db: pool,
    transport: transport,
    safeNames: process.env.SAFE_NAMES == 'yes',
    defaultBaseUrlApproval,
    defaultTurnPolicy,
    turnConfig,
    relayBeforeP2p,
    iceServers: parseIceServers(process.env.ICE_SERVERS),
    allowedOrigins: process.env.ALLOWED_ORIGINS
      ? process.env.ALLOWED_ORIGINS.split(',')
          .map((origin) => origin.trim())
          .filter(Boolean)
      : undefined,
    limits: {
      authCodeMinutes: parseInt(process.env.AUTH_CODE_MINUTES, 10) || undefined,
      verificationCodeMinutes: parseInt(process.env.VERIFICATION_CODE_MINUTES, 10) || undefined,
      verificationEmailCooldownSeconds: parseInt(process.env.VERIFICATION_EMAIL_COOLDOWN_SECONDS, 10) || undefined,
      maxVerificationEmailsPerHour: parseInt(process.env.MAX_VERIFICATION_EMAILS_PER_HOUR, 10) || undefined,
      maxVerificationEmailsPerIPPerHour: parseInt(process.env.MAX_VERIFICATION_EMAILS_PER_IP_PER_HOUR, 10) || undefined,
      maxCreatedUsersPerIPPerHour: parseInt(process.env.MAX_CREATED_USERS_PER_IP_PER_HOUR, 10) || undefined,
      maxFailedLoginsPerIPPerHour: parseInt(process.env.MAX_FAILED_LOGINS_PER_IP_PER_HOUR, 10) || undefined,
      maxFailedLoginsPerUserPerHour: parseInt(process.env.MAX_FAILED_LOGINS_PER_USER_PER_HOUR, 10) || undefined,
    },
    cleanupDelays: {
      unverifiedUserDays: parseInt(process.env.CLEANUP_UNVERIFIED_USERS_DAYS, 10) || undefined,
      inactiveSessionDays: parseInt(process.env.CLEANUP_INACTIVE_SESSIONS_DAYS, 10) || undefined,
      inactiveUserDays: parseInt(process.env.CLEANUP_INACTIVE_USERS_DAYS, 10) || undefined,
      inactiveRoomDays: parseInt(process.env.CLEANUP_INACTIVE_ROOMS_DAYS, 10) || undefined,
      inactiveP2pRoomMinutes: Number.isFinite(inactiveP2pRoomMinutes)
        ? inactiveP2pRoomMinutes
        : 5,
    },
    emptyP2pRoomCleanupMs:
      Math.max(
        0,
        Number.isFinite(inactiveP2pRoomMinutes) ? inactiveP2pRoomMinutes : 5
      ) *
      60 *
      1000,
    maintenanceIntervalMs:
      parseInt(process.env.MAINTENANCE_INTERVAL_MS, 10) || 60 * 60 * 1000,
    wsHeartbeatIntervalMs:
      parseInt(process.env.WS_HEARTBEAT_INTERVAL_MS, 10) || 30_000,
    appLivenessIdleMs:
      parseInt(process.env.APP_LIVENESS_IDLE_MS, 10) || 90_000,
    appLivenessProbeTimeoutMs:
      parseInt(process.env.APP_LIVENESS_PROBE_TIMEOUT_MS, 10) || 5_000,
  });
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const cleanup = async (options: { cleanup?: boolean; exit?: boolean }) => {
    console.log('Closing database connection and closing the server');
    await Promise.all([server.close(), pool.end()]);
    console.log('Done.');
    process.exit();
  };
  const addr = await server.listen();
  console.log(`Listening on ${addr}.`);
  process.on('SIGINT', cleanup);
}

main();
