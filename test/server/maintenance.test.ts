import { describe, expect, test } from '@jest/globals';

import { MockClock } from '../mock/clock.ts';
import { MockDB } from '../mock/db.ts';
import { MockEnvironment } from '../mock/environment.ts';
import { MockTransport } from '../mock/transport.ts';
import { initializeDatabase } from '../../src/server/db.ts';
import { Server } from '../../src/server/server.ts';
import { generateUserKeyPair } from '../../src/common/crypto.ts';
import type { DailyStatisticsRow } from '../../src/server/maintenance.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

async function registerPlayer(
  client: ReturnType<MockEnvironment['createClient']>,
  address: string,
  username: string,
  alias: string,
  email: string | null = null
) {
  const keys = await generateUserKeyPair();
  const formData = new FormData();
  formData.set('username', username);
  formData.set('password', 'supersecret');
  formData.set('alias', alias);
  if (email) {
    formData.set('email', email);
  }
  formData.set('algorithm', keys.algorithm);
  formData.set('publicKeyJwk', JSON.stringify(keys.publicKeyJwk));
  formData.set('privateKeyJwk', JSON.stringify(keys.privateKeyJwk));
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
      keyEncryptionSecret: 'maint-test-secret',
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
      keyEncryptionSecret: 'cron-test-secret',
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
});
