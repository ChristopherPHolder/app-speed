import { assert, layer } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { ConfigProvider, Effect, Fiber, FileSystem, Layer, Result } from 'effect';
import { HttpClient, type HttpClientRequest, HttpClientResponse } from 'effect/http';
import { TestClock } from 'effect/testing';

import { MAX_AUDIT_FILE_BYTES } from '@app-speed/audit/core/domain';

import { AuditFiles } from './audit-files';

const setup = (statuses: ReadonlyArray<number>) =>
  Effect.gen(function* () {
    const requests: HttpClientRequest.HttpClientRequest[] = [];
    const client = HttpClient.make((request) => {
      const status = statuses[requests.push(request) - 1] ?? 200;
      return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status })));
    });
    const files = yield* AuditFiles.pipe(
      Effect.provide(AuditFiles.hosted),
      Effect.provideService(HttpClient.HttpClient, client),
    );
    const fs = yield* FileSystem.FileSystem;
    const path = `${yield* fs.makeTempDirectoryScoped()}/trace.json.gz`;
    return { fs, path, requests, store: files.store({ auditId: 'audit-1', name: 'trace-1.json.gz', path }) };
  });

const configLayer = ConfigProvider.layer(
  ConfigProvider.fromUnknown({ RUNNER_API_BASE_URL: 'http://api.test/api', RUNNER_API_TOKEN: 'secret' }),
);

layer(Layer.merge(NodeServices.layer, configLayer))('hosted audit files', (it) => {
  it.effect('uploads the file for the audit and returns its reference', () =>
    Effect.gen(function* () {
      const { fs, path, requests, store } = yield* setup([]);
      yield* fs.writeFileString(path, 'trace');
      const file = yield* store;

      assert.strictEqual(requests.length, 1);
      assert.strictEqual(requests[0].method, 'PUT');
      assert.strictEqual(requests[0].url, `http://api.test/api/runner/files/audit-1/${file}`);
      assert.strictEqual(requests[0].headers['authorization'], 'Bearer secret');
      assert.strictEqual(requests[0].body.contentLength, 5);
    }),
  );

  it.effect('retries under the same reference', () =>
    Effect.gen(function* () {
      const { fs, path, requests, store } = yield* setup([503]);
      yield* fs.writeFileString(path, 'trace');
      const fiber = yield* store.pipe(Effect.forkChild);
      while (requests.length < 2) {
        yield* TestClock.adjust('1 second');
        yield* Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
      }
      yield* Fiber.join(fiber);
      assert.strictEqual(requests[0].url, requests[1].url);
    }),
  );

  it.effect('refuses a file that is too large without sending it', () =>
    Effect.gen(function* () {
      const { fs, path, requests, store } = yield* setup([]);
      yield* fs.writeFileString(path, '');
      yield* fs.truncate(path, MAX_AUDIT_FILE_BYTES + 1);
      const result = yield* store.pipe(Effect.result);
      assert.isTrue(Result.isFailure(result));
      if (Result.isFailure(result)) assert.include(result.failure.message, 'larger than 50 MB');
      assert.strictEqual(requests.length, 0);
    }),
  );
});
