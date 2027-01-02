import { Effect, Layer, Match, Option, Schema } from 'effect';

import { InstalledAuditFeatures } from '@app-speed/audit/core/api-runtime';
import { QueryError } from '@app-speed/audit/core/persistence';
import {
  CompletedMeasurementsSchema,
  stepMetrics,
  UserFlowAuditKindSchema,
  type CompletedMeasurements,
} from '@app-speed/audit/user-flow/domain';
import { UserFlowAuditRepo } from '@app-speed/audit/user-flow/persistence';

const TypedCompletionSchema = Schema.Struct({ results: CompletedMeasurementsSchema });
// The API and the runner deploy separately, so a runner from before results were typed can still report to this API.
const UntypedCompletionSchema = Schema.Struct({ flowResult: Schema.Unknown, reportHtml: Schema.String });
const UserFlowCompletionSchema = Schema.Union([TypedCompletionSchema, UntypedCompletionSchema]);

const completedResults = (completion: typeof UserFlowCompletionSchema.Type): CompletedMeasurements =>
  'results' in completion ? completion.results : [{ type: 'lighthouse', ...completion }];

export const InstalledAuditFeaturesLive = Layer.effect(InstalledAuditFeatures)(
  Effect.gen(function* () {
    const userFlowRepo = yield* UserFlowAuditRepo;
    const decodeInstalledKind = (kind: unknown) =>
      Schema.decodeUnknownEffect(UserFlowAuditKindSchema)(kind).pipe(
        Effect.mapError((cause) => new QueryError({ message: 'Unsupported installed audit kind.', cause })),
      );

    return {
      getDefinition: (kind, templateId) =>
        decodeInstalledKind(kind).pipe(
          Effect.flatMap((installedKind) =>
            Match.value(installedKind).pipe(
              Match.when('user-flow', () => userFlowRepo.getDefinition(templateId)),
              Match.exhaustive,
            ),
          ),
          Effect.flatMap((definition) =>
            Effect.fromOption(
              Option.fromNullishOr(definition),
              () => new QueryError({ message: 'User-flow definition was not found.' }),
            ),
          ),
        ),
      completeSuccess: (kind, id, result, durationMs) =>
        decodeInstalledKind(kind).pipe(
          Effect.flatMap((installedKind) =>
            Match.value(installedKind).pipe(
              Match.when('user-flow', () =>
                Schema.decodeUnknownEffect(UserFlowCompletionSchema)(result).pipe(
                  Effect.mapError(
                    (cause) => new QueryError({ message: 'Invalid user-flow completion payload.', cause }),
                  ),
                ),
              ),
              Match.exhaustive,
            ),
          ),
          Effect.flatMap((completion) => userFlowRepo.completeSuccess(id, completedResults(completion), durationMs)),
        ),
      getMetrics: (kind, id) =>
        decodeInstalledKind(kind).pipe(
          Effect.flatMap((installedKind) =>
            Match.value(installedKind).pipe(
              Match.when('user-flow', () => userFlowRepo.getResultByRunId(id)),
              Match.exhaustive,
            ),
          ),
          Effect.flatMap((result) =>
            result?.status === 'SUCCESS'
              ? stepMetrics(result.results).pipe(
                  Effect.mapError((cause) => new QueryError({ message: 'The stored result is not readable.', cause })),
                )
              : Effect.fail(new QueryError({ message: 'The run has no successful result.' })),
          ),
        ),
    };
  }),
);
