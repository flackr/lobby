import pg from 'pg';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';

import type { PGInterface } from './types.ts';
import { RoomsHandler } from './rooms.ts';
import {
  VALID_APPROVAL_LEVELS,
  type ApprovalLevel,
} from '../common/types.ts';

const { Pool } = pg;

export interface PolicyIO {
  log: (msg: string) => void;
  error: (msg: string) => void;
}

export function normalizePolicyBaseUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const stripped = parsed.pathname.replace(/\/index\.html?$/i, '/');
    const pathname =
      stripped === '/'
        ? '/'
        : stripped.endsWith('/')
          ? stripped.slice(0, -1)
          : stripped;
    return pathname === '/' ? parsed.origin : `${parsed.origin}${pathname}`;
  } catch {
    return null;
  }
}

export function printPolicyUsage(io: PolicyIO): void {
  io.log(
    [
      'Usage:',
      '  npm run policy -- list',
      '  npm run policy -- get <base_url>',
      '  npm run policy -- set <base_url> <denied|p2p_only|relayed|persisted> [notes...]',
      '  npm run policy -- remove <base_url>',
    ].join('\n')
  );
}

export async function runPolicyCommand(
  db: PGInterface,
  args: string[],
  options: {
    defaultApproval?: ApprovalLevel;
    io?: PolicyIO;
  } = {}
): Promise<number> {
  const io: PolicyIO = options.io ?? {
    log: (msg) => console.log(msg),
    error: (msg) => console.error(msg),
  };
  const defaultApproval: ApprovalLevel =
    options.defaultApproval ?? 'relayed';
  const rooms = new RoomsHandler({
    db,
    defaultBaseUrlApproval: defaultApproval,
  });

  const [command, ...rest] = args;

  if (!command || command === 'help' || command === '--help' || command === '-h') {
    printPolicyUsage(io);
    return command ? 0 : 1;
  }

  if (command === 'list') {
    const result = await db.query<{
      base_url: string;
      approval_level: ApprovalLevel;
      notes: string | null;
      updated_at: Date;
    }>(
      `SELECT base_url, approval_level, notes, updated_at
       FROM base_url_policies
       ORDER BY base_url ASC;`
    );
    io.log(`Default approval level: ${defaultApproval}`);
    if (result.rows.length === 0) {
      io.log('No explicit base_url policies configured.');
      return 0;
    }
    for (const row of result.rows) {
      const notesSuffix = row.notes ? `  # ${row.notes}` : '';
      io.log(`${row.base_url}\t${row.approval_level}${notesSuffix}`);
    }
    return 0;
  }

  if (command === 'get') {
    const rawUrl = rest[0];
    if (!rawUrl) {
      io.error('Missing <base_url>');
      printPolicyUsage(io);
      return 1;
    }
    const baseUrl = normalizePolicyBaseUrl(rawUrl);
    if (!baseUrl) {
      io.error(`Invalid base_url (must be http:// or https://): ${rawUrl}`);
      return 1;
    }
    const explicitRes = await db.query<{
      approval_level: ApprovalLevel;
      notes: string | null;
    }>(
      `SELECT approval_level, notes FROM base_url_policies WHERE base_url = $1;`,
      [baseUrl]
    );
    if (explicitRes.rows.length > 0) {
      const row = explicitRes.rows[0];
      const notesSuffix = row.notes ? ` (${row.notes})` : '';
      io.log(`${baseUrl}: ${row.approval_level} [explicit]${notesSuffix}`);
    } else {
      io.log(`${baseUrl}: ${defaultApproval} [default]`);
    }
    return 0;
  }

  if (command === 'set') {
    const [rawUrl, level, ...noteParts] = rest;
    if (!rawUrl || !level) {
      io.error('Missing <base_url> or <approval_level>');
      printPolicyUsage(io);
      return 1;
    }
    const baseUrl = normalizePolicyBaseUrl(rawUrl);
    if (!baseUrl) {
      io.error(`Invalid base_url (must be http:// or https://): ${rawUrl}`);
      return 1;
    }
    if (!VALID_APPROVAL_LEVELS.includes(level as ApprovalLevel)) {
      io.error(
        `Invalid approval level "${level}". Expected one of: ${VALID_APPROVAL_LEVELS.join(', ')}`
      );
      return 1;
    }
    const notes = noteParts.length > 0 ? noteParts.join(' ') : null;
    await rooms.setBaseUrlPolicy(baseUrl, level as ApprovalLevel, notes);
    io.log(`Set policy for ${baseUrl} -> ${level}`);
    return 0;
  }

  if (command === 'remove' || command === 'delete') {
    const rawUrl = rest[0];
    if (!rawUrl) {
      io.error('Missing <base_url>');
      printPolicyUsage(io);
      return 1;
    }
    const baseUrl = normalizePolicyBaseUrl(rawUrl);
    if (!baseUrl) {
      io.error(`Invalid base_url (must be http:// or https://): ${rawUrl}`);
      return 1;
    }
    const deleted = await db.query<{ base_url: string }>(
      `DELETE FROM base_url_policies WHERE base_url = $1 RETURNING base_url;`,
      [baseUrl]
    );
    if (deleted.rows.length === 0) {
      io.error(`No explicit policy found for ${baseUrl}`);
      return 1;
    }
    io.log(
      `Removed explicit policy for ${baseUrl} (now uses default: ${defaultApproval})`
    );
    return 0;
  }

  io.error(`Unknown command: ${command}`);
  printPolicyUsage(io);
  return 1;
}

async function main() {
  const args = process.argv.slice(2);
  const first = args[0];
  if (!first || first === 'help' || first === '--help' || first === '-h') {
    printPolicyUsage({
      log: (msg) => console.log(msg),
      error: (msg) => console.error(msg),
    });
    process.exitCode = first ? 0 : 1;
    return;
  }

  const dbConfig: Record<string, string | number | undefined> = {
    host: process.env.DB_HOST,
    user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: process.env.DB_PORT ? parseInt(process.env.DB_PORT, 10) : 5432,
  };
  for (const key in dbConfig) {
    if (dbConfig[key] === undefined) {
      throw new Error('Missing database config var ' + key);
    }
  }

  const envApproval = process.env.DEFAULT_BASE_URL_APPROVAL as
    | ApprovalLevel
    | undefined;
  const defaultApproval: ApprovalLevel =
    envApproval && VALID_APPROVAL_LEVELS.includes(envApproval)
      ? envApproval
      : 'relayed';

  const pool = new Pool(dbConfig);
  try {
    const exitCode = await runPolicyCommand(pool, args, {
      defaultApproval,
    });
    process.exitCode = exitCode;
  } finally {
    await pool.end();
  }
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  main().catch((err) => {
    console.error('Policy command failed:', err);
    process.exit(1);
  });
}
