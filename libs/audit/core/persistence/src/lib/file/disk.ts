import { dirname, join, resolve } from 'node:path';
import { Config, Effect, FileSystem, Layer, Option, Stream } from 'effect';

import { AuditFileStore, AuditFileStoreError } from './service';

const makeDiskStore = Effect.fn('AuditFileStore.disk')(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const failed = (operation: 'put' | 'get') => (cause: unknown) => new AuditFileStoreError({ operation, cause });
  // Encoding keeps a reference such as `../` inside the directory.
  const pathOf = (...names: ReadonlyArray<string>) => join(directory, `${names.map(encodeURIComponent).join('_')}.gz`);

  return AuditFileStore.of({
    put: Effect.fn('AuditFileStore.disk.put')(
      function* ({ auditId, file }, content) {
        const path = pathOf(auditId, file);
        // An interrupted upload leaves the partial file, never a truncated one under the final name.
        const partial = `${path}.partial`;
        yield* fs.makeDirectory(directory, { recursive: true });
        yield* Stream.run(content, fs.sink(partial));
        yield* fs.rename(partial, path);
      },
      Effect.mapError(failed('put')),
    ),
    get: Effect.fn('AuditFileStore.disk.get')(
      function* ({ auditId, file }) {
        const path = pathOf(auditId, file);
        if (!(yield* fs.exists(path))) return Option.none();
        const { size } = yield* fs.stat(path);
        return Option.some({
          sizeBytes: Number(size),
          content: fs.stream(path).pipe(Stream.mapError(failed('get'))),
        });
      },
      Effect.mapError(failed('get')),
    ),
  });
});

/** Keeps files beside the SQLite database. */
export const DiskAuditFileStoreLive = Layer.effect(AuditFileStore)(
  Effect.gen(function* () {
    const database = yield* Config.String('SQLITE_PATH').pipe(Config.withDefault('.data/app-speed.sqlite'));
    return yield* makeDiskStore(join(dirname(resolve(database)), 'audit-files'));
  }),
);

/** Loses its files with the process, like records in memory. */
export const TemporaryAuditFileStoreLive = Layer.effect(AuditFileStore)(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* makeDiskStore(
      yield* fs.makeTempDirectoryScoped({ prefix: 'app-speed-audit-files-' }).pipe(Effect.orDie),
    );
  }),
);
