import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Logger } from '../logger.js';
import type { DbPool } from './pool.js';

/**
 * Minimal forward-only SQL migration runner.
 *
 * - Files: `migrations/NNNN_snake_case_name.sql`, applied in version order.
 * - Each file runs in its own transaction, together with its bookkeeping row.
 * - A PostgreSQL advisory lock serialises concurrent runners (several replicas starting at once).
 * - Applied files are checksummed. Editing an applied migration is an error, not a silent drift.
 * - A new file whose version is lower than one already applied (for example after a bad merge)
 *   is an error.
 */

const FILENAME_PATTERN = /^(\d{4})_([a-z0-9]+(?:_[a-z0-9]+)*)\.sql$/;
/** Arbitrary but fixed key for pg_advisory_lock. */
const ADVISORY_LOCK_KEY = 7_340_001;

export interface MigrationFile {
  version: string;
  name: string;
  filename: string;
  sql: string;
  checksum: string;
}

export interface AppliedMigration {
  version: string;
  checksum: string;
}

export class MigrationError extends Error {
  override readonly name = 'MigrationError';
}

export function parseMigrationFilename(filename: string): { version: string; name: string } | null {
  const match = FILENAME_PATTERN.exec(filename);
  if (!match?.[1] || !match[2]) return null;
  return { version: match[1], name: match[2] };
}

/** sha256 of the file with line endings normalised, so a CRLF checkout does not look like an edit. */
export function checksumSql(sql: string): string {
  return createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');
}

export async function loadMigrations(dir: string): Promise<MigrationFile[]> {
  const entries = await readdir(dir);
  const files: MigrationFile[] = [];
  const seenVersions = new Set<string>();

  for (const filename of entries.filter((entry) => entry.endsWith('.sql')).sort()) {
    const parsed = parseMigrationFilename(filename);
    if (!parsed) {
      throw new MigrationError(`Invalid migration filename "${filename}". Expected NNNN_snake_case_name.sql`);
    }
    if (seenVersions.has(parsed.version)) {
      throw new MigrationError(`Duplicate migration version ${parsed.version} ("${filename}")`);
    }
    seenVersions.add(parsed.version);
    const sql = await readFile(path.join(dir, filename), 'utf8');
    files.push({ ...parsed, filename, sql, checksum: checksumSql(sql) });
  }
  return files;
}

/** Pure: decides which files to apply, or throws if the history is inconsistent. */
export function planMigrations(files: readonly MigrationFile[], applied: readonly AppliedMigration[]): MigrationFile[] {
  const fileByVersion = new Map(files.map((file) => [file.version, file]));

  for (const record of applied) {
    const file = fileByVersion.get(record.version);
    if (!file) {
      throw new MigrationError(`Migration ${record.version} is recorded as applied but its file is missing`);
    }
    if (file.checksum !== record.checksum) {
      throw new MigrationError(
        `Migration ${file.filename} was modified after being applied. Add a new migration instead of editing it.`,
      );
    }
  }

  const appliedVersions = new Set(applied.map((record) => record.version));
  const latestApplied = applied.reduce<string | null>(
    (max, record) => (max === null || record.version > max ? record.version : max),
    null,
  );
  const pending = files.filter((file) => !appliedVersions.has(file.version));

  for (const file of pending) {
    if (latestApplied !== null && file.version < latestApplied) {
      throw new MigrationError(
        `Migration ${file.filename} is older than already-applied ${latestApplied}. Renumber it after ${latestApplied}.`,
      );
    }
  }
  return pending;
}

export interface RunMigrationsOptions {
  dir: string;
  logger?: Logger;
}

/** Applies pending migrations. Returns the filenames that were applied in this run. */
export async function runMigrations(pool: DbPool, options: RunMigrationsOptions): Promise<string[]> {
  const files = await loadMigrations(options.dir);
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_KEY]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version      text        PRIMARY KEY,
        name         text        NOT NULL,
        checksum     text        NOT NULL,
        execution_ms integer     NOT NULL,
        applied_at   timestamptz NOT NULL DEFAULT now()
      )
    `);

    const { rows: applied } = await client.query<AppliedMigration>(
      'SELECT version, checksum FROM public.schema_migrations ORDER BY version',
    );
    const pending = planMigrations(files, applied);

    for (const file of pending) {
      const startedAt = performance.now();
      try {
        await client.query('BEGIN');
        await client.query(file.sql);
        await client.query(
          'INSERT INTO public.schema_migrations (version, name, checksum, execution_ms) VALUES ($1, $2, $3, $4)',
          [file.version, file.name, file.checksum, Math.round(performance.now() - startedAt)],
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new MigrationError(`Migration ${file.filename} failed: ${(err as Error).message}`, { cause: err });
      }
      options.logger?.info({ migration: file.filename }, 'migration applied');
    }
    return pending.map((file) => file.filename);
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]).catch(() => undefined);
    client.release();
  }
}
