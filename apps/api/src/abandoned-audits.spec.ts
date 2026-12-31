import { readdir, readFile } from 'node:fs/promises';

import { AuditRepo, AuditRepoLive, DbClient, QueryError } from '@app-speed/audit/core/persistence';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { Effect, Layer } from 'effect';

const migrations = new URL('../migrations/', import.meta.url);

it('fails only abandoned audit runs in Postgres', async () => {
  const client = new PGlite();
  try {
    for (const file of (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort())
      await client.exec(await readFile(new URL(file, migrations), 'utf8'));
    await client.exec(`INSERT INTO audit_templates(id,kind,title) VALUES
      ('00000000-0000-4000-8000-000000000001','user-flow','Audit');
      INSERT INTO audit_runs(id,template_id,status,started_at) VALUES
      ('00000000-0000-4000-8000-00000000000a','00000000-0000-4000-8000-000000000001','IN_PROGRESS','2026-01-01T10:00Z'),
      ('00000000-0000-4000-8000-00000000000b','00000000-0000-4000-8000-000000000001','IN_PROGRESS','2026-01-01T12:00Z'),
      ('00000000-0000-4000-8000-00000000000c','00000000-0000-4000-8000-000000000001','SCHEDULED',NULL);`);

    const db = drizzle(client);
    const run = (f: (current: never) => unknown) =>
      Effect.tryPromise({
        try: async () => f(db as never),
        catch: (cause) => new QueryError({ message: 'Database operation failed', cause }),
      });
    const error = { name: 'AuditAbandonedError', message: 'stopped', stack: '' };
    const failed = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* (yield* AuditRepo).failAbandonedRuns(new Date('2026-01-01T11:00Z'), error);
      }).pipe(Effect.provide(AuditRepoLive.pipe(Layer.provide(Layer.succeed(DbClient)({ run } as never))))),
    );

    expect(failed).toEqual(['00000000-0000-4000-8000-00000000000a']);
    expect((await client.query('SELECT status FROM audit_runs ORDER BY id')).rows).toEqual([
      { status: 'COMPLETE' },
      { status: 'IN_PROGRESS' },
      { status: 'SCHEDULED' },
    ]);
    expect((await client.query('SELECT run_id, status, error FROM audit_results')).rows).toEqual([
      { run_id: failed[0], status: 'FAILURE', error },
    ]);
  } finally {
    await client.close();
  }
}, 30000);
