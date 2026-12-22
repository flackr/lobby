import { MockClock } from "./clock.ts";
import { MockDB } from "./db.ts";
import { initializeDatabase } from '../../src/server/db.ts';
import type { PGInterface } from '../../src/server/types.ts';
import { MockEnvironment } from "./environment.ts";
import { MockTransport } from "./transport.ts";
import { Server, type LimitsConfig } from '../../src/server/server.ts';
import type { ApprovalLevel } from '../../src/common/types.ts';
import type { ClockAPI } from '../../src/common/interfaces.ts';

const clock = new MockClock({ autoAdvance: true });
const lobbyDb = new MockDB({
  clock,
  setup: async (db: PGInterface) => {
    await initializeDatabase(db);
    // Add a few safe names for testing.
    await db.query(
      `INSERT INTO safe_names VALUES ('alice'), ('bob'), ('cathy'), ('donald')`
    );
  },
});

export type LobbyServerOptions = {
  emailFrom?: string;
  keyEncryptionSecret?: string;
  allowedOrigins?: string[];
  defaultBaseUrlApproval?: ApprovalLevel;
  relayBeforeP2p?: boolean;
  limits?: Partial<LimitsConfig>;
  iceServers?: RTCIceServer[];
  statsStreamIntervalMs?: number;
  statsRateWindowMs?: number;
  broadcasterSwitchCooldownMs?: number;
  broadcasterReconnectGraceMs?: number;
  appLivenessIdleMs?: number;
  appLivenessProbeTimeoutMs?: number;
  appLivenessRecentThresholdMs?: number;
  emptyP2pRoomCleanupMs?: number;
  clock?: ClockAPI;
};

const createLobbyServer = (
  environment: MockEnvironment,
  options: LobbyServerOptions = {}
) => {
  const hostname = 'example.com';
  const sender = options.emailFrom || 'no-reply@example.com';
  const transport = new MockTransport();
  const clientServer = environment.createClient({ address: hostname });
  return {
    server: new Server({
      hostname,
      port: 8000,
      emailFrom: sender,
      keyEncryptionSecret:
        options.keyEncryptionSecret || 'test-lobby-key-encryption-secret',
      safeNames: true,
      bcryptSaltRounds: 4,
      defaultBaseUrlApproval: options.defaultBaseUrlApproval,
      relayBeforeP2p: options.relayBeforeP2p,
      db: lobbyDb,
      clock: options.clock ?? environment.clock.api(),
      transport: transport,
      createServer: clientServer.createServer,
      WebSocketServer: clientServer.WebSocketServer,
      allowedOrigins: options.allowedOrigins,
      iceServers: options.iceServers,
      statsStreamIntervalMs: options.statsStreamIntervalMs ?? 0,
      statsRateWindowMs: options.statsRateWindowMs,
      broadcasterSwitchCooldownMs: options.broadcasterSwitchCooldownMs,
      broadcasterReconnectGraceMs: options.broadcasterReconnectGraceMs,
      appLivenessIdleMs: options.appLivenessIdleMs,
      appLivenessProbeTimeoutMs: options.appLivenessProbeTimeoutMs,
      appLivenessRecentThresholdMs: options.appLivenessRecentThresholdMs,
      emptyP2pRoomCleanupMs: options.emptyP2pRoomCleanupMs,
      /* Small limits to speed up limit testing */
      limits: {
        authCodeMinutes: 5,
        maxCreatedUsersPerIPPerHour: 5,
        maxVerificationEmailsPerIPPerHour: 5,
        maxVerificationEmailsPerHour: 10,
        verificationCodeMinutes: 30,
        verificationEmailCooldownSeconds: 60,
        maxFailedLoginsPerIPPerHour: 5,
        maxFailedLoginsPerUserPerHour: 3,
        ...options.limits,
      },
    }),
    transport,
  };
};

export { lobbyDb, clock, createLobbyServer };
