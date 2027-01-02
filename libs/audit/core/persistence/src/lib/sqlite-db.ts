import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient } from '@libsql/client';
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql';
import { Config, Context, Effect, Layer, Schedule } from 'effect';
import { QueryError } from './db';
import { schema } from './sqlite-schema';

const schemaVersion = 7;
const cronAuditTables = [
  `CREATE TABLE IF NOT EXISTS cron_audits (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL,
    template_id TEXT NOT NULL REFERENCES audit_templates(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    created_by TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'portal', client_id TEXT, client_name TEXT,
    interval_hours INTEGER NOT NULL, samples INTEGER NOT NULL, pause_after_failures INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'ACTIVE', pause_reason TEXT, consecutive_failures INTEGER NOT NULL DEFAULT 0,
    next_due_at INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
  'CREATE INDEX IF NOT EXISTS cron_audits_due_idx ON cron_audits(status, next_due_at)',
  'CREATE INDEX IF NOT EXISTS cron_audits_project_idx ON cron_audits(project_id, created_at, id)',
  `CREATE TABLE IF NOT EXISTS cron_audit_checks (
    id TEXT PRIMARY KEY NOT NULL,
    cron_audit_id TEXT NOT NULL REFERENCES cron_audits(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    template_id TEXT NOT NULL REFERENCES audit_templates(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    samples INTEGER NOT NULL, due_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'RUNNING',
    representative_run_id TEXT, lighthouse_version TEXT, chrome_version TEXT,
    started_at INTEGER NOT NULL, completed_at INTEGER)`,
  'CREATE UNIQUE INDEX IF NOT EXISTS cron_audit_checks_due_key ON cron_audit_checks(cron_audit_id, due_at)',
  "CREATE UNIQUE INDEX IF NOT EXISTS cron_audit_checks_running_key ON cron_audit_checks(cron_audit_id) WHERE status = 'RUNNING'",
  `CREATE TABLE IF NOT EXISTS cron_audit_metrics (
    check_id TEXT NOT NULL REFERENCES cron_audit_checks(id) ON DELETE CASCADE ON UPDATE CASCADE,
    step_index INTEGER NOT NULL, step_name TEXT NOT NULL, step_type TEXT NOT NULL, metric TEXT NOT NULL,
    median REAL NOT NULL, min REAL NOT NULL, max REAL NOT NULL, sample_count INTEGER NOT NULL,
    PRIMARY KEY (check_id, step_index, metric))`,
];
const cronSampleIndex =
  'CREATE UNIQUE INDEX IF NOT EXISTS audit_runs_cron_sample_key ON audit_runs(cron_check_id, sample_number)';
/** Statements that upgrade a database from the indexed version to the next one. */
const upgrades: Record<number, ReadonlyArray<string>> = {
  1: [
    'ALTER TABLE audit_runs ADD COLUMN project_id TEXT',
    'CREATE INDEX audit_runs_project_history_idx ON audit_runs(project_id, created_at, id)',
  ],
  2: [
    "ALTER TABLE audit_runs ADD COLUMN source TEXT NOT NULL DEFAULT 'portal' CHECK(source IN ('portal','mcp'))",
    'ALTER TABLE audit_runs ADD COLUMN client_id TEXT',
    'ALTER TABLE audit_runs ADD COLUMN client_name TEXT',
  ],
  3: [`ALTER TABLE audit_templates ADD COLUMN measurement_types TEXT NOT NULL DEFAULT '["lighthouse"]'`],
  // SQLite cannot drop NOT NULL from a column, so the table is rebuilt.
  4: [
    `CREATE TABLE user_flow_audit_results_next (
      result_id TEXT PRIMARY KEY NOT NULL REFERENCES audit_results(id) ON DELETE CASCADE ON UPDATE CASCADE,
      flow_result_record_key TEXT, report_html_record_key TEXT, results TEXT)`,
    `INSERT INTO user_flow_audit_results_next (result_id, flow_result_record_key, report_html_record_key)
      SELECT result_id, flow_result_record_key, report_html_record_key FROM user_flow_audit_results`,
    'DROP TABLE user_flow_audit_results',
    'ALTER TABLE user_flow_audit_results_next RENAME TO user_flow_audit_results',
  ],
  5: ['ALTER TABLE audit_runs ADD COLUMN created_by TEXT', 'ALTER TABLE audit_runs ADD COLUMN share_token TEXT'],
  6: [
    ...cronAuditTables,
    `ALTER TABLE audit_runs ADD COLUMN cron_check_id TEXT
      REFERENCES cron_audit_checks(id) ON DELETE RESTRICT ON UPDATE CASCADE`,
    'ALTER TABLE audit_runs ADD COLUMN sample_number INTEGER',
    cronSampleIndex,
  ],
};

export class SqliteDbClient extends Context.Service<
  SqliteDbClient,
  {
    readonly run: <A>(f: (db: LibSQLDatabase<typeof schema>) => A | Promise<A>) => Effect.Effect<A, QueryError>;
  }
>()('SqliteDbClient') {
  static live = Layer.effect(SqliteDbClient)(
    Effect.gen(function* () {
      const path = yield* Config.String('SQLITE_PATH').pipe(Config.withDefault('.data/app-speed.sqlite'));
      if (path.includes('://') || path.startsWith('file:')) {
        return yield* Effect.fail(new QueryError({ message: 'SQLITE_PATH must be a local filesystem path.' }));
      }
      const client = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: async () => {
            await mkdir(dirname(resolve(path)), { recursive: true });
            return createClient({ url: pathToFileURL(resolve(path)).href });
          },
          catch: (cause) => new QueryError({ message: 'Cannot open SQLite database', cause }),
        }),
        (client) => Effect.sync(() => client.close()),
      );
      yield* Effect.tryPromise({
        try: async () => {
          await client.execute('PRAGMA foreign_keys = ON');
          await client.execute('PRAGMA journal_mode = WAL');
          await client.execute('PRAGMA busy_timeout = 5000');
          const version = await client.execute('PRAGMA user_version');
          const currentVersion = Number(version.rows[0]?.['user_version'] ?? 0);
          if (currentVersion > schemaVersion) throw new Error(`Unsupported SQLite schema version ${currentVersion}`);
          if (currentVersion === schemaVersion) return;
          if (currentVersion >= 1) {
            const transaction = await client.transaction('write');
            try {
              // Another API/runner process may have upgraded while this connection waited for the lock.
              const version = await transaction.execute('PRAGMA user_version');
              for (let current = Number(version.rows[0]?.['user_version']); current < schemaVersion; current++) {
                for (const statement of upgrades[current] ?? []) await transaction.execute(statement);
              }
              await transaction.execute(`PRAGMA user_version = ${schemaVersion}`);
              await transaction.commit();
            } catch (cause) {
              await transaction.rollback();
              throw cause;
            } finally {
              transaction.close();
            }
            return;
          }
          await client.executeMultiple(`
          BEGIN IMMEDIATE;
          CREATE TABLE IF NOT EXISTS audit_templates (
            id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
            measurement_types TEXT NOT NULL DEFAULT '["lighthouse"]',
            created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
          CREATE TABLE IF NOT EXISTS audit_runs (
            id TEXT PRIMARY KEY NOT NULL, template_id TEXT NOT NULL REFERENCES audit_templates(id) ON UPDATE CASCADE,
            status TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK(status IN ('SCHEDULED','IN_PROGRESS','COMPLETE')),
            created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, started_at INTEGER, completed_at INTEGER,
            duration_ms INTEGER, project_id TEXT,
            source TEXT NOT NULL DEFAULT 'portal' CHECK(source IN ('portal','mcp')), client_id TEXT, client_name TEXT,
            created_by TEXT, share_token TEXT,
            cron_check_id TEXT REFERENCES cron_audit_checks(id) ON DELETE RESTRICT ON UPDATE CASCADE,
            sample_number INTEGER);
          CREATE INDEX IF NOT EXISTS audit_runs_project_history_idx ON audit_runs(project_id, created_at, id);
          CREATE INDEX IF NOT EXISTS audit_runs_scheduled_queue_idx ON audit_runs(status, created_at, id);
          CREATE TABLE IF NOT EXISTS audit_results (
            id TEXT PRIMARY KEY NOT NULL, run_id TEXT NOT NULL UNIQUE REFERENCES audit_runs(id) ON UPDATE CASCADE,
            status TEXT NOT NULL CHECK(status IN ('SUCCESS','FAILURE')), error TEXT, created_at INTEGER NOT NULL);
          CREATE TABLE IF NOT EXISTS user_flow_audit_templates (
            template_id TEXT PRIMARY KEY NOT NULL REFERENCES audit_templates(id) ON DELETE CASCADE ON UPDATE CASCADE,
            definition TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS user_flow_audit_results (
            result_id TEXT PRIMARY KEY NOT NULL REFERENCES audit_results(id) ON DELETE CASCADE ON UPDATE CASCADE,
            flow_result_record_key TEXT, report_html_record_key TEXT, results TEXT);
          CREATE TABLE IF NOT EXISTS records (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
          ${[...cronAuditTables, cronSampleIndex].join(';\n')};
          PRAGMA user_version = ${schemaVersion};
          COMMIT;
        `);
        },
        catch: (cause) => new QueryError({ message: 'Cannot initialize SQLite schema', cause }),
      });
      const db = drizzle(client, { schema });
      return {
        run: <A>(f: (db: LibSQLDatabase<typeof schema>) => A | Promise<A>) =>
          Effect.tryPromise({
            try: () => Promise.resolve(f(db)),
            catch: (cause) => new QueryError({ message: 'SQLite operation failed', cause }),
          }).pipe(
            Effect.retry({
              times: 8,
              schedule: Schedule.exponential('10 millis'),
              while: (error) => isBusy(error.cause),
            }),
          ),
      };
    }),
  );
}

// libsql may replace its connection after transactions, resetting busy_timeout.
// Retry the entire operation so failed write transactions are rolled back first.
const isBusy = (cause: unknown): boolean => {
  if (typeof cause !== 'object' || cause === null) return false;
  if ('code' in cause && (cause.code === 'SQLITE_BUSY' || cause.code === 'SQLITE_LOCKED')) return true;
  return 'cause' in cause && isBusy(cause.cause);
};
