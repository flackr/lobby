import pg from 'pg';
import 'dotenv/config';

import { initializeDatabase } from './db.ts';

const { Pool } = pg;

const dbConfig = {
  host: process.env.DB_HOST,
  user: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  port: process.env.DB_PORT ? parseInt(process.env.DB_PORT, 10) : 5432,
};

async function main() {
  for (const key in dbConfig) {
    if (dbConfig[key] === undefined) {
      throw new Error('Missing database config var ' + key);
    }
  }

  const pool = new Pool(dbConfig);
  try {
    const applied = await initializeDatabase(pool);
    if (applied.length === 0) {
      console.log('Database is already up to date.');
    } else {
      console.log(`Applied migrations: ${applied.join(', ')}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Database initialization failed:', err);
  process.exit(1);
});
