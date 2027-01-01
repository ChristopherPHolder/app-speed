import { createClient } from '@libsql/client';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { ConfigProvider, Effect } from 'effect';
import { describe, expect, it } from 'vitest';
import { SqliteDbClient } from './sqlite-db';

const resultsBeforeTraces = `CREATE TABLE audit_results(id TEXT PRIMARY KEY);
  CREATE TABLE user_flow_audit_results(result_id TEXT PRIMARY KEY NOT NULL REFERENCES audit_results(id),
    flow_result_record_key TEXT NOT NULL, report_html_record_key TEXT NOT NULL);`;

const providePath = (path: string) => ConfigProvider.fromUnknown({ SQLITE_PATH: path });

describe('SQLite database boundaries', () => {
  it('rejects newer database formats without resetting their version', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'sqlite-version-'));
    const path = join(directory, 'audit.sqlite');
    const client = createClient({ url: `file:${path}` });
    try {
      await client.execute('PRAGMA user_version = 7');
      const exit = await Effect.runPromiseExit(
        Effect.scoped(
          Effect.gen(function* () {
            yield* SqliteDbClient;
          }),
        ).pipe(
          Effect.provide(SqliteDbClient.live),
          Effect.provideService(ConfigProvider.ConfigProvider, providePath(path)),
        ),
      );
      expect(exit._tag).toBe('Failure');
      expect((await client.execute('PRAGMA user_version')).rows[0]?.['user_version']).toBe(7);
    } finally {
      client.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('upgrades version-one history without assigning its public runs to a project', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'sqlite-upgrade-'));
    const path = join(directory, 'audit.sqlite');
    const client = createClient({ url: `file:${path}` });
    try {
      await client.executeMultiple(`${resultsBeforeTraces}
        CREATE TABLE audit_templates(id TEXT PRIMARY KEY);
        INSERT INTO audit_templates VALUES ('existing-template');
        CREATE TABLE audit_runs(id TEXT PRIMARY KEY,created_at INTEGER);
        INSERT INTO audit_runs VALUES ('existing-public',1); PRAGMA user_version=1;`);
      await Effect.runPromise(
        Effect.gen(function* () {
          const db = yield* SqliteDbClient;
          expect(
            yield* db.run((current) =>
              current.all(
                sql`SELECT id,project_id,created_by,share_token,source,client_id,client_name FROM audit_runs`,
              ),
            ),
          ).toEqual([
            {
              id: 'existing-public',
              project_id: null,
              created_by: null,
              share_token: null,
              source: 'portal',
              client_id: null,
              client_name: null,
            },
          ]);
          expect(yield* db.run((current) => current.all(sql`SELECT measurement_types FROM audit_templates`))).toEqual([
            { measurement_types: '["lighthouse"]' },
          ]);
        }).pipe(
          Effect.provide(SqliteDbClient.live),
          Effect.provideService(ConfigProvider.ConfigProvider, providePath(path)),
        ),
      );
      expect((await client.execute('PRAGMA user_version')).rows[0]?.['user_version']).toBe(6);
    } finally {
      client.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('upgrades version-two history to portal-sourced runs and rejects unknown sources', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'sqlite-upgrade-source-'));
    const path = join(directory, 'audit.sqlite');
    const client = createClient({ url: `file:${path}` });
    try {
      await client.executeMultiple(`${resultsBeforeTraces}
        CREATE TABLE audit_templates(id TEXT PRIMARY KEY);
        CREATE TABLE audit_runs(id TEXT PRIMARY KEY,created_at INTEGER,project_id TEXT);
        INSERT INTO audit_runs VALUES ('existing-project','1','project'); PRAGMA user_version=2;`);
      await Effect.runPromise(
        Effect.gen(function* () {
          const db = yield* SqliteDbClient;
          expect(yield* db.run((current) => current.all(sql`SELECT id,project_id,source FROM audit_runs`))).toEqual([
            { id: 'existing-project', project_id: 'project', source: 'portal' },
          ]);
          const invalid = yield* Effect.exit(
            db.run((current) => current.run(sql`INSERT INTO audit_runs (id, source) VALUES ('invalid', 'email')`)),
          );
          expect(invalid._tag).toBe('Failure');
        }).pipe(
          Effect.provide(SqliteDbClient.live),
          Effect.provideService(ConfigProvider.ConfigProvider, providePath(path)),
        ),
      );
      expect((await client.execute('PRAGMA user_version')).rows[0]?.['user_version']).toBe(6);
    } finally {
      client.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('keeps Lighthouse results and accepts results without one when upgrading from version four', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'sqlite-upgrade-results-'));
    const path = join(directory, 'audit.sqlite');
    const client = createClient({ url: `file:${path}` });
    try {
      await client.executeMultiple(`${resultsBeforeTraces}
        CREATE TABLE audit_runs(id TEXT PRIMARY KEY);
        INSERT INTO audit_results VALUES ('existing'), ('trace');
        INSERT INTO user_flow_audit_results VALUES ('existing', 'flow', 'report'); PRAGMA user_version=4;`);
      await Effect.runPromise(
        Effect.gen(function* () {
          const db = yield* SqliteDbClient;
          yield* db.run((current) =>
            current.run(sql`INSERT INTO user_flow_audit_results (result_id, results) VALUES ('trace', '[]')`),
          );
          expect(
            yield* db.run((current) => current.all(sql`SELECT * FROM user_flow_audit_results ORDER BY result_id`)),
          ).toEqual([
            { result_id: 'existing', flow_result_record_key: 'flow', report_html_record_key: 'report', results: null },
            { result_id: 'trace', flow_result_record_key: null, report_html_record_key: null, results: '[]' },
          ]);
        }).pipe(
          Effect.provide(SqliteDbClient.live),
          Effect.provideService(ConfigProvider.ConfigProvider, providePath(path)),
        ),
      );
    } finally {
      client.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('enforces foreign keys and rolls back incomplete transactions', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'sqlite-constraints-'));
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const db = yield* SqliteDbClient;
          const invalid = yield* Effect.exit(
            db.run((client) =>
              client.run(sql`
          INSERT INTO audit_runs (id, template_id, created_at, updated_at) VALUES ('invalid', 'missing', 1, 1)`),
            ),
          );
          expect(invalid._tag).toBe('Failure');
          const rolledBack = yield* Effect.exit(
            db.run((client) =>
              client.transaction(async (tx) => {
                await tx.run(sql`INSERT INTO records (key, value) VALUES ('rollback', 'temporary')`);
                await tx.run(sql`INSERT INTO records (key, value) VALUES ('rollback', 'duplicate')`);
              }),
            ),
          );
          expect(rolledBack._tag).toBe('Failure');
          expect(yield* db.run((client) => client.all(sql`SELECT * FROM records WHERE key='rollback'`))).toEqual([]);
        }).pipe(
          Effect.provide(SqliteDbClient.live),
          Effect.provideService(ConfigProvider.ConfigProvider, providePath(join(directory, 'audit.sqlite'))),
        ),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
