import { describe, expect, test } from '@jest/globals';
import { PGlite } from '@electric-sql/pglite';

import {
  cleanupDatabase,
  initializeDatabase,
  migrations,
  runMigrations,
} from '../../src/server/db.ts';
import { MockDB } from './db.ts';
import { MockClock } from './clock.ts';

describe('database', () => {
  test('Overrides now() function correctly', async () => {
    const clock = new MockClock();
    const db = new MockDB({clock});
    const results1 = await db.query<{ now: string }>(`SELECT now();`);
    const time1 = new Date(results1.rows[0].now);

    // Create a table with automatic timestamp to verify time is consistent.
    await db.query(`CREATE TABLE test_times (id SERIAL PRIMARY KEY, created_at TIMESTAMP WITH TIME ZONE DEFAULT now());`);
    const insertResults = await db.query<{ id: number }>(`INSERT INTO test_times DEFAULT VALUES RETURNING id;`);
    const rowId = insertResults.rows[0].id;
    const timeResults = await db.query<{ created_at: string }>(`SELECT created_at FROM test_times WHERE id = $1;`, [rowId]);
    const createdAt = new Date(timeResults.rows[0].created_at);
    expect(createdAt.getTime()).toEqual(time1.getTime());

    // Advance the clock by 5 minutes.
    await clock.advanceBy(5 * 60 * 1000);
    const results2 = await db.query<{ now: string }>(`SELECT now();`);
    const time2 = new Date(results2.rows[0].now);
    expect(time2.getTime() - time1.getTime()).toEqual(5 * 60 * 1000);

    // Insert another row and verify the timestamp.
    const insertResults2 = await db.query<{ id: number }>(`INSERT INTO test_times DEFAULT VALUES RETURNING id;`);
    const rowId2 = insertResults2.rows[0].id;
    const timeResults2 = await db.query<{ created_at: string }>(`SELECT created_at FROM test_times WHERE id = $1;`, [rowId2]);
    const createdAt2 = new Date(timeResults2.rows[0].created_at);
    expect(createdAt2.getTime()).toEqual(time2.getTime());
    await db.close();
  });

  test('Initializes the database and cleans it up correctly', async () => {
    const db = new PGlite();
    interface IName {
      name: string;
    }
    interface IId {
      oid: number;
    }
    const owner = (await db.query<IName>(`SELECT user AS name FROM user;`))
      .rows[0].name;
    const oid = (
      await db.query<IId>(`SELECT oid FROM pg_authid WHERE rolname = $1;`, [
        owner,
      ])
    ).rows[0].oid;
    const tableQuery = `SELECT tablename AS name FROM pg_catalog.pg_tables WHERE schemaname = 'public';`;
    const typeQuery = `SELECT typname as name FROM pg_catalog.pg_type WHERE typowner = $1;`;
    let tables = (await db.query<IName>(tableQuery)).rows.map(
      (row) => row.name
    );
    const originalTypes = new Set(
      (await db.query<IName>(typeQuery, [oid])).rows.map((row) => row.name)
    );
    // No tables or types initially
    expect(tables.length).toEqual(0);

    // This is a destructive test, so use a separate db instance.
    await initializeDatabase(db);
    tables = (await db.query<IName>(tableQuery)).rows.map((row) => row.name);
    // Initializing the data should have created some tables.
    expect(tables.length).toBeGreaterThan(0);

    await cleanupDatabase(db);
    tables = (await db.query<IName>(tableQuery)).rows.map((row) => row.name);
    // Initializing the data should have created some tables.
    expect(tables).toEqual([]);
    const newTypes = (await db.query<IName>(typeQuery, [oid])).rows
      .map((row) => row.name)
      .filter((name) => !originalTypes.has(name));
    expect(newTypes).toEqual([]);
    await db.close();
  });

  test('Runs migrations idempotently and applies incremental versions in order', async () => {
    const clock = new MockClock();
    const db = new MockDB({ clock });

    const expectedBaseVersions = migrations.map((m) => m.version);
    const firstRun = await initializeDatabase(db);
    expect(firstRun).toEqual(expectedBaseVersions);

    // Running initializeDatabase again should be a no-op.
    const secondRun = await initializeDatabase(db);
    expect(secondRun).toEqual([]);

    // Incremental migration applies only pending versions in ascending order.
    const appliedOrder: number[] = [];
    const customMigrations = [
      {
        version: 101,
        description: 'Add second test table',
        up: async (client) => {
          appliedOrder.push(101);
          await client.query(`CREATE TABLE migration_test_101 (id INTEGER);`);
        },
      },
      {
        version: 100,
        description: 'Add first test table',
        up: async (client) => {
          appliedOrder.push(100);
          await client.query(`CREATE TABLE migration_test_100 (id INTEGER);`);
        },
      },
    ];
    const incrementalRun = await runMigrations(db, customMigrations);
    expect(incrementalRun).toEqual([100, 101]);
    expect(appliedOrder).toEqual([100, 101]);

    // Re-running custom migrations is also idempotent.
    expect(await runMigrations(db, customMigrations)).toEqual([]);

    const rows = await db.query<{ version_number: number }>(
      `SELECT version_number FROM database_migrations ORDER BY version_number ASC;`
    );
    expect(rows.rows.map((r) => r.version_number)).toEqual([
      ...expectedBaseVersions,
      100,
      101,
    ]);

    await db.close();
  });

  test('Migration v8 backfills stored_events and stored_bytes from existing room_events', async () => {
    const clock = new MockClock();
    const db = new MockDB({ clock });

    // Apply migrations 1..7 first.
    await runMigrations(
      db,
      migrations.filter((m) => m.version <= 7)
    );

    const userRes = await db.query<{ id: number }>(
      `INSERT INTO users (username, alias, created_ip_address)
       VALUES ('mig-user', 'alice', '127.0.0.1')
       RETURNING id;`
    );
    const userId = userRes.rows[0].id;
    const roomRes = await db.query<{ id: number }>(
      `INSERT INTO rooms (creator_user_id, url, base_url, name, persistence_mode)
       VALUES ($1, 'https://mig.example/game', 'https://mig.example', 'Backfill Room', 'persisted')
       RETURNING id;`,
      [userId]
    );
    const roomId = roomRes.rows[0].id;
    await db.query(
      `INSERT INTO room_events (room_id, user_id, event_type, event_data)
       VALUES ($1, $2, 'action', '{"seq":1,"payload":"hello"}'::jsonb),
              ($1, $2, 'action', '{"seq":2,"payload":"world-longer"}'::jsonb);`,
      [roomId, userId]
    );
    const expectedRes = await db.query<{ bytes: string }>(
      `SELECT SUM(octet_length(event_data::text))::BIGINT AS bytes
       FROM room_events WHERE room_id = $1;`,
      [roomId]
    );

    // Now apply migration v8 and verify backfill accuracy.
    const applied = await runMigrations(
      db,
      migrations.filter((m) => m.version <= 8)
    );
    expect(applied).toEqual([8]);

    const roomAfter = await db.query<{
      stored_events: number;
      stored_bytes: string | number;
    }>(
      `SELECT stored_events, stored_bytes FROM rooms WHERE id = $1;`,
      [roomId]
    );
    expect(roomAfter.rows[0].stored_events).toBe(2);
    expect(Number(roomAfter.rows[0].stored_bytes)).toBe(
      Number(expectedRes.rows[0].bytes)
    );

    await db.close();
  });
});
