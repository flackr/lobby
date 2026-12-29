import type { ClockAPI } from '../common/interfaces.ts';
import type { PGInterface } from './types.ts';
import type { CleanupConfig, LimitsConfig } from './server.ts';

export interface MaintenanceHandlerConfig {
  db: PGInterface;
  clock: ClockAPI;
  cleanupDelays: CleanupConfig;
  limits: LimitsConfig;
  /** Optional callback returning room IDs with live connected peers to never delete mid-session. */
  getActiveRoomIds?: () => number[];
}

export interface CleanupReport {
  expiredVerificationEmails: number;
  expiredAuthCodes: number;
  removedSessions: number;
  removedRooms: number;
  removedKeys: number;
  removedUnverifiedUsers: number;
  removedInactiveUsers: number;
}

export interface DeletedRoomStatsInfo {
  created_today: boolean;
  active_today: boolean;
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
  deleted_created_rooms: number;
  deleted_active_rooms: number;
  verification_emails: number;
  recovery_emails: number;
  log: string;
}

export interface UsageStatsPoint {
  period: string;
  totalUsers: number;
  activeUsers: number;
  activeRooms: number;
  createdRooms: number;
}

export interface UsageStatsSnapshot {
  current: {
    totalUsers: number;
    totalRooms: number;
    dailyActiveUsers: number;
    dailyActiveRooms: number;
    weeklyActiveUsers: number;
    weeklyActiveRooms: number;
    monthlyActiveUsers: number;
    monthlyActiveRooms: number;
    createdRoomsLast24h: number;
    createdRoomsLast7d: number;
    createdRoomsLast30d: number;
  };
  daily: UsageStatsPoint[];
  weekly: UsageStatsPoint[];
  monthly: UsageStatsPoint[];
}

function toUtcDayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function toUtcWeekKey(d: Date): string {
  const copy = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  );
  const day = copy.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = day === 0 ? -6 : 1 - day;
  copy.setUTCDate(copy.getUTCDate() + diffToMonday);
  return copy.toISOString().slice(0, 10);
}

function toUtcMonthKey(d: Date): string {
  return d.toISOString().slice(0, 7);
}

interface DailyStatsUpsertInput {
  removedUsers?: number;
  removedRooms?: number;
  deletedCreatedRooms?: number;
  deletedActiveRooms?: number;
  log?: string;
}

async function upsertDailyStatisticsSnapshot(
  db: PGInterface,
  input: DailyStatsUpsertInput = {}
): Promise<DailyStatisticsRow> {
  const removedUsers = input.removedUsers ?? 0;
  const removedRooms = input.removedRooms ?? 0;
  const deletedCreatedRooms = input.deletedCreatedRooms ?? 0;
  const deletedActiveRooms = input.deletedActiveRooms ?? 0;
  const log = input.log ?? '';

  const metricsRes = await db.query<{
    total_users: string;
    daily_active_users: string;
    weekly_active_users: string;
    monthly_active_users: string;
    daily_active_rooms: string;
    weekly_active_rooms: string;
    monthly_active_rooms: string;
    created_rooms: string;
    verification_emails: string;
    prev_6d_deleted_active_rooms: string;
    prev_29d_deleted_active_rooms: string;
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
      (SELECT COUNT(*) FROM verification_emails WHERE created_at >= now() - INTERVAL '1 day') AS verification_emails,
      COALESCE(
        (SELECT SUM(deleted_active_rooms)
         FROM daily_statistics
         WHERE time >= date_trunc('day', now()) - INTERVAL '6 days'
           AND time < date_trunc('day', now())),
        0
      ) AS prev_6d_deleted_active_rooms,
      COALESCE(
        (SELECT SUM(deleted_active_rooms)
         FROM daily_statistics
         WHERE time >= date_trunc('day', now()) - INTERVAL '29 days'
           AND time < date_trunc('day', now())),
        0
      ) AS prev_29d_deleted_active_rooms;
  `);
  const m = metricsRes.rows[0];
  const prev6dDeletedActive = Number(m.prev_6d_deleted_active_rooms);
  const prev29dDeletedActive = Number(m.prev_29d_deleted_active_rooms);

  const upsertRes = await db.query<DailyStatisticsRow>(
    `INSERT INTO daily_statistics (
       time, total_users, daily_active_users, daily_active_rooms,
       weekly_active_users, weekly_active_rooms,
       monthly_active_users, monthly_active_rooms,
       created_rooms, removed_users, removed_rooms,
       deleted_created_rooms, deleted_active_rooms,
       verification_emails, recovery_emails, log
     )
     VALUES (
       date_trunc('day', now()), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 0, $14
     )
     ON CONFLICT (time) DO UPDATE SET
       total_users = EXCLUDED.total_users,
       daily_active_users = EXCLUDED.daily_active_users,
       daily_active_rooms = EXCLUDED.daily_active_rooms + daily_statistics.deleted_active_rooms,
       weekly_active_users = EXCLUDED.weekly_active_users,
       weekly_active_rooms = EXCLUDED.weekly_active_rooms + daily_statistics.deleted_active_rooms,
       monthly_active_users = EXCLUDED.monthly_active_users,
       monthly_active_rooms = EXCLUDED.monthly_active_rooms + daily_statistics.deleted_active_rooms,
       created_rooms = EXCLUDED.created_rooms + daily_statistics.deleted_created_rooms,
       removed_users = daily_statistics.removed_users + EXCLUDED.removed_users,
       removed_rooms = daily_statistics.removed_rooms + EXCLUDED.removed_rooms,
       deleted_created_rooms = daily_statistics.deleted_created_rooms + EXCLUDED.deleted_created_rooms,
       deleted_active_rooms = daily_statistics.deleted_active_rooms + EXCLUDED.deleted_active_rooms,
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
      Number(m.daily_active_rooms) + deletedActiveRooms,
      Number(m.weekly_active_users),
      Number(m.weekly_active_rooms) + prev6dDeletedActive + deletedActiveRooms,
      Number(m.monthly_active_users),
      Number(m.monthly_active_rooms) + prev29dDeletedActive + deletedActiveRooms,
      Number(m.created_rooms) + deletedCreatedRooms,
      removedUsers,
      removedRooms,
      deletedCreatedRooms,
      deletedActiveRooms,
      Number(m.verification_emails),
      log,
    ]
  );
  return upsertRes.rows[0];
}

/**
 * Records deleted rooms into today's `daily_statistics` row so rooms that were
 * created and/or active today are preserved in daily, weekly, and monthly room
 * metrics even after deletion (e.g. short-lived p2p_only rooms or admin cleanup).
 */
export async function recordDeletedRoomStatistics(
  db: PGInterface,
  deletedRooms: DeletedRoomStatsInfo[]
): Promise<void> {
  if (deletedRooms.length === 0) {
    return;
  }
  let createdToday = 0;
  let activeToday = 0;
  for (const room of deletedRooms) {
    if (room.created_today) {
      createdToday += 1;
    }
    if (room.active_today) {
      activeToday += 1;
    }
  }
  await upsertDailyStatisticsSnapshot(db, {
    removedRooms: deletedRooms.length,
    deletedCreatedRooms: createdToday,
    deletedActiveRooms: activeToday,
  });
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
      // Removed rooms were already recorded into daily_statistics by runCleanup().
      const stats = await this.recordDailyStatistics(totalRemovedUsers, 0);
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

    // 3. Retire signing keys attached to inactive sessions, then delete those sessions.
    await this.#config.db.query(
      `UPDATE user_keys uk
       SET retired_at = COALESCE(uk.retired_at, now())
       FROM sessions s
       WHERE uk.session_id = s.id
         AND s.updated_at < now() - ($1 * INTERVAL '1 day');`,
      [cleanupDelays.inactiveSessionDays]
    );
    const removedSessionsRes = await this.#config.db.query<{ id: number }>(
      `DELETE FROM sessions
       WHERE updated_at < now() - ($1 * INTERVAL '1 day')
       RETURNING id;`,
      [cleanupDelays.inactiveSessionDays]
    );

    // 4. Delete inactive rooms (cascades to room_users and room_events).
    //    Non-persisted (`p2p_only`) rooms are cleaned up quickly once empty/inactive;
    //    persisted rooms are retained for `inactiveRoomDays`. Active rooms are never deleted.
    const activeRoomIds = this.#config.getActiveRoomIds?.() ?? [];
    const inactiveP2pMinutes = Math.max(
      0,
      cleanupDelays.inactiveP2pRoomMinutes ?? 5
    );
    const removedRoomsRes = await this.#config.db.query<
      { id: number } & DeletedRoomStatsInfo
    >(
      `DELETE FROM rooms
       WHERE NOT (id = ANY($3::integer[]))
         AND (
           updated_at < now() - ($1 * INTERVAL '1 day')
           OR (
             persistence_mode = 'p2p_only'
             AND $2 > 0
             AND updated_at < now() - ($2 * INTERVAL '1 minute')
           )
         )
       RETURNING
         id,
         (created_at >= date_trunc('day', now())) AS created_today,
         (updated_at >= date_trunc('day', now())) AS active_today;`,
      [cleanupDelays.inactiveRoomDays, inactiveP2pMinutes, activeRoomIds]
    );
    await recordDeletedRoomStatistics(this.#config.db, removedRoomsRes.rows);

    // 4b. Delete retired/revoked signing keys that are no longer attached to an active
    //     session, are past the commit grace window, and are not referenced by any persisted room_events.
    const removedKeysRes = await this.#config.db.query<{ kid: string }>(
      `DELETE FROM user_keys uk
       WHERE uk.session_id IS NULL
         AND (uk.retired_at IS NOT NULL OR uk.revoked_at IS NOT NULL)
         AND COALESCE(uk.revoked_at, uk.retired_at) < now() - INTERVAL '5 minutes'
         AND NOT EXISTS (
           SELECT 1 FROM room_events re WHERE re.kid = uk.kid
         )
       RETURNING uk.kid;`,
      []
    );

    // 5. Delete inactive unverified/guest users past unverifiedUserDays (preserving active users and users referenced by rooms/events).
    const removedUnverifiedRes = await this.#config.db.query<{ id: number }>(
      `DELETE FROM users u
       WHERE u.email IS NULL
         AND u.active_at < now() - ($1 * INTERVAL '1 day')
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
      removedKeys: removedKeysRes.rows.length,
      removedUnverifiedUsers: removedUnverifiedRes.rows.length,
      removedInactiveUsers: removedInactiveRes.rows.length,
    };
  }

  async recordDailyStatistics(
    removedUsers = 0,
    removedRooms = 0,
    log = ''
  ): Promise<DailyStatisticsRow> {
    return upsertDailyStatisticsSnapshot(this.#config.db, {
      removedUsers,
      removedRooms,
      log,
    });
  }

  async getUsageStatistics(): Promise<UsageStatsSnapshot> {
    const currentRes = await this.#config.db.query<{
      total_users: string;
      total_rooms: string;
      daily_active_users: string;
      weekly_active_users: string;
      monthly_active_users: string;
      daily_active_rooms: string;
      weekly_active_rooms: string;
      monthly_active_rooms: string;
      created_rooms_24h: string;
      created_rooms_7d: string;
      created_rooms_30d: string;
      deleted_daily_active_rooms: string;
      deleted_weekly_active_rooms: string;
      deleted_monthly_active_rooms: string;
      deleted_created_rooms_24h: string;
      deleted_created_rooms_7d: string;
      deleted_created_rooms_30d: string;
      current_time: string | Date;
    }>(`
      SELECT
        (SELECT COUNT(*) FROM users) AS total_users,
        (SELECT COUNT(*) FROM rooms WHERE closed_at IS NULL) AS total_rooms,
        (SELECT COUNT(*) FROM users WHERE active_at >= now() - INTERVAL '1 day') AS daily_active_users,
        (SELECT COUNT(*) FROM users WHERE active_at >= now() - INTERVAL '7 days') AS weekly_active_users,
        (SELECT COUNT(*) FROM users WHERE active_at >= now() - INTERVAL '30 days') AS monthly_active_users,
        (SELECT COUNT(*) FROM rooms WHERE updated_at >= now() - INTERVAL '1 day') AS daily_active_rooms,
        (SELECT COUNT(*) FROM rooms WHERE updated_at >= now() - INTERVAL '7 days') AS weekly_active_rooms,
        (SELECT COUNT(*) FROM rooms WHERE updated_at >= now() - INTERVAL '30 days') AS monthly_active_rooms,
        (SELECT COUNT(*) FROM rooms WHERE created_at >= now() - INTERVAL '1 day') AS created_rooms_24h,
        (SELECT COUNT(*) FROM rooms WHERE created_at >= now() - INTERVAL '7 days') AS created_rooms_7d,
        (SELECT COUNT(*) FROM rooms WHERE created_at >= now() - INTERVAL '30 days') AS created_rooms_30d,
        COALESCE(
          (SELECT deleted_active_rooms
           FROM daily_statistics
           WHERE time = date_trunc('day', now())),
          0
        ) AS deleted_daily_active_rooms,
        COALESCE(
          (SELECT SUM(deleted_active_rooms)
           FROM daily_statistics
           WHERE time >= date_trunc('day', now()) - INTERVAL '6 days'
             AND time <= date_trunc('day', now())),
          0
        ) AS deleted_weekly_active_rooms,
        COALESCE(
          (SELECT SUM(deleted_active_rooms)
           FROM daily_statistics
           WHERE time >= date_trunc('day', now()) - INTERVAL '29 days'
             AND time <= date_trunc('day', now())),
          0
        ) AS deleted_monthly_active_rooms,
        COALESCE(
          (SELECT deleted_created_rooms
           FROM daily_statistics
           WHERE time = date_trunc('day', now())),
          0
        ) AS deleted_created_rooms_24h,
        COALESCE(
          (SELECT SUM(deleted_created_rooms)
           FROM daily_statistics
           WHERE time >= date_trunc('day', now()) - INTERVAL '6 days'
             AND time <= date_trunc('day', now())),
          0
        ) AS deleted_created_rooms_7d,
        COALESCE(
          (SELECT SUM(deleted_created_rooms)
           FROM daily_statistics
           WHERE time >= date_trunc('day', now()) - INTERVAL '29 days'
             AND time <= date_trunc('day', now())),
          0
        ) AS deleted_created_rooms_30d,
        now() AS current_time;
    `);
    const cur = currentRes.rows[0];
    const nowDate = new Date(cur.current_time);
    const current = {
      totalUsers: Number(cur.total_users),
      totalRooms: Number(cur.total_rooms),
      dailyActiveUsers: Number(cur.daily_active_users),
      dailyActiveRooms:
        Number(cur.daily_active_rooms) + Number(cur.deleted_daily_active_rooms),
      weeklyActiveUsers: Number(cur.weekly_active_users),
      weeklyActiveRooms:
        Number(cur.weekly_active_rooms) +
        Number(cur.deleted_weekly_active_rooms),
      monthlyActiveUsers: Number(cur.monthly_active_users),
      monthlyActiveRooms:
        Number(cur.monthly_active_rooms) +
        Number(cur.deleted_monthly_active_rooms),
      createdRoomsLast24h:
        Number(cur.created_rooms_24h) + Number(cur.deleted_created_rooms_24h),
      createdRoomsLast7d:
        Number(cur.created_rooms_7d) + Number(cur.deleted_created_rooms_7d),
      createdRoomsLast30d:
        Number(cur.created_rooms_30d) + Number(cur.deleted_created_rooms_30d),
    };

    const historyRes = await this.#config.db.query<DailyStatisticsRow>(
      `SELECT time, total_users, daily_active_users, daily_active_rooms,
              weekly_active_users, weekly_active_rooms,
              monthly_active_users, monthly_active_rooms,
              created_rooms
       FROM daily_statistics
       WHERE time >= date_trunc('day', now()) - INTERVAL '365 days'
       ORDER BY time ASC;`
    );

    const dailyMap = new Map<string, UsageStatsPoint>();
    const weeklyMap = new Map<string, UsageStatsPoint>();
    const monthlyMap = new Map<string, UsageStatsPoint>();

    for (const row of historyRes.rows) {
      const rowDate = new Date(row.time);
      const dayKey = toUtcDayKey(rowDate);
      const weekKey = toUtcWeekKey(rowDate);
      const monthKey = toUtcMonthKey(rowDate);

      dailyMap.set(dayKey, {
        period: dayKey,
        totalUsers: Number(row.total_users),
        activeUsers: Number(row.daily_active_users),
        activeRooms: Number(row.daily_active_rooms),
        createdRooms: Number(row.created_rooms),
      });

      const prevWeek = weeklyMap.get(weekKey);
      if (prevWeek) {
        prevWeek.totalUsers = Number(row.total_users);
        prevWeek.activeUsers = Math.max(
          prevWeek.activeUsers,
          Number(row.weekly_active_users)
        );
        prevWeek.activeRooms = Math.max(
          prevWeek.activeRooms,
          Number(row.weekly_active_rooms)
        );
        prevWeek.createdRooms += Number(row.created_rooms);
      } else {
        weeklyMap.set(weekKey, {
          period: weekKey,
          totalUsers: Number(row.total_users),
          activeUsers: Number(row.weekly_active_users),
          activeRooms: Number(row.weekly_active_rooms),
          createdRooms: Number(row.created_rooms),
        });
      }

      const prevMonth = monthlyMap.get(monthKey);
      if (prevMonth) {
        prevMonth.totalUsers = Number(row.total_users);
        prevMonth.activeUsers = Math.max(
          prevMonth.activeUsers,
          Number(row.monthly_active_users)
        );
        prevMonth.activeRooms = Math.max(
          prevMonth.activeRooms,
          Number(row.monthly_active_rooms)
        );
        prevMonth.createdRooms += Number(row.created_rooms);
      } else {
        monthlyMap.set(monthKey, {
          period: monthKey,
          totalUsers: Number(row.total_users),
          activeUsers: Number(row.monthly_active_users),
          activeRooms: Number(row.monthly_active_rooms),
          createdRooms: Number(row.created_rooms),
        });
      }
    }

    // Merge live current-period metrics so the charts are always up to date
    // even before the next scheduled daily_statistics rollup runs.
    const todayKey = toUtcDayKey(nowDate);
    dailyMap.set(todayKey, {
      period: todayKey,
      totalUsers: current.totalUsers,
      activeUsers: current.dailyActiveUsers,
      activeRooms: current.dailyActiveRooms,
      createdRooms: current.createdRoomsLast24h,
    });

    const thisWeekKey = toUtcWeekKey(nowDate);
    const existingWeek = weeklyMap.get(thisWeekKey);
    weeklyMap.set(thisWeekKey, {
      period: thisWeekKey,
      totalUsers: current.totalUsers,
      activeUsers: Math.max(
        existingWeek?.activeUsers ?? 0,
        current.weeklyActiveUsers
      ),
      activeRooms: Math.max(
        existingWeek?.activeRooms ?? 0,
        current.weeklyActiveRooms
      ),
      createdRooms: Math.max(
        existingWeek?.createdRooms ?? 0,
        current.createdRoomsLast7d
      ),
    });

    const thisMonthKey = toUtcMonthKey(nowDate);
    const existingMonth = monthlyMap.get(thisMonthKey);
    monthlyMap.set(thisMonthKey, {
      period: thisMonthKey,
      totalUsers: current.totalUsers,
      activeUsers: Math.max(
        existingMonth?.activeUsers ?? 0,
        current.monthlyActiveUsers
      ),
      activeRooms: Math.max(
        existingMonth?.activeRooms ?? 0,
        current.monthlyActiveRooms
      ),
      createdRooms: Math.max(
        existingMonth?.createdRooms ?? 0,
        current.createdRoomsLast30d
      ),
    });

    const sortAndSlice = (map: Map<string, UsageStatsPoint>, limit: number) =>
      Array.from(map.values())
        .sort((a, b) => a.period.localeCompare(b.period))
        .slice(-limit);

    return {
      current,
      daily: sortAndSlice(dailyMap, 30),
      weekly: sortAndSlice(weeklyMap, 12),
      monthly: sortAndSlice(monthlyMap, 12),
    };
  }
}
