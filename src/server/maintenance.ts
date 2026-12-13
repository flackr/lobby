import type { ClockAPI } from '../common/interfaces.ts';
import type { PGInterface } from './types.ts';
import type { CleanupConfig, LimitsConfig } from './server.ts';

export interface MaintenanceHandlerConfig {
  db: PGInterface;
  clock: ClockAPI;
  cleanupDelays: CleanupConfig;
  limits: LimitsConfig;
}

export interface CleanupReport {
  expiredVerificationEmails: number;
  expiredAuthCodes: number;
  removedSessions: number;
  removedRooms: number;
  removedUnverifiedUsers: number;
  removedInactiveUsers: number;
}

export interface DailyStatisticsRow {
  time: Date;
  total_users: number;
  daily_active_users: number;
  daily_active_rooms: number;
  weekly_active_users: number;
  weekly_active_rooms: number;
  monthly_active_users: number;
  monthly_active_rooms: number;
  created_rooms: number;
  removed_users: number;
  removed_rooms: number;
  verification_emails: number;
  recovery_emails: number;
  log: string;
}

export class MaintenanceHandler {
  #config: MaintenanceHandlerConfig;
  #intervalId: number | null = null;
  #running: boolean = false;

  constructor(config: MaintenanceHandlerConfig) {
    this.#config = config;
  }

  start(intervalMs: number): void {
    if (this.#intervalId !== null || intervalMs <= 0) {
      return;
    }
    this.#intervalId = this.#config.clock.setInterval(
      () => this.runScheduledTick(),
      intervalMs
    );
  }

  stop(): void {
    if (this.#intervalId !== null) {
      this.#config.clock.clearInterval(this.#intervalId);
      this.#intervalId = null;
    }
  }

  async runScheduledTick(): Promise<{
    cleanup: CleanupReport;
    stats: DailyStatisticsRow;
  } | null> {
    if (this.#running) {
      return null;
    }
    this.#running = true;
    try {
      const cleanup = await this.runCleanup();
      const totalRemovedUsers =
        cleanup.removedUnverifiedUsers + cleanup.removedInactiveUsers;
      const stats = await this.recordDailyStatistics(
        totalRemovedUsers,
        cleanup.removedRooms
      );
      return { cleanup, stats };
    } finally {
      this.#running = false;
    }
  }

  async runCleanup(): Promise<CleanupReport> {
    const { cleanupDelays, limits } = this.#config;

    // 1. Delete expired verification emails.
    const expiredEmailsRes = await this.#config.db.query<{ email: string }>(
      `DELETE FROM verification_emails
       WHERE created_at < now() - ($1 * INTERVAL '1 minute')
       RETURNING email;`,
      [limits.verificationCodeMinutes]
    );

    // 2. Delete expired or previously used auth codes.
    const expiredCodesRes = await this.#config.db.query<{ code: string }>(
      `DELETE FROM auth_codes
       WHERE expires_at < now()
          OR (used_at IS NOT NULL AND used_at < now() - INTERVAL '1 hour')
       RETURNING code;`,
      []
    );

    // 3. Delete inactive sessions.
    const removedSessionsRes = await this.#config.db.query<{ id: number }>(
      `DELETE FROM sessions
       WHERE updated_at < now() - ($1 * INTERVAL '1 day')
       RETURNING id;`,
      [cleanupDelays.inactiveSessionDays]
    );

    // 4. Delete inactive rooms (cascades to room_users and room_events).
    const removedRoomsRes = await this.#config.db.query<{ id: number }>(
      `DELETE FROM rooms
       WHERE updated_at < now() - ($1 * INTERVAL '1 day')
       RETURNING id;`,
      [cleanupDelays.inactiveRoomDays]
    );

    // 5. Delete unverified users past unverifiedUserDays (preserving users referenced by active rooms/events).
    const removedUnverifiedRes = await this.#config.db.query<{ id: number }>(
      `DELETE FROM users u
       WHERE u.email IS NULL
         AND u.created_at < now() - ($1 * INTERVAL '1 day')
         AND NOT EXISTS (SELECT 1 FROM rooms r WHERE r.creator_user_id = u.id)
         AND NOT EXISTS (SELECT 1 FROM room_events re WHERE re.user_id = u.id)
         AND NOT EXISTS (SELECT 1 FROM room_users ru WHERE ru.user_id = u.id)
       RETURNING u.id;`,
      [cleanupDelays.unverifiedUserDays]
    );

    // 6. Delete inactive users past inactiveUserDays (preserving users referenced by active rooms/events).
    const removedInactiveRes = await this.#config.db.query<{ id: number }>(
      `DELETE FROM users u
       WHERE u.active_at < now() - ($1 * INTERVAL '1 day')
         AND NOT EXISTS (SELECT 1 FROM rooms r WHERE r.creator_user_id = u.id)
         AND NOT EXISTS (SELECT 1 FROM room_events re WHERE re.user_id = u.id)
         AND NOT EXISTS (SELECT 1 FROM room_users ru WHERE ru.user_id = u.id)
       RETURNING u.id;`,
      [cleanupDelays.inactiveUserDays]
    );

    return {
      expiredVerificationEmails: expiredEmailsRes.rows.length,
      expiredAuthCodes: expiredCodesRes.rows.length,
      removedSessions: removedSessionsRes.rows.length,
      removedRooms: removedRoomsRes.rows.length,
      removedUnverifiedUsers: removedUnverifiedRes.rows.length,
      removedInactiveUsers: removedInactiveRes.rows.length,
    };
  }

  async recordDailyStatistics(
    removedUsers = 0,
    removedRooms = 0,
    log = ''
  ): Promise<DailyStatisticsRow> {
    const metricsRes = await this.#config.db.query<{
      total_users: string;
      daily_active_users: string;
      weekly_active_users: string;
      monthly_active_users: string;
      daily_active_rooms: string;
      weekly_active_rooms: string;
      monthly_active_rooms: string;
      created_rooms: string;
      verification_emails: string;
    }>(`
      SELECT
        (SELECT COUNT(*) FROM users) AS total_users,
        (SELECT COUNT(*) FROM users WHERE active_at >= now() - INTERVAL '1 day') AS daily_active_users,
        (SELECT COUNT(*) FROM users WHERE active_at >= now() - INTERVAL '7 days') AS weekly_active_users,
        (SELECT COUNT(*) FROM users WHERE active_at >= now() - INTERVAL '30 days') AS monthly_active_users,
        (SELECT COUNT(*) FROM rooms WHERE updated_at >= now() - INTERVAL '1 day') AS daily_active_rooms,
        (SELECT COUNT(*) FROM rooms WHERE updated_at >= now() - INTERVAL '7 days') AS weekly_active_rooms,
        (SELECT COUNT(*) FROM rooms WHERE updated_at >= now() - INTERVAL '30 days') AS monthly_active_rooms,
        (SELECT COUNT(*) FROM rooms WHERE created_at >= now() - INTERVAL '1 day') AS created_rooms,
        (SELECT COUNT(*) FROM verification_emails WHERE created_at >= now() - INTERVAL '1 day') AS verification_emails;
    `);
    const m = metricsRes.rows[0];

    const upsertRes = await this.#config.db.query<DailyStatisticsRow>(
      `INSERT INTO daily_statistics (
         time, total_users, daily_active_users, daily_active_rooms,
         weekly_active_users, weekly_active_rooms,
         monthly_active_users, monthly_active_rooms,
         created_rooms, removed_users, removed_rooms,
         verification_emails, recovery_emails, log
       )
       VALUES (
         date_trunc('day', now()), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 0, $12
       )
       ON CONFLICT (time) DO UPDATE SET
         total_users = EXCLUDED.total_users,
         daily_active_users = EXCLUDED.daily_active_users,
         daily_active_rooms = EXCLUDED.daily_active_rooms,
         weekly_active_users = EXCLUDED.weekly_active_users,
         weekly_active_rooms = EXCLUDED.weekly_active_rooms,
         monthly_active_users = EXCLUDED.monthly_active_users,
         monthly_active_rooms = EXCLUDED.monthly_active_rooms,
         created_rooms = EXCLUDED.created_rooms,
         removed_users = daily_statistics.removed_users + EXCLUDED.removed_users,
         removed_rooms = daily_statistics.removed_rooms + EXCLUDED.removed_rooms,
         verification_emails = EXCLUDED.verification_emails,
         log = CASE
           WHEN daily_statistics.log = '' THEN EXCLUDED.log
           WHEN EXCLUDED.log = '' THEN daily_statistics.log
           ELSE daily_statistics.log || E'\\n' || EXCLUDED.log
         END
       RETURNING *;`,
      [
        Number(m.total_users),
        Number(m.daily_active_users),
        Number(m.daily_active_rooms),
        Number(m.weekly_active_users),
        Number(m.weekly_active_rooms),
        Number(m.monthly_active_users),
        Number(m.monthly_active_rooms),
        Number(m.created_rooms),
        removedUsers,
        removedRooms,
        Number(m.verification_emails),
        log,
      ]
    );
    return upsertRes.rows[0];
  }
}
