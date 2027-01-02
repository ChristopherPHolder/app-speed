import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { PGlite } from '@electric-sql/pglite';
import {
  AuditRepo,
  AuditRepoLive,
  AuditHistoryRepo,
  AuditHistoryRepoLive,
  CronAuditRepo,
  CronAuditRepoLive,
  DbClient,
  QueryError,
  SqliteAuditHistoryRepoLive,
  SqliteAuditRepoLive,
  SqliteCronAuditRepoLive,
  SqliteDbClient,
} from '@app-speed/audit/core/persistence';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';
import { ConfigProvider, Context, Effect, Layer, Scope, Exit } from 'effect';

const migrations = new URL('../../migrations/', import.meta.url);

export type CronServices = CronAuditRepo | AuditRepo | AuditHistoryRepo;

export interface CronDatabase {
  readonly services: Context.Context<CronServices>;
  /** Adds a template, which the user-flow scheduler normally does. */
  readonly addTemplate: (id: string, title: string) => Promise<unknown>;
  readonly close: () => Promise<void>;
}

export const openPostgres = async () => {
  const client = new PGlite();
  for (const file of (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort())
    await client.exec(await readFile(new URL(file, migrations), 'utf8'));
  const db = drizzle(client);
  let pending = 0;
  const run = (f: (current: never) => unknown) =>
    Effect.tryPromise({
      try: async () => {
        pending++;
        try {
          return await f(db as never);
        } finally {
          pending--;
        }
      },
      catch: (cause) => new QueryError({ message: 'Database operation failed', cause }),
    });
  const scope = Scope.makeUnsafe();
  const services = await Effect.runPromise(
    Layer.buildWithScope(
      Layer.mergeAll(CronAuditRepoLive, Layer.provideMerge(AuditHistoryRepoLive, AuditRepoLive)).pipe(
        Layer.provide(Layer.succeed(DbClient)({ run } as never)),
      ),
      scope,
    ),
  );
  return {
    services,
    postgres: db,
    /** Resolves when background work has stopped using the database, however slow the machine is. */
    idle: async () => {
      for (let quiet = 0; quiet < 5; quiet = pending ? 0 : quiet + 1) await setTimeout(1);
    },
    addTemplate: (id: string, title: string) =>
      client.query("INSERT INTO audit_templates(id,kind,title) VALUES ($1,'user-flow',$2)", [id, title]),
    close: async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await client.close();
    },
  };
};

const openSqlite = async (): Promise<CronDatabase> => {
  const directory = await mkdtemp(join(tmpdir(), 'cron-audits-'));
  const scope = Scope.makeUnsafe();
  const services = await Effect.runPromise(
    Layer.buildWithScope(
      Layer.mergeAll(SqliteCronAuditRepoLive, Layer.provideMerge(SqliteAuditHistoryRepoLive, SqliteAuditRepoLive)).pipe(
        Layer.provideMerge(SqliteDbClient.live),
        Layer.provide(
          Layer.succeed(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({ SQLITE_PATH: join(directory, 'audits.sqlite') }),
          ),
        ),
      ),
      scope,
    ),
  );
  return {
    services,
    addTemplate: (id, title) =>
      Effect.runPromise(
        Context.get(services, SqliteDbClient).run((db) =>
          db.run(sql`INSERT INTO audit_templates(id,kind,title,created_at,updated_at)
            VALUES (${id},'user-flow',${title},0,0)`),
        ),
      ),
    close: async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await rm(directory, { recursive: true, force: true });
    },
  };
};

/** Both databases must behave the same, so suites run against each of them. */
export const cronDatabases = [
  ['Postgres', openPostgres],
  ['SQLite', openSqlite],
] as const;
