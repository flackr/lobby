import type { PGInterface } from './types.ts';

export interface VerificationEmail {
  email: string;
  verification_code: string;
  created_at: Date;
}

export interface Migration {
  version: number;
  description: string;
  up: (client: PGInterface) => Promise<void>;
}

const initialSchemaCommands = [
  // Verification emails that have been sent out.
  `CREATE TABLE verification_emails (
      email VARCHAR(255) PRIMARY KEY,
      verification_code TEXT NOT NULL,
      created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
  );`,
  `CREATE INDEX idx_verification_emails_created ON verification_emails (created_at);`,

  `CREATE TABLE safe_names (
      name TEXT PRIMARY KEY
  );`,

  // Users table.
  // * Guest users and users who have not yet verified have NULL email.
  // * On registration, verification_email is set, and email remains NULL until verified.
  `CREATE TABLE users (
      id SERIAL PRIMARY KEY,
      email VARCHAR(255) NULL,
      username VARCHAR(50) UNIQUE NOT NULL DEFAULT CONCAT('user-', currval('users_id_seq')::TEXT),
      hashed_password TEXT NULL,
      alias VARCHAR(50) NOT NULL,
      verification_email VARCHAR(255) NULL,
      created_ip_address INET NOT NULL,
      created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      active_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT check_username
      CHECK (
          NOT (username LIKE 'user-%')
          OR username = CONCAT('user-', id::TEXT)
      )
  );`,
  `CREATE UNIQUE INDEX unique_username ON users (username);`,
  `CREATE INDEX idx_users_email ON users (email);`,
  `CREATE INDEX idx_users_active_at ON users (active_at);`,

  // Sessions tracks associated users for each session cookie.
  `CREATE TABLE sessions (
      id SERIAL PRIMARY KEY,
      session_key TEXT UNIQUE NOT NULL,
      url TEXT NULL,
      user_id INTEGER,
      created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      active_ip_address INET NOT NULL,
      updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );`,
  `CREATE UNIQUE INDEX unique_session_key ON sessions (session_key);`,
  `CREATE INDEX idx_sessions_updated ON sessions (updated_at);`,
  `CREATE INDEX idx_sessions_user_id ON sessions (user_id);`,

  `CREATE TYPE VISIBILITY AS ENUM('public', 'friends', 'private');`,
  `CREATE TABLE rooms (
      id SERIAL PRIMARY KEY,
      code VARCHAR(100) NULL,
      creator_user_id INTEGER NOT NULL,
      url TEXT NOT NULL,
      base_url TEXT NULL,
      name VARCHAR(255) NOT NULL,
      description TEXT NULL,
      visibility VISIBILITY NOT NULL DEFAULT 'public',
      created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      FOREIGN KEY (creator_user_id) REFERENCES users(id) ON DELETE RESTRICT
  );`,
  `CREATE UNIQUE INDEX idx_rooms_code ON rooms (base_url, code);`,
  `CREATE INDEX idx_rooms_base_url ON rooms (base_url, updated_at);`,
  `CREATE INDEX idx_rooms_visibility ON rooms (base_url, visibility, updated_at);`,

  `CREATE TYPE EVENT_TYPE AS ENUM('joined', 'left', 'snapshot', 'action', 'message');`,
  `CREATE TABLE room_events (
      id BIGSERIAL PRIMARY KEY,
      room_id INTEGER NOT NULL,
      user_id INTEGER NULL,
      event_type EVENT_TYPE NOT NULL DEFAULT 'action',
      event_data JSONB NULL,      -- JSON data specific to the event
      event_timestamp TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), -- Timestamp of when event occurred (for ordering)
      created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE, -- If room is deleted, delete room events
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT -- Users with active room events cannot be deleted
  );`,
  `CREATE INDEX idx_room_events_event_type ON room_events (room_id, event_type, id);`,

  `CREATE TABLE room_users (
      room_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      joined_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      left_at TIMESTAMP WITH TIME ZONE NULL, -- NULL if user is currently in the room,
      alias VARCHAR(100) NOT NULL, -- Alias at time user joined the room
      PRIMARY KEY (room_id, user_id),
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
  );`,
  `CREATE INDEX idx_room_users_joined_at ON room_users (room_id, joined_at);`,
  `CREATE INDEX idx_room_users_left_at ON room_users (room_id, left_at);`,

  `CREATE TABLE daily_statistics (
      time TIMESTAMP WITH TIME ZONE PRIMARY KEY,
      total_users INTEGER NOT NULL,
      daily_active_users INTEGER NOT NULL,
      daily_active_rooms INTEGER NOT NULL,
      weekly_active_users INTEGER NOT NULL,
      weekly_active_rooms INTEGER NOT NULL,
      monthly_active_users INTEGER NOT NULL,
      monthly_active_rooms INTEGER NOT NULL,
      created_rooms INTEGER NOT NULL,
      removed_users INTEGER NOT NULL,
      removed_rooms INTEGER NOT NULL,
      verification_emails INTEGER NOT NULL,
      recovery_emails INTEGER NOT NULL,
      log TEXT NOT NULL
  );`,
];

export const migrations: Migration[] = [
  {
    version: 1,
    description: 'Initial schema creation',
    up: async (client: PGInterface) => {
      for (const sqlCommand of initialSchemaCommands) {
        await client.query(sqlCommand);
      }
    },
  },
  {
    version: 2,
    description: 'Add user_keys table for Web Crypto identities',
    up: async (client: PGInterface) => {
      await client.query(`
        CREATE TABLE user_keys (
            kid TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            algorithm VARCHAR(32) NOT NULL,
            public_key_jwk JSONB NOT NULL,
            encrypted_private_key TEXT NOT NULL,
            created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
            revoked_at TIMESTAMP WITH TIME ZONE NULL
        );
      `);
      await client.query(
        `CREATE INDEX idx_user_keys_user_id ON user_keys (user_id, created_at DESC);`
      );
    },
  },
  {
    version: 3,
    description: 'Add auth_codes table and scopes column on sessions',
    up: async (client: PGInterface) => {
      await client.query(`
        CREATE TABLE auth_codes (
            code TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            base_url TEXT NOT NULL,
            redirect_uri TEXT NOT NULL,
            scopes TEXT[] NOT NULL,
            code_challenge TEXT NULL,
            created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
            expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
            used_at TIMESTAMP WITH TIME ZONE NULL
        );
      `);
      await client.query(
        `CREATE INDEX idx_auth_codes_expires_at ON auth_codes (expires_at);`
      );
      await client.query(
        `CREATE INDEX idx_auth_codes_user_id ON auth_codes (user_id);`
      );
      await client.query(
        `ALTER TABLE sessions ADD COLUMN scopes TEXT[] NULL;`
      );
    },
  },
  {
    version: 4,
    description:
      'Add user_friends, base_url_policies, and room persistence/epoch columns',
    up: async (client: PGInterface) => {
      await client.query(`
        CREATE TABLE user_friends (
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            friend_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
            PRIMARY KEY (user_id, friend_user_id),
            CHECK (user_id <> friend_user_id)
        );
      `);
      await client.query(
        `CREATE INDEX idx_user_friends_friend_user_id ON user_friends (friend_user_id);`
      );
      await client.query(
        `CREATE TYPE APPROVAL_LEVEL AS ENUM('denied', 'p2p_only', 'persisted');`
      );
      await client.query(`
        CREATE TABLE base_url_policies (
            base_url TEXT PRIMARY KEY,
            approval_level APPROVAL_LEVEL NOT NULL,
            notes TEXT NULL,
            updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
        );
      `);
      await client.query(
        `CREATE TYPE PERSISTENCE_MODE AS ENUM('p2p_only', 'persisted');`
      );
      await client.query(
        `ALTER TABLE rooms ADD COLUMN persistence_mode PERSISTENCE_MODE NOT NULL DEFAULT 'p2p_only';`
      );
      await client.query(
        `ALTER TABLE rooms ADD COLUMN broadcaster_epoch INTEGER NOT NULL DEFAULT 0;`
      );
      await client.query(
        `ALTER TABLE rooms ADD COLUMN closed_at TIMESTAMP WITH TIME ZONE NULL;`
      );
    },
  },
  {
    version: 5,
    description: 'Add cumulative active play_time_ms column on rooms',
    up: async (client: PGInterface) => {
      await client.query(
        `ALTER TABLE rooms ADD COLUMN play_time_ms BIGINT NOT NULL DEFAULT 0;`
      );
    },
  },
  {
    version: 6,
    description: 'Add relayed value to APPROVAL_LEVEL enum',
    up: async (client: PGInterface) => {
      await client.query(
        `ALTER TYPE APPROVAL_LEVEL ADD VALUE IF NOT EXISTS 'relayed' AFTER 'p2p_only';`
      );
    },
  },
  {
    version: 7,
    description: 'Add access_level column on users for admin authorization',
    up: async (client: PGInterface) => {
      await client.query(
        `CREATE TYPE USER_ACCESS_LEVEL AS ENUM('user', 'admin');`
      );
      await client.query(
        `ALTER TABLE users ADD COLUMN access_level USER_ACCESS_LEVEL NOT NULL DEFAULT 'user';`
      );
    },
  },
  {
    version: 8,
    description: 'Add stored_events and stored_bytes columns on rooms with backfill',
    up: async (client: PGInterface) => {
      await client.query(
        `ALTER TABLE rooms ADD COLUMN stored_events INTEGER NOT NULL DEFAULT 0;`
      );
      await client.query(
        `ALTER TABLE rooms ADD COLUMN stored_bytes BIGINT NOT NULL DEFAULT 0;`
      );
      await client.query(`
        UPDATE rooms r
        SET stored_events = agg.event_count,
            stored_bytes = agg.byte_total
        FROM (
          SELECT room_id,
                 COUNT(*)::INTEGER AS event_count,
                 COALESCE(SUM(octet_length(event_data::text)), 0)::BIGINT AS byte_total
          FROM room_events
          GROUP BY room_id
        ) agg
        WHERE r.id = agg.room_id;
      `);
    },
  },
  {
    version: 9,
    description:
      'Add broadcaster_client_id column on rooms for server restart reconnect grace period',
    up: async (client: PGInterface) => {
      await client.query(
        `ALTER TABLE rooms ADD COLUMN broadcaster_client_id TEXT NULL;`
      );
    },
  },
  {
    version: 10,
    description: 'Add banned_at and ban_reason columns on users for admin moderation',
    up: async (client: PGInterface) => {
      await client.query(
        `ALTER TABLE users ADD COLUMN banned_at TIMESTAMP WITH TIME ZONE NULL;`
      );
      await client.query(
        `ALTER TABLE users ADD COLUMN ban_reason TEXT NULL;`
      );
    },
  },
  {
    version: 11,
    description:
      'Add deleted_created_rooms and deleted_active_rooms counters to daily_statistics',
    up: async (client: PGInterface) => {
      await client.query(
        `ALTER TABLE daily_statistics ADD COLUMN deleted_created_rooms INTEGER NOT NULL DEFAULT 0;`
      );
      await client.query(
        `ALTER TABLE daily_statistics ADD COLUMN deleted_active_rooms INTEGER NOT NULL DEFAULT 0;`
      );
    },
  },
  {
    version: 12,
    description:
      'Add per-subsystem TURN allow flags (turn_data, turn_audio, turn_video) to base_url_policies',
    up: async (client: PGInterface) => {
      await client.query(
        `ALTER TABLE base_url_policies ADD COLUMN turn_data BOOLEAN NULL;`
      );
      await client.query(
        `ALTER TABLE base_url_policies ADD COLUMN turn_audio BOOLEAN NULL;`
      );
      await client.query(
        `ALTER TABLE base_url_policies ADD COLUMN turn_video BOOLEAN NULL;`
      );
    },
  },
  {
    version: 13,
    description:
      'Client-generated per-session signing keys: scope user_keys to session_id/base_url, add retired_at, drop encrypted_private_key, and index room_events.kid',
    up: async (client: PGInterface) => {
      await client.query(
        `ALTER TABLE user_keys ADD COLUMN session_id INTEGER NULL REFERENCES sessions(id) ON DELETE SET NULL;`
      );
      await client.query(
        `ALTER TABLE user_keys ADD COLUMN base_url TEXT NULL;`
      );
      await client.query(
        `ALTER TABLE user_keys ADD COLUMN retired_at TIMESTAMP WITH TIME ZONE NULL;`
      );
      await client.query(`
        UPDATE user_keys
        SET retired_at = now()
        WHERE retired_at IS NULL AND revoked_at IS NULL AND session_id IS NULL;
      `);
      await client.query(
        `ALTER TABLE user_keys DROP COLUMN IF EXISTS encrypted_private_key;`
      );
      await client.query(
        `CREATE INDEX idx_user_keys_session_id ON user_keys (session_id) WHERE session_id IS NOT NULL;`
      );
      await client.query(
        `CREATE INDEX idx_user_keys_user_base_url ON user_keys (user_id, base_url, created_at DESC);`
      );
      await client.query(
        `ALTER TABLE room_events ADD COLUMN kid TEXT NULL;`
      );
      await client.query(`
        UPDATE room_events
        SET kid = event_data->>'kid'
        WHERE kid IS NULL AND event_data ? 'kid';
      `);
      await client.query(
        `CREATE INDEX idx_room_events_kid ON room_events (kid) WHERE kid IS NOT NULL;`
      );
    },
  },
  {
    version: 14,
    description:
      'Add signing_mode column on rooms for configurable per-message signing (all, ordered, none)',
    up: async (client: PGInterface) => {
      await client.query(
        `CREATE TYPE SIGNING_MODE AS ENUM('all', 'ordered', 'none');`
      );
      await client.query(
        `ALTER TABLE rooms ADD COLUMN signing_mode SIGNING_MODE NOT NULL DEFAULT 'all';`
      );
    },
  },
  {
    version: 15,
    description:
      'Add preferred_color and avatar JSONB columns on users for player appearance',
    up: async (client: PGInterface) => {
      await client.query(
        `ALTER TABLE users ADD COLUMN preferred_color VARCHAR(7) NULL;`
      );
      await client.query(
        `ALTER TABLE users ADD COLUMN avatar JSONB NULL;`
      );
    },
  },
];

export async function cleanupDatabase(client: PGInterface) {
  const sqlTables = [
    'verification_emails',
    'safe_names',
    'user_friends',
    'base_url_policies',
    'auth_codes',
    'user_keys',
    'users',
    'sessions',
    'rooms',
    'room_events',
    'room_users',
    'database_migrations',
    'daily_statistics',
  ];
  const sqlTypes = [
    'VISIBILITY',
    'EVENT_TYPE',
    'APPROVAL_LEVEL',
    'PERSISTENCE_MODE',
    'USER_ACCESS_LEVEL',
    'SIGNING_MODE',
  ];
  const sqlCommands = [
    ...sqlTables.map(
      (tableName) => `DROP TABLE IF EXISTS "${tableName}" CASCADE ;`
    ),
    ...sqlTypes.map((typeName) => `DROP TYPE IF EXISTS ${typeName} CASCADE ;`),
  ];
  for (const sqlCommand of sqlCommands) {
    await client.query(sqlCommand);
  }
}

export async function runMigrations(
  client: PGInterface,
  migrationList: Migration[] = migrations
): Promise<number[]> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS database_migrations (
        version_number INTEGER PRIMARY KEY,
        applied_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        description TEXT NULL
    );
  `);

  const appliedResult = await client.query<{ version_number: number }>(
    `SELECT version_number FROM database_migrations ORDER BY version_number ASC;`
  );
  const appliedVersions = new Set(
    appliedResult.rows.map((row) => row.version_number)
  );

  const sorted = [...migrationList].sort((a, b) => a.version - b.version);
  const newlyApplied: number[] = [];

  for (const migration of sorted) {
    if (appliedVersions.has(migration.version)) {
      continue;
    }
    await migration.up(client);
    await client.query(
      `INSERT INTO database_migrations (version_number, description) VALUES ($1, $2);`,
      [migration.version, migration.description]
    );
    newlyApplied.push(migration.version);
  }

  return newlyApplied;
}

export async function initializeDatabase(
  client: PGInterface
): Promise<number[]> {
  return runMigrations(client);
}

export class Database {
  #client: PGInterface;
  initialized: Promise<number[]>;

  constructor(client: PGInterface) {
    this.#client = client;
    this.initialized = initializeDatabase(this.#client);
  }
}
