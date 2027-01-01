import { readdir, readFile } from 'node:fs/promises';

import { AuditRepo, AuditRepoLive, AuditRunIdSchema, DbClient, QueryError } from '@app-speed/audit/core/persistence';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { Effect, Layer, Schema } from 'effect';

const migrations = new URL('../migrations/', import.meta.url);

it('shares and unshares one audit run in Postgres', async () => {
  const client = new PGlite();
  try {
    for (const file of (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort())
      await client.exec(await readFile(new URL(file, migrations), 'utf8'));
    await client.exec(`INSERT INTO audit_templates(id,kind,title) VALUES
      ('00000000-0000-4000-8000-000000000001','user-flow','Audit');
      INSERT INTO audit_runs(id,template_id) VALUES
      ('00000000-0000-4000-8000-00000000000a','00000000-0000-4000-8000-000000000001'),
      ('00000000-0000-4000-8000-00000000000b','00000000-0000-4000-8000-000000000001');`);

    const db = drizzle(client);
    const run = (f: (current: never) => unknown) =>
      Effect.tryPromise({
        try: async () => f(db as never),
        catch: (cause) => new QueryError({ message: 'Database operation failed', cause }),
      });
    const id = Schema.decodeUnknownSync(AuditRunIdSchema);
    const shared = id('00000000-0000-4000-8000-00000000000a');
    const other = id('00000000-0000-4000-8000-00000000000b');
    await Effect.runPromise(
      Effect.gen(function* () {
        const repo = yield* AuditRepo;
        expect((yield* repo.getRunById(shared))?.shareToken).toBeNull();
        const token = yield* repo.share(shared);
        expect(token).toMatch(/^[\w-]{43}$/);
        expect(yield* repo.share(shared)).toBe(token);
        expect((yield* repo.getRunById(shared))?.shareToken).toBe(token);
        expect(yield* repo.getRunById(other)).toMatchObject({ shareToken: null, createdBy: null });

        yield* repo.unshare(shared);
        expect((yield* repo.getRunById(shared))?.shareToken).toBeNull();
        expect(yield* repo.share(shared)).not.toBe(token);
        expect(yield* repo.share(id('00000000-0000-4000-8000-00000000000c'))).toBeNull();
      }).pipe(Effect.provide(AuditRepoLive.pipe(Layer.provide(Layer.succeed(DbClient)({ run } as never))))),
    );
  } finally {
    await client.close();
  }
}, 30000);
