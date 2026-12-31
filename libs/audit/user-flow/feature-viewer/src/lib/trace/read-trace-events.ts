/** Analysing takes about eight times as much memory as the uncompressed trace, and a browser tab has a few GB. */
const MAX_TRACE_BYTES = 150 * 1024 * 1024;

/** The events of a gzipped trace, or nothing when it is too large to analyse in a browser. */
export const readTraceEvents = async (
  file: Blob,
  maxBytes = MAX_TRACE_BYTES,
): Promise<ReadonlyArray<unknown> | undefined> => {
  const reader = file.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    bytes += chunk.value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel();
      return undefined;
    }
    text += decoder.decode(chunk.value, { stream: true });
  }
  const trace: { traceEvents?: unknown } | null = JSON.parse(text + decoder.decode());
  const events = trace?.traceEvents;
  if (!Array.isArray(events)) throw new Error('The file is not a Chrome trace');
  return events;
};
