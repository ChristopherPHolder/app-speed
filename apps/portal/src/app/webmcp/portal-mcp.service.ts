import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Schema } from 'effect';
import { firstValueFrom, fromEvent, map, merge, takeUntil } from 'rxjs';
import { PortalAuthService } from '../auth/portal-auth.service';

const ENDPOINT = '/api/mcp';
const PROTOCOL = '2026-07-28';

const ToolSchema = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  inputSchema: Schema.Record(Schema.String, Schema.Unknown),
  annotations: Schema.optional(
    Schema.Struct({
      readOnlyHint: Schema.optional(Schema.Boolean),
      destructiveHint: Schema.optional(Schema.Boolean),
      openWorldHint: Schema.optional(Schema.Boolean),
    }),
  ),
});
export type PortalMcpTool = typeof ToolSchema.Type;

const ToolListSchema = Schema.Struct({ tools: Schema.Array(ToolSchema) });

const ToolResultSchema = Schema.Struct({
  isError: Schema.optional(Schema.Boolean),
  content: Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) })),
});

const ResponseSchema = Schema.Struct({
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Struct({ message: Schema.String })),
});

/** Calls the MCP server as the signed-in account. */
@Injectable({ providedIn: 'root' })
export class PortalMcp {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(PortalAuthService);

  async listTools(): Promise<ReadonlyArray<PortalMcpTool>> {
    const { tools } = await Schema.decodeUnknownPromise(ToolListSchema)(await this.request('tools/list', {}));
    return tools;
  }

  /** The text answer of the tool. Rejects with its message when the tool failed. */
  async callTool(name: string, args: unknown, signal: AbortSignal): Promise<string> {
    const result = await Schema.decodeUnknownPromise(ToolResultSchema)(
      await this.request('tools/call', { name, arguments: args }, signal),
    );
    const text = result.content.map((part) => part.text ?? '').join('\n');
    if (result.isError) throw new Error(text);
    return text;
  }

  private async request(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const token = await this.auth.sessionToken();
    if (!token) throw new Error('Sign in again to use App Speed.');
    signal?.throwIfAborted();
    const headers = new HttpHeaders({
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': PROTOCOL,
      'Mcp-Method': method,
      ...(typeof params['name'] === 'string' ? { 'Mcp-Name': params['name'] } : {}),
    });
    const body = {
      jsonrpc: '2.0',
      id: crypto.randomUUID(),
      method,
      params: {
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': PROTOCOL,
          'io.modelcontextprotocol/clientCapabilities': {},
          'io.modelcontextprotocol/clientInfo': { name: 'app-speed-portal', version: '1.0.0' },
        },
      },
    };
    const aborted = merge(...(signal ? [fromEvent(signal, 'abort')] : [])).pipe(
      map(() => {
        throw new DOMException('The agent stopped the call.', 'AbortError');
      }),
    );
    const response = await firstValueFrom(
      this.http.post(ENDPOINT, body, { headers, responseType: 'text' }).pipe(takeUntil(aborted)),
    );
    const { result, error } = await Schema.decodeUnknownPromise(ResponseSchema)(lastMessage(response));
    if (error) throw new Error(error.message);
    return result;
  }
}

/** The server answers with JSON or with an event stream, whose last message is the answer. */
const lastMessage = (response: string): unknown => {
  const data = response
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .at(-1);
  return JSON.parse(data ? data.slice('data: '.length) : response);
};
