import type { QueryOptions } from '@electric-sql/pglite';

export interface PGQueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount?: number | null;
  affectedRows?: number;
}

/**
 * Normalizes affected row counts across real node-postgres (`rowCount`)
 * and in-memory PGlite (`affectedRows`).
 */
export function getRowCount<T>(result: PGQueryResult<T>): number {
  return result.rowCount ?? result.affectedRows ?? result.rows.length;
}

// Common interface between official pg Pool/PoolClient and PGlite used for testing.
export type PGInterface = {
  query<T = Record<string, unknown>>(
    query: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    params?: any[],
    options?: QueryOptions
  ): Promise<PGQueryResult<T>>;
};
