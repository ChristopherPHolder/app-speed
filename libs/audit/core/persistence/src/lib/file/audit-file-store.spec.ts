import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeFileSystem } from '@effect/platform-node';
import { ConfigProvider, Effect, Layer, Option, Stream } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DiskAuditFileStoreLive } from './disk';
import { AuditFileStoreLive } from './live';
import { AuditFileStore } from './service';

const key = { auditId: 'audit-1', file: 'trace' };
const chunks = [Uint8Array.of(1, 2, 3), Uint8Array.of(4, 5)];
const bytes = Buffer.concat(chunks);

const read = Effect.fnUntraced(function* (reference: typeof key) {
  const { get } = yield* AuditFileStore;
  const file = yield* get(reference);
  if (Option.isNone(file)) return null;
  return {
    sizeBytes: file.value.sizeBytes,
    content: Buffer.concat(yield* Stream.runCollect(file.value.content)),
  };
});

describe('audit files on disk', () => {
  let directory: string;
  beforeEach(async () => void (directory = await mkdtemp(join(tmpdir(), 'audit-files-'))));
  afterEach(() => rm(directory, { recursive: true, force: true }));

  const run = <A, E>(effect: Effect.Effect<A, E, AuditFileStore>) =>
    effect.pipe(
      Effect.provide(DiskAuditFileStoreLive.pipe(Layer.provide(NodeFileSystem.layer))),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({ SQLITE_PATH: join(directory, 'audit.sqlite') }),
      ),
      Effect.runPromise,
    );

  it('keeps a file beside the database for its audit only', async () => {
    await run(Effect.flatMap(AuditFileStore, ({ put }) => put(key, Stream.fromIterable(chunks), bytes.length)));
    expect(await run(read(key))).toEqual({ sizeBytes: 5, content: bytes });
    expect(await run(read({ ...key, auditId: 'audit-2' }))).toBeNull();
  });

  it('does not serve an upload that was interrupted', async () => {
    const content = Stream.concat(Stream.fromIterable(chunks), Stream.fail('disconnected'));
    const exit = await run(Effect.flatMap(AuditFileStore, ({ put }) => put(key, content, 10)).pipe(Effect.exit));
    expect(exit._tag).toBe('Failure');
    expect(await run(read(key))).toBeNull();
  });

  it('stays inside its directory', async () => {
    const outside = { auditId: '../..', file: '../escaped' };
    await run(Effect.flatMap(AuditFileStore, ({ put }) => put(outside, Stream.fromIterable(chunks), bytes.length)));
    expect(await readdir(directory)).toEqual(['audit-files']);
    expect(await run(read(outside))).toMatchObject({ sizeBytes: 5 });
  });
});

describe('audit files in S3', () => {
  const objects = new Map<string, Buffer>();
  const uploads: Array<Record<string, unknown>> = [];
  let beforeReading = () => Promise.resolve();
  const server = createServer(async (request, response) => {
    const path = String(request.url).split('?')[0];
    if (request.method === 'PUT') {
      uploads.push(request.headers);
      await beforeReading();
      objects.set(path, Buffer.concat(await request.toArray()));
      return void response.end();
    }
    const body = objects.get(path);
    if (body) return void response.end(body);
    response.statusCode = 404;
    response.end('<Error><Code>NoSuchKey</Code></Error>');
  });

  beforeEach(async () => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing server address');
    vi.stubEnv('AWS_ENDPOINT_URL_S3', `http://127.0.0.1:${address.port}`);
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'test');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'test');
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const run = <A, E>(effect: Effect.Effect<A, E, AuditFileStore>) =>
    effect.pipe(
      Effect.provide(AuditFileStoreLive.pipe(Layer.provide(NodeFileSystem.layer))),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({
          RECORD_PERSISTENCE_MODE: 's3',
          RECORD_PERSISTENCE_BUCKET: 'records',
          AWS_REGION: 'eu-central-1',
        }),
      ),
      Effect.runPromise,
    );

  it('streams an upload with its size', async () => {
    await run(Effect.flatMap(AuditFileStore, ({ put }) => put(key, Stream.fromIterable(chunks), bytes.length)));
    expect([...objects.keys()].map(decodeURIComponent)).toEqual(['/records/audit-file:audit-1:trace']);
    expect(uploads[0]['x-amz-decoded-content-length'] ?? uploads[0]['content-length']).toBe('5');
    expect([...objects.values()][0].includes(bytes.subarray(0, 3))).toBe(true);
  });

  it('reads an upload only as fast as S3 accepts it', async () => {
    const megabyte = new Uint8Array(1024 * 1024);
    const megabytes = 64;
    let read = 0;
    let readBeforeS3 = 0;
    beforeReading = async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      readBeforeS3 = read;
    };
    const content = Stream.range(1, megabytes).pipe(
      Stream.rechunk(1),
      Stream.map(() => {
        read += 1;
        return megabyte;
      }),
    );
    await run(Effect.flatMap(AuditFileStore, ({ put }) => put(key, content, megabytes * megabyte.length)));
    expect(read).toBe(megabytes);
    expect(readBeforeS3).toBeLessThan(megabytes / 2);
  });

  it('streams a download and reports a missing file', async () => {
    objects.set('/records/audit-file%3Aaudit-1%3Astored', bytes);
    expect(await run(read({ ...key, file: 'stored' }))).toMatchObject({ content: bytes });
    expect(await run(read({ ...key, file: 'missing' }))).toBeNull();
  });
});
