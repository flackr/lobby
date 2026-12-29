import { describe, expect, test } from '@jest/globals';

import { MockClock } from '../mock/clock.ts';
import { MockDB } from '../mock/db.ts';
import { MockEnvironment } from '../mock/environment.ts';
import { MockTransport } from '../mock/transport.ts';
import { initializeDatabase } from '../../src/server/db.ts';
import { Server } from '../../src/server/server.ts';
import { generateSigningKeyPair, signEnvelope } from '../../src/common/crypto.ts';
import type { AuthTokenResponse } from '../../src/common/types.ts';
import type { DailyStatisticsRow } from '../../src/server/maintenance.ts';
import { LobbyClient } from '../../src/library/index.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

async function registerPlayer(
  client: ReturnType<MockEnvironment['createClient']>,
  address: string,
  username: string,
  alias: string,
  email: string | null = null
) {
  const formData = new FormData();
  formData.set('username', username);
  formData.set('password', 'supersecret');
  formData.set('alias', alias);
  if (email) {
    formData.set('email', email);
  }
  const resp = await client.fetch(`${address}/api/register`, {
    method: 'POST',
    body: formData,
  });
  expect(resp.status).toBe(200);
}

describe('scheduled maintenance cleanup & daily statistics', () => {
  test('Cleans up expired emails, auth codes, unverified users, sessions, rooms, and inactive users while recording daily_statistics', async () => {
    const testClock = new MockClock({ autoAdvance: true });
    const db = new MockDB({
      clock: testClock,
      baseDate: new Date('2026-01-01T00:00:00.000Z'),
      setup: async (pg) => {
        await initializeDatabase(pg);
      },
    });
    await db.initialized;

    const world = new MockEnvironment(testClock);
    const transport = new MockTransport();
    const serverHost = world.createClient({ address: 'maint.example.com' });
    const server = new Server({
      hostname: 'maint.example.com',
      port: 8000,
      emailFrom: 'no-reply@maint.example.com',
      safeNames: false,
      bcryptSaltRounds: 4,
      defaultBaseUrlApproval: 'persisted',
      db,
      clock: testClock.api(),
      transport,
      createServer: serverHost.createServer,
      WebSocketServer: serverHost.WebSocketServer,
      limits: {
        authCodeMinutes: 5,
        verificationCodeMinutes: 30,
        maxCreatedUsersPerIPPerHour: 20,
      },
      cleanupDelays: {
        unverifiedUserDays: 7,
        inactiveSessionDays: 30,
        inactiveRoomDays: 60,
        inactiveUserDays: 365,
      },
    });
    const address = await server.listen();

    // Create 3 users:
    // 1. unverifiedUser (never verifies email -> removed after 7 days)
    // 2. verifiedDormant (verifies email, creates a room, then goes dormant -> room removed at 60d, user removed at 365d)
    // 3. verifiedActive (verifies email and stays active -> preserved throughout)
    const unverifiedClient = world.createClient();
    const dormantClient = world.createClient();
    const activeClient = world.createClient();

    await registerPlayer(
      unverifiedClient,
      address,
      'maint-unverified',
      'Unverified',
      'unverified@example.com'
    );
    transport.getLastMail();

    await registerPlayer(
      dormantClient,
      address,
      'maint-dormant',
      'Dormant',
      'dormant@example.com'
    );
    const dormantMail = transport.getLastMail()!;
    const dormantCode = dormantMail.text.match(
      /please enter.*:\s*([a-z0-9]{6})\s*/m
    )![1];
    let verifyForm = new FormData();
    verifyForm.set('email', 'dormant@example.com');
    verifyForm.set('code', dormantCode);
    expect(
      (
        await dormantClient.fetch(`${address}/api/verify`, {
          method: 'POST',
          body: verifyForm,
        })
      ).status
    ).toBe(200);

    await registerPlayer(
      activeClient,
      address,
      'maint-active',
      'Active',
      'active@example.com'
    );
    const activeMail = transport.getLastMail()!;
    const activeCode = activeMail.text.match(
      /please enter.*:\s*([a-z0-9]{6})\s*/m
    )![1];
    verifyForm = new FormData();
    verifyForm.set('email', 'active@example.com');
    verifyForm.set('code', activeCode);
    expect(
      (
        await activeClient.fetch(`${address}/api/verify`, {
          method: 'POST',
          body: verifyForm,
        })
      ).status
    ).toBe(200);

    // Issue an auth code that will expire after 5 minutes.
    expect(
      (
        await activeClient.fetch(`${address}/api/auth/authorize`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            redirect_uri: 'https://maint-game.example/cb',
            scope: 'profile rooms',
          }),
        })
      ).status
    ).toBe(200);

    // Dormant user creates a room that will go inactive.
    expect(
      (
        await dormantClient.fetch(`${address}/api/rooms`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Old Room',
            base_url: 'https://maint-game.example',
            persistence_mode: 'persisted',
          }),
        })
      ).status
    ).toBe(200);

    // Day 1: Advance 1 hour -> expired verification emails & auth codes are cleaned up, users remain.
    await testClock.advanceBy(60 * 60 * 1000);
    let report = await server.maintenance.runCleanup();
    expect(report.expiredVerificationEmails).toBe(3);
    expect(report.expiredAuthCodes).toBe(1);
    expect(report.removedUnverifiedUsers).toBe(0);
    expect(report.removedRooms).toBe(0);

    // Advance 5 days (within 7-day session window) and keep activeClient's session alive.
    await testClock.advanceBy(5 * DAY_MS);
    expect((await activeClient.fetch(`${address}/api/userinfo`)).status).toBe(
      200
    );

    // Day 8: Advance 3 more days -> unverified user (>7d) is removed, verified users remain.
    await testClock.advanceBy(3 * DAY_MS);
    expect((await activeClient.fetch(`${address}/api/userinfo`)).status).toBe(
      200
    );
    let tick = await server.maintenance.runScheduledTick();
    expect(tick!.cleanup.removedUnverifiedUsers).toBe(1);
    expect(tick!.stats.total_users).toBe(2);
    expect(tick!.stats.removed_users).toBe(1);

    // Advance 27 more days in 5-day active steps so activeClient's session stays fresh (<30d),
    // while dormantClient's session ages past 30 days and gets removed!
    for (let i = 0; i < 5; i++) {
      await testClock.advanceBy(5 * DAY_MS);
      expect((await activeClient.fetch(`${address}/api/userinfo`)).status).toBe(
        200
      );
    }
    await testClock.advanceBy(2 * DAY_MS);
    expect((await activeClient.fetch(`${address}/api/userinfo`)).status).toBe(
      200
    );
    report = await server.maintenance.runCleanup();
    expect(report.removedSessions).toBe(1);
    expect(report.removedRooms).toBe(0);

    // Day 70: Advance 35 more days -> dormantClient's room (inactive >60d) is removed.
    await testClock.advanceBy(35 * DAY_MS);
    await activeClient.fetch(`${address}/api/userinfo`);
    tick = await server.maintenance.runScheduledTick();
    expect(tick!.cleanup.removedRooms).toBe(1);
    expect(tick!.stats.removed_rooms).toBe(1);

    // Day 440: Advance 370 more days -> dormantClient user (inactive >365d) is removed, activeClient preserved!
    await testClock.advanceBy(370 * DAY_MS);
    // Refresh activeClient's active_at via fresh login (since session was >7d old).
    const loginForm = new FormData();
    loginForm.set('username', 'maint-active');
    loginForm.set('password', 'supersecret');
    expect(
      (
        await activeClient.fetch(`${address}/api/login`, {
          method: 'POST',
          body: loginForm,
        })
      ).status
    ).toBe(200);
    await activeClient.fetch(`${address}/api/userinfo`);

    tick = await server.maintenance.runScheduledTick();
    expect(tick!.cleanup.removedInactiveUsers).toBe(1);
    expect(tick!.stats.total_users).toBe(1);
    expect(tick!.stats.daily_active_users).toBe(1);

    // Verify daily_statistics rows were persisted in PostgreSQL.
    const statsRows = await db.query<DailyStatisticsRow>(
      `SELECT * FROM daily_statistics ORDER BY time ASC;`
    );
    expect(statsRows.rows.length).toBeGreaterThanOrEqual(3);

    await server.close();
    await db.close();
  }, 15_000);

  test('Runs maintenance automatically on ClockAPI interval ticks', async () => {
    const manualClock = new MockClock({ autoAdvance: false });
    const db = new MockDB({
      clock: manualClock,
      baseDate: new Date('2026-06-01T00:00:00.000Z'),
      setup: async (pg) => {
        await initializeDatabase(pg);
      },
    });
    await db.initialized;

    const world = new MockEnvironment(manualClock);
    const serverHost = world.createClient({ address: 'cron.example.com' });
    const server = new Server({
      hostname: 'cron.example.com',
      port: 8000,
      emailFrom: 'no-reply@cron.example.com',
      db,
      clock: manualClock.api(),
      transport: new MockTransport(),
      createServer: serverHost.createServer,
      WebSocketServer: serverHost.WebSocketServer,
      maintenanceIntervalMs: DAY_MS,
    });

    // Advance manual clock day-by-day -> maintenance timer fires twice on 2 distinct days!
    await manualClock.advanceBy(DAY_MS);
    await manualClock.advanceBy(DAY_MS);

    const rows = await db.query<DailyStatisticsRow>(
      `SELECT * FROM daily_statistics ORDER BY time ASC;`
    );
    expect(rows.rows.length).toBe(2);

    await server.close();
    await db.close();
  }, 15_000);

  test('Cleans up empty non-persisted (p2p_only) rooms quickly while preserving rejoined, active, and persisted rooms', async () => {
    const manualClock = new MockClock({ autoAdvance: false });
    const db = new MockDB({
      clock: manualClock,
      baseDate: new Date('2026-07-01T00:00:00.000Z'),
      setup: async (pg) => {
        await initializeDatabase(pg);
      },
    });
    await db.initialized;

    const world = new MockEnvironment(manualClock);
    const serverHost = world.createClient({ address: 'p2p-clean.example.com' });
    const server = new Server({
      hostname: 'p2p-clean.example.com',
      port: 8000,
      emailFrom: 'no-reply@p2p-clean.example.com',
      bcryptSaltRounds: 4,
      defaultBaseUrlApproval: 'persisted',
      db,
      clock: manualClock.api(),
      transport: new MockTransport(),
      createServer: serverHost.createServer,
      WebSocketServer: serverHost.WebSocketServer,
      statsStreamIntervalMs: 0,
      emptyP2pRoomCleanupMs: 5 * 60 * 1000,
      cleanupDelays: {
        unverifiedUserDays: 7,
        inactiveSessionDays: 30,
        inactiveRoomDays: 60,
        inactiveUserDays: 365,
        inactiveP2pRoomMinutes: 5,
      },
    });

    const run = async <T>(p: Promise<T>): Promise<T> => {
      let done = false;
      let result!: T;
      let err: unknown;
      p.then(
        (v) => {
          result = v;
          done = true;
        },
        (e) => {
          err = e;
          done = true;
        }
      );
      const maxVirtualMs = manualClock.now() + 200;
      while (!done) {
        await manualClock.advanceUntil((next) => next.when > maxVirtualMs);
        if (!done) {
          await new Promise<void>((r) => setImmediate(r));
        }
      }
      if (err !== undefined) {
        throw err;
      }
      return result;
    };

    const address = await run(server.listen());

    const uiClient = world.createClient();
    const netClient = world.createClient({ latency: 10 });
    await run(registerPlayer(uiClient, address, 'p2pclean-alice', 'Alice'));

    const sdk = new LobbyClient({
      serverUrl: address,
      fetch: netClient.fetch.bind(netClient),
      WebSocket: netClient.WebSocket,
      RTCPeerConnection: netClient.RTCPeerConnection,
      clock: manualClock.api(),
      autoStatsReporting: false,
      wsKeepaliveIntervalMs: 0,
      peerPingIntervalMs: 0,
    });

    const baseUrl = 'https://p2p-clean-game.example';
    const redirectUri = `${baseUrl}/cb`;
    const authRes = await run(
      uiClient.fetch(`${address}/api/auth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          redirect_uri: redirectUri,
          base_url: baseUrl,
          scope: 'profile rooms',
        }),
      })
    );
    const { code } = (await authRes.json()) as { code: string };
    await run(sdk.exchangeAuthCode({ code, redirectUri }));

    // Create 4 rooms:
    // 1. tempRoom: p2p_only, joined then emptied -> auto-deleted after 5 minutes
    // 2. rejoinedRoom: p2p_only, joined, emptied, rejoined after 3 min -> NOT deleted at 5 min!
    // 3. persistedRoom: persisted, joined then emptied -> NOT deleted after 5 min (survives for 60d)
    // 4. abandonedRoom: p2p_only, created via HTTP and never joined -> swept by runCleanup() after 5 min
    const tempRoomInfo = await run(
      sdk.createRoom({
        name: 'Temp P2P Room',
        visibility: 'public',
        persistenceMode: 'p2p_only',
      })
    );
    const rejoinedRoomInfo = await run(
      sdk.createRoom({
        name: 'Rejoined P2P Room',
        visibility: 'public',
        persistenceMode: 'p2p_only',
      })
    );
    const persistedRoomInfo = await run(
      sdk.createRoom({
        name: 'Persisted Room',
        visibility: 'public',
        persistenceMode: 'persisted',
      })
    );
    const abandonedRoomInfo = await run(
      sdk.createRoom({
        name: 'Never Joined P2P Room',
        visibility: 'public',
        persistenceMode: 'p2p_only',
      })
    );

    const tempRoom = await run(sdk.joinRoom({ roomId: tempRoomInfo.id }));
    const rejoinedRoom = await run(sdk.joinRoom({ roomId: rejoinedRoomInfo.id }));
    const persistedRoom = await run(sdk.joinRoom({ roomId: persistedRoomInfo.id }));

    // Everyone leaves tempRoom, rejoinedRoom, and persistedRoom.
    await run(tempRoom.leave());
    await run(rejoinedRoom.leave());
    await run(persistedRoom.leave());
    // Allow in-flight WS room.leave messages and server DB updates to finish.
    for (let i = 0; i < 10; i++) {
      await manualClock.advanceBy(20);
      await new Promise<void>((r) => setImmediate(r));
    }

    // After 3 minutes (< 5 min grace window), all 4 rooms still exist and Alice rejoins rejoinedRoom!
    await manualClock.advanceBy(3 * 60 * 1000);
    let listed = await run(sdk.listRooms());
    expect(listed.map((r) => r.id)).toEqual(
      expect.arrayContaining([
        tempRoomInfo.id,
        rejoinedRoomInfo.id,
        persistedRoomInfo.id,
        abandonedRoomInfo.id,
      ])
    );

    const rejoinedActive = await run(
      sdk.joinRoom({ roomId: rejoinedRoomInfo.id })
    );

    // Advance 3 more minutes (now 6 minutes since tempRoom & persistedRoom emptied):
    // - tempRoom is automatically deleted by the real-time empty-room timer!
    // - rejoinedRoom is STILL alive (rejoin cancelled the timer + has active peer)!
    // - persistedRoom is STILL alive!
    await manualClock.advanceBy(3 * 60 * 1000);
    listed = await run(sdk.listRooms());
    expect(listed.map((r) => r.id)).not.toContain(tempRoomInfo.id);
    expect(listed.map((r) => r.id)).toContain(rejoinedRoomInfo.id);
    expect(listed.map((r) => r.id)).toContain(persistedRoomInfo.id);

    // Maintenance sweep removes abandonedRoom (never joined, >5 min old)
    // WITHOUT touching active rejoinedRoom or persistedRoom!
    const report = await server.maintenance.runCleanup();
    expect(report.removedRooms).toBe(1);
    listed = await run(sdk.listRooms());
    expect(listed.map((r) => r.id)).not.toContain(abandonedRoomInfo.id);
    expect(listed.map((r) => r.id)).toContain(rejoinedRoomInfo.id);
    expect(listed.map((r) => r.id)).toContain(persistedRoomInfo.id);

    await run(rejoinedActive.leave());
    for (let i = 0; i < 10; i++) {
      await manualClock.advanceBy(20);
      await new Promise<void>((r) => setImmediate(r));
    }
    await server.close();
    await db.close();
  }, 15_000);

  test('Preserves created and active room counts in daily_statistics when rooms are deleted', async () => {
    const manualClock = new MockClock({ autoAdvance: false });
    const db = new MockDB({
      clock: manualClock,
      baseDate: new Date('2026-08-01T10:00:00.000Z'),
      setup: async (pg) => {
        await initializeDatabase(pg);
      },
    });
    await db.initialized;

    const world = new MockEnvironment(manualClock);
    const serverHost = world.createClient({ address: 'delstats.example.com' });
    const server = new Server({
      hostname: 'delstats.example.com',
      port: 8000,
      emailFrom: 'no-reply@delstats.example.com',
      bcryptSaltRounds: 4,
      defaultBaseUrlApproval: 'persisted',
      db,
      clock: manualClock.api(),
      transport: new MockTransport(),
      createServer: serverHost.createServer,
      WebSocketServer: serverHost.WebSocketServer,
      statsStreamIntervalMs: 0,
      emptyP2pRoomCleanupMs: 5 * 60 * 1000,
      cleanupDelays: {
        unverifiedUserDays: 7,
        inactiveSessionDays: 30,
        inactiveRoomDays: 60,
        inactiveUserDays: 365,
        inactiveP2pRoomMinutes: 5,
      },
    });

    const run = async <T>(p: Promise<T>): Promise<T> => {
      let done = false;
      let result!: T;
      let err: unknown;
      p.then(
        (v) => {
          result = v;
          done = true;
        },
        (e) => {
          err = e;
          done = true;
        }
      );
      const maxVirtualMs = manualClock.now() + 200;
      while (!done) {
        await manualClock.advanceUntil((next) => next.when > maxVirtualMs);
        if (!done) {
          await new Promise<void>((r) => setImmediate(r));
        }
      }
      if (err !== undefined) throw err;
      return result;
    };

    const address = await server.listen();
    const aliceClient = world.createClient();
    await run(registerPlayer(aliceClient, address, 'stats-alice', 'Alice'));

    const gameBaseUrl = 'https://delstats-game.example';
    const redirectUri = `${gameBaseUrl}/cb`;
    const authResp = await run(
      aliceClient.fetch(`${address}/api/auth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ redirect_uri: redirectUri, scope: 'profile rooms' }),
      })
    );
    const { code } = (await authResp.json()) as { code: string };
    const sdk = new LobbyClient({
      serverUrl: address,
      baseUrl: gameBaseUrl,
      fetch: aliceClient.fetch.bind(aliceClient),
      WebSocket: aliceClient.WebSocket,
      RTCPeerConnection: aliceClient.RTCPeerConnection,
      clock: manualClock.api(),
      logLevel: 'silent',
    });
    await run(sdk.exchangeAuthCode({ code, redirectUri }));

    // Day 1 (2026-08-01): Create 4 rooms:
    // 1. tempP2p: joined, emptied -> deleted by real-time empty-room timer
    // 2. abandonedP2p: never joined -> deleted by maintenance runCleanup()
    // 3. multiDayPersisted: survives to Day 2, active again on Day 2, then admin-deleted
    // 4. dormantPersisted: survives to Day 2, NOT active on Day 2, then admin-deleted
    const tempP2p = await run(
      sdk.createRoom({
        name: 'Temp P2P',
        visibility: 'public',
        persistenceMode: 'p2p_only',
      })
    );
    await run(
      sdk.createRoom({
        name: 'Abandoned P2P',
        visibility: 'public',
        persistenceMode: 'p2p_only',
      })
    );
    const multiDayPersisted = await run(
      sdk.createRoom({
        name: 'Multi-Day Persisted',
        visibility: 'public',
        persistenceMode: 'persisted',
      })
    );
    const dormantPersisted = await run(
      sdk.createRoom({
        name: 'Dormant Persisted',
        visibility: 'public',
        persistenceMode: 'persisted',
      })
    );

    const joinedTemp = await run(sdk.joinRoom({ roomId: tempP2p.id }));
    await run(joinedTemp.leave());
    for (let i = 0; i < 10; i++) {
      await manualClock.advanceBy(20);
      await new Promise<void>((r) => setImmediate(r));
    }

    // Advance 6 minutes -> tempP2p is auto-deleted by SignalingHandler timer.
    await manualClock.advanceBy(6 * 60 * 1000);
    // Sweep removes abandonedP2p.
    const cleanupReport = await server.maintenance.runCleanup();
    expect(cleanupReport.removedRooms).toBe(1);

    // Live usage stats must still count all 4 rooms created & active on Day 1!
    const day1Usage = await server.maintenance.getUsageStatistics();
    expect(day1Usage.current.totalRooms).toBe(2);
    expect(day1Usage.current.createdRoomsLast24h).toBe(4);
    expect(day1Usage.current.dailyActiveRooms).toBe(4);
    expect(day1Usage.current.weeklyActiveRooms).toBe(4);
    expect(day1Usage.current.monthlyActiveRooms).toBe(4);
    expect(day1Usage.daily[day1Usage.daily.length - 1].createdRooms).toBe(4);
    expect(day1Usage.daily[day1Usage.daily.length - 1].activeRooms).toBe(4);

    // Repeated rollups on Day 1 must be idempotent (no double-counting).
    const day1Rollup1 = await server.maintenance.recordDailyStatistics();
    const day1Rollup2 = await server.maintenance.recordDailyStatistics();
    expect(day1Rollup1.created_rooms).toBe(4);
    expect(day1Rollup1.daily_active_rooms).toBe(4);
    expect(day1Rollup1.deleted_created_rooms).toBe(2);
    expect(day1Rollup1.deleted_active_rooms).toBe(2);
    expect(day1Rollup1.removed_rooms).toBe(2);
    expect(day1Rollup2.created_rooms).toBe(4);
    expect(day1Rollup2.daily_active_rooms).toBe(4);
    expect(day1Rollup2.deleted_created_rooms).toBe(2);
    expect(day1Rollup2.deleted_active_rooms).toBe(2);
    expect(day1Rollup2.removed_rooms).toBe(2);

    // Day 2 (2026-08-02): Advance 25 hours so Day 1 rooms are outside the rolling 24h window.
    await manualClock.advanceBy(25 * 60 * 60 * 1000);

    // Make multiDayPersisted active on Day 2, leave dormantPersisted untouched from Day 1.
    await db.query(`UPDATE rooms SET updated_at = now() WHERE id = $1;`, [
      multiDayPersisted.id,
    ]);

    // Admin deletes both rooms on Day 2.
    expect(await server.rooms.adminDeleteRoom(multiDayPersisted.id)).toBe(true);
    expect(await server.rooms.adminDeleteRoom(dormantPersisted.id)).toBe(true);

    // Day 2 should count 0 created today, 1 active today (multiDayPersisted), 2 removed,
    // and 3 weekly/monthly active rooms (2 deleted on Day 1 + 1 deleted on Day 2).
    const day2Rollup = await server.maintenance.recordDailyStatistics();
    expect(day2Rollup.created_rooms).toBe(0);
    expect(day2Rollup.daily_active_rooms).toBe(1);
    expect(day2Rollup.weekly_active_rooms).toBe(3);
    expect(day2Rollup.monthly_active_rooms).toBe(3);
    expect(day2Rollup.deleted_created_rooms).toBe(0);
    expect(day2Rollup.deleted_active_rooms).toBe(1);
    expect(day2Rollup.removed_rooms).toBe(2);

    // Admin force-deleting a user who created a room on Day 2 preserves that room's Day 2 stats.
    const bobClient = world.createClient();
    await run(registerPlayer(bobClient, address, 'stats-bob', 'Bob'));
    const bobRoomResp = await run(
      bobClient.fetch(`${address}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Bob Temp Room',
          base_url: gameBaseUrl,
          persistence_mode: 'persisted',
        }),
      })
    );
    expect(bobRoomResp.status).toBe(200);
    const bobUserRes = await db.query<{ id: number }>(
      `SELECT id FROM users WHERE username = 'stats-bob';`
    );
    const aliceUserRes = await db.query<{ id: number }>(
      `SELECT id FROM users WHERE username = 'stats-alice';`
    );
    await db.query(
      `UPDATE users SET access_level = 'admin' WHERE id = $1;`,
      [aliceUserRes.rows[0].id]
    );
    const deleteUserResp = await run(
      aliceClient.fetch(
        `${address}/api/admin/users/${bobUserRes.rows[0].id}?force=true`,
        { method: 'DELETE' }
      )
    );
    expect(deleteUserResp.status).toBe(200);

    const day2AfterUserDelete = await server.maintenance.getUsageStatistics();
    expect(day2AfterUserDelete.current.totalRooms).toBe(0);
    expect(day2AfterUserDelete.current.createdRoomsLast24h).toBe(1);
    expect(day2AfterUserDelete.current.dailyActiveRooms).toBe(2);
    expect(day2AfterUserDelete.current.weeklyActiveRooms).toBe(4);
    expect(day2AfterUserDelete.daily.length).toBe(2);
    expect(day2AfterUserDelete.daily[0].createdRooms).toBe(4);
    expect(day2AfterUserDelete.daily[0].activeRooms).toBe(4);
    expect(day2AfterUserDelete.daily[1].createdRooms).toBe(1);
    expect(day2AfterUserDelete.daily[1].activeRooms).toBe(2);

    await server.close();
    await db.close();
  }, 15_000);

  test('Preserves active unverified/guest users on third-party games, honors inactiveSessionDays, and refreshes activity on long-lived WebSockets', async () => {
    const testClock = new MockClock({ autoAdvance: true });
    const db = new MockDB({
      clock: testClock,
      baseDate: new Date('2026-09-01T00:00:00.000Z'),
      setup: async (pg) => {
        await initializeDatabase(pg);
      },
    });
    await db.initialized;

    const world = new MockEnvironment(testClock);
    const serverClient = world.createClient({ address: 'activity-maint.test' });
    const transport = new MockTransport();
    const server = new Server({
      hostname: 'activity-maint.test',
      port: 8000,
      emailFrom: 'no-reply@activity-maint.test',
      safeNames: false,
      db,
      clock: testClock.api(),
      transport,
      createServer: serverClient.createServer,
      WebSocketServer: serverClient.WebSocketServer,
      bcryptSaltRounds: 4,
      wsHeartbeatIntervalMs: 0,
      defaultBaseUrlApproval: 'p2p_only',
      cleanupDelays: {
        unverifiedUserDays: 7,
        inactiveSessionDays: 30,
        inactiveUserDays: 365,
        inactiveRoomDays: 60,
        inactiveP2pRoomMinutes: 5,
      },
    });
    const address = await server.listen();

    try {
      // 1. Register an unverified user who will actively play on a third-party game site,
      //    plus an unverified user who stays dormant.
      const activeGuestClient = world.createClient();
      const dormantGuestClient = world.createClient();
      await registerPlayer(activeGuestClient, address, 'active-guest', 'ActGuest');
      await registerPlayer(
        dormantGuestClient,
        address,
        'dormant-guest',
        'DormGuest'
      );

      // Issue a third-party delegated game session token for active-guest.
      const gameBaseUrl = 'https://wormy.example.com';
      const redirectUri = `${gameBaseUrl}/cb`;
      const sdk = new LobbyClient({
        serverUrl: address,
        fetch: activeGuestClient.fetch.bind(activeGuestClient),
        WebSocket: activeGuestClient.WebSocket,
        RTCPeerConnection: activeGuestClient.RTCPeerConnection,
        clock: testClock.api(),
        wsKeepaliveIntervalMs: 0,
        autoStatsReporting: false,
      });
      const authReq = await sdk.buildAuthorizeUrl({
        redirectUri,
        scopes: ['profile', 'rooms'],
      });
      const params = new URL(
        authReq.url.replace('/#authorize?', '/authorize?')
      ).searchParams;
      const approveResp = await activeGuestClient.fetch(
        `${address}/api/auth/authorize`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            redirect_uri: redirectUri,
            scope: 'profile rooms',
            state: authReq.state,
            code_challenge: params.get('code_challenge'),
            code_challenge_method: 'S256',
          }),
        }
      );
      expect(approveResp.status).toBe(200);
      const { code } = (await approveResp.json()) as { code: string };
      const tokenRes = await sdk.exchangeAuthCode({
        code,
        redirectUri,
        codeVerifier: authReq.codeVerifier,
      });

      // Advance 5 days -> active-guest plays on third-party game site (delegated token only, no first-party cookie).
      const gameClient = world.createClient();
      await testClock.advanceBy(5 * DAY_MS);
      const roomsResp5 = await gameClient.fetch(`${address}/api/rooms`, {
        headers: { Authorization: `Bearer ${tokenRes.token}` },
      });
      expect(roomsResp5.status).toBe(200);

      // Advance 4 more days (Day 9 > 7d since created_at, but only 4d since active_at!).
      // Cleanup should delete dormant-guest (inactive 9d), NOT active-guest (inactive 4d).
      await testClock.advanceBy(4 * DAY_MS);
      const reportDay9 = await server.maintenance.runCleanup();
      expect(reportDay9.removedUnverifiedUsers).toBe(1);
      const remainingDay9 = await db.query<{ username: string }>(
        `SELECT username FROM users ORDER BY username;`
      );
      expect(remainingDay9.rows.map((r) => r.username)).toEqual(['active-guest']);

      // Verify sessions honor inactiveSessionDays (30d), NOT the old hardcoded 7d window:
      // active-guest's first-party cookie session was idle for 9 days (> 7d, < 30d) and still works!
      expect(
        (await activeGuestClient.fetch(`${address}/api/userinfo`)).status
      ).toBe(200);

      // Open a long-lived third-party WebSocket connection, then advance 5 days WITHOUT
      // reconnecting or making any HTTP requests, and send a WS ping over the open socket.
      const wsUrl = `${address.replace(/^http/, 'ws')}/ws?v=1&token=${encodeURIComponent(tokenRes.token)}`;
      const ws = new gameClient.WebSocket(wsUrl);
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener('message', (ev) => {
          const parsed = JSON.parse(String(ev.data)) as { type?: string };
          if (parsed.type === 'welcome') resolve();
        });
        ws.addEventListener('error', () => reject(new Error('WS error')));
      });

      const beforeWsAdvance = await db.query<{ active_at: Date }>(
        `SELECT active_at FROM users WHERE username = 'active-guest';`
      );
      await testClock.advanceBy(5 * DAY_MS);

      const pongReceived = new Promise<void>((resolve) => {
        ws.addEventListener('message', (ev) => {
          const parsed = JSON.parse(String(ev.data)) as { type?: string };
          if (parsed.type === 'pong') resolve();
        });
      });
      ws.send(
        JSON.stringify({
          v: 1,
          type: 'ping',
          id: 'p1',
          payload: { clientSendTime: Math.round(testClock.now()) },
        })
      );
      await pongReceived;
      await testClock.advanceBy(50);

      const afterWsPing = await db.query<{ active_at: Date }>(
        `SELECT active_at FROM users WHERE username = 'active-guest';`
      );
      expect(afterWsPing.rows[0].active_at.getTime()).toBeGreaterThan(
        beforeWsAdvance.rows[0].active_at.getTime()
      );

      // Advance 4 more days (Day 18; only 4d since WS ping) -> active-guest still survives cleanup!
      await testClock.advanceBy(4 * DAY_MS);
      const reportDay18 = await server.maintenance.runCleanup();
      expect(reportDay18.removedUnverifiedUsers).toBe(0);

      ws.close();

      // Advance 31 days idle -> delegated token now expires past inactiveSessionDays (30d).
      await testClock.advanceBy(31 * DAY_MS);
      const expiredResp = await gameClient.fetch(`${address}/api/rooms`, {
        headers: { Authorization: `Bearer ${tokenRes.token}` },
      });
      expect(expiredResp.status).toBe(401);
    } finally {
      await server.close();
      await db.close();
    }
  }, 15_000);

  test('Cleans up retired/revoked signing keys only once unreferenced by active sessions and room_events', async () => {
    const testClock = new MockClock({ autoAdvance: true });
    const db = new MockDB({
      clock: testClock,
      baseDate: new Date('2026-07-01T00:00:00.000Z'),
      setup: async (pg) => {
        await initializeDatabase(pg);
      },
    });
    await db.initialized;

    const world = new MockEnvironment(testClock);
    const serverClient = world.createClient({ address: 'key-clean.test' });
    const server = new Server({
      hostname: 'key-clean.test',
      port: 8000,
      emailFrom: 'no-reply@key-clean.test',
      safeNames: false,
      db,
      clock: testClock.api(),
      transport: new MockTransport(),
      createServer: serverClient.createServer,
      WebSocketServer: serverClient.WebSocketServer,
      bcryptSaltRounds: 4,
      wsHeartbeatIntervalMs: 0,
      defaultBaseUrlApproval: 'persisted',
      cleanupDelays: {
        unverifiedUserDays: 365,
        inactiveSessionDays: 30,
        inactiveUserDays: 365,
        inactiveRoomDays: 10,
        inactiveP2pRoomMinutes: 5,
      },
    });
    const address = await server.listen();

    try {
      const uiClient = world.createClient();
      const gameClient = world.createClient();
      await registerPlayer(
        uiClient,
        address,
        'keyclean-alice',
        'Alice',
        'keyclean-alice@example.com'
      );
      await db.query(
        `UPDATE users SET email = verification_email, verification_email = NULL WHERE username = 'keyclean-alice';`
      );
      const userId = (
        await db.query<{ id: number }>(
          `SELECT id FROM users WHERE username = 'keyclean-alice';`
        )
      ).rows[0].id;

      const baseUrl = 'https://keyclean-game.example';
      const issueGameSession = async () => {
        const authResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            redirect_uri: `${baseUrl}/cb`,
            base_url: baseUrl,
            scope: 'profile rooms',
          }),
        });
        expect(authResp.status).toBe(200);
        const { code } = (await authResp.json()) as { code: string };
        const kp = await generateSigningKeyPair();
        const tokResp = await gameClient.fetch(`${address}/api/auth/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code,
            redirect_uri: `${baseUrl}/cb`,
            algorithm: kp.algorithm,
            public_key_jwk: kp.publicKeyJwk,
          }),
        });
        expect(tokResp.status).toBe(200);
        return {
          auth: (await tokResp.json()) as AuthTokenResponse,
          kp,
        };
      };

      // Session 1: stays active.
      const activeSess = await issueGameSession();
      // Session 2: signs a persisted room_event, then logs out.
      const referencedSess = await issueGameSession();
      // Session 3: never signs any room_events, then logs out.
      const unusedSess = await issueGameSession();

      // Create a persisted room and commit an event referencing referencedSess's kid.
      const createRoomResp = await gameClient.fetch(`${address}/api/rooms`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${referencedSess.auth.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'Key Retention Room',
          visibility: 'public',
          persistence_mode: 'persisted',
        }),
      });
      expect(createRoomResp.status).toBe(200);
      const createdRoom = (await createRoomResp.json()) as {
        room: { id: number };
      };
      const env = await signEnvelope(
        userId,
        referencedSess.auth.key!.kid,
        { move: 'persisted' },
        referencedSess.kp.privateKey
      );
      await db.query(
        `INSERT INTO room_events (room_id, user_id, event_type, kid, event_data)
         VALUES ($1, $2, 'action', $3, $4::jsonb);`,
        [
          createdRoom.room.id,
          userId,
          referencedSess.auth.key!.kid,
          JSON.stringify({
            seq: 1,
            epoch: 1,
            kid: env.kid,
            payload: env.payload,
            signature: env.signature,
          }),
        ]
      );

      // Log out sessions 2 and 3 (both keys become retired + detached).
      for (const s of [referencedSess, unusedSess]) {
        const out = await gameClient.fetch(`${address}/api/logout`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${s.auth.token}`,
            'Content-Type': 'application/json',
          },
          body: '{}',
        });
        expect(out.status).toBe(200);
      }

      // Immediately (within 5-minute grace window): NO keys deleted yet.
      const reportNow = await server.maintenance.runCleanup();
      expect(reportNow.removedKeys).toBe(0);

      // Advance 6 minutes (past grace window): unusedSess's key IS deleted,
      // while activeSess's key and referencedSess's key are KEPT!
      await testClock.advanceBy(6 * 60 * 1000);
      const report6m = await server.maintenance.runCleanup();
      expect(report6m.removedKeys).toBe(1);
      const kids6m = (
        await db.query<{ kid: string }>(`SELECT kid FROM user_keys ORDER BY kid;`)
      ).rows.map((r) => r.kid);
      expect(kids6m).toContain(activeSess.auth.key!.kid);
      expect(kids6m).toContain(referencedSess.auth.key!.kid);
      expect(kids6m).not.toContain(unusedSess.auth.key!.kid);

      // Advance 11 days (> inactiveRoomDays=10, < inactiveSessionDays=30):
      // Room is deleted (cascading room_events), so referencedSess's key is now unreferenced and deleted!
      // activeSess's key is still attached to an active session and stays!
      await testClock.advanceBy(11 * DAY_MS);
      const report11d = await server.maintenance.runCleanup();
      expect(report11d.removedRooms).toBe(1);
      expect(report11d.removedKeys).toBe(1);
      const kids11d = (
        await db.query<{ kid: string }>(`SELECT kid FROM user_keys;`)
      ).rows.map((r) => r.kid);
      expect(kids11d).toEqual([activeSess.auth.key!.kid]);

      // Advance 31 more days (> inactiveSessionDays=30):
      // activeSess expires -> its key is retired on this run; 6 minutes later it's deleted!
      await testClock.advanceBy(31 * DAY_MS);
      const reportExpiredSess = await server.maintenance.runCleanup();
      expect(reportExpiredSess.removedSessions).toBeGreaterThanOrEqual(1);
      expect(reportExpiredSess.removedKeys).toBe(0);

      await testClock.advanceBy(6 * 60 * 1000);
      const reportFinal = await server.maintenance.runCleanup();
      expect(reportFinal.removedKeys).toBe(1);
      const kidsFinal = await db.query<{ kid: string }>(
        `SELECT kid FROM user_keys;`
      );
      expect(kidsFinal.rows.length).toBe(0);
    } finally {
      await server.close();
      await db.close();
    }
  }, 15_000);
});
