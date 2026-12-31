import { Cause, Option } from 'effect';

export const toErrorPayload = (cause: Cause.Cause<unknown>) => {
  const failure = Cause.findErrorOption(cause);
  if (Option.isSome(failure)) {
    const error = failure.value;
    if (error instanceof Error) {
      return {
        name: error.name,
        message: error.message,
        stack: error.stack ?? '',
        ...('diagnostics' in error ? { diagnostics: error.diagnostics } : {}),
        ...('partialResults' in error ? { partialResults: error.partialResults } : {}),
      };
    }
    if (typeof error === 'string') {
      return { name: 'Error', message: error, stack: '' };
    }
    if (error && typeof error === 'object') {
      const record = error as Record<string, unknown>;
      return {
        name: typeof record['name'] === 'string' ? record['name'] : 'Error',
        message: typeof record['message'] === 'string' ? record['message'] : Cause.pretty(cause),
        stack: typeof record['stack'] === 'string' ? record['stack'] : '',
        ...(record['diagnostics'] ? { diagnostics: record['diagnostics'] } : {}),
        ...(record['partialResults'] ? { partialResults: record['partialResults'] } : {}),
      };
    }
  }

  return { name: 'Error', message: Cause.pretty(cause), stack: '' };
};
