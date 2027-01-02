import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { PortalAuthService } from '../auth/portal-auth.service';
import { WorkspaceState } from '../workspace/workspace-state.service';
import { provideAgentTools } from './provide-agent-tools';

interface BrowserTool {
  readonly name: string;
  readonly annotations: Record<string, boolean>;
  readonly execute: (args: unknown, client?: { readonly signal: AbortSignal }) => Promise<unknown>;
}

const inputSchema = { type: 'object', properties: {} };
const TOOLS = [
  { name: 'list_audits', description: 'Lists audits.', inputSchema, annotations: { readOnlyHint: true } },
  { name: 'pause_cron_audit', description: 'Pauses.', inputSchema, annotations: { readOnlyHint: false } },
  { name: 'delete_cron_audit', description: 'Deletes.', inputSchema, annotations: { destructiveHint: true } },
];

/** What Chrome does with the tools of a page. */
const fakeBrowser = () => {
  const tools = new Map<string, BrowserTool>();
  const registerTool = (tool: BrowserTool, { signal: removed }: { readonly signal: AbortSignal }) => {
    tools.set(tool.name, tool);
    removed.addEventListener('abort', () => tools.delete(tool.name));
  };
  Object.defineProperty(document, 'modelContext', { configurable: true, value: { registerTool } });
  return tools;
};

const tool = (tools: ReadonlyMap<string, BrowserTool>, name: string) => {
  const found = tools.get(name);
  if (!found) throw new Error(`${name} is not registered.`);
  return found;
};

describe('agent tools in the browser', () => {
  const signedIn = signal(false);
  const refresh = vi.fn(async () => true);
  let http: HttpTestingController;

  const start = () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: PortalAuthService, useValue: { signedIn, sessionToken: async () => 'session-token' } },
        { provide: WorkspaceState, useValue: { refresh } },
        provideAgentTools(),
      ],
    });
    TestBed.inject(ApplicationInitStatus);
    http = TestBed.inject(HttpTestingController);
  };

  const nextRequest = (method: string) =>
    vi.waitFor(() => {
      TestBed.tick();
      return http.expectOne(({ url, headers }) => url === '/api/mcp' && headers.get('Mcp-Method') === method);
    });

  const signIn = async (tools: ReadonlyMap<string, BrowserTool>) => {
    signedIn.set(true);
    const list = await nextRequest('tools/list');
    expect(list.request.headers.get('Authorization')).toBe('Bearer session-token');
    list.flush(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: TOOLS } }));
    await vi.waitFor(() => expect(tools.size).toBe(TOOLS.length));
  };

  beforeEach(() => {
    signedIn.set(false);
    refresh.mockClear();
  });
  afterEach(() => {
    http.verify();
    Reflect.deleteProperty(document, 'modelContext');
  });

  it('offers the tools of the MCP server from sign-in to sign-out', async () => {
    const tools = fakeBrowser();
    start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    TestBed.tick();
    http.expectNone('/api/mcp');

    await signIn(tools);
    expect(Array.from(tools.keys())).toEqual(TOOLS.map(({ name }) => name));
    expect(tool(tools, 'list_audits').annotations).toEqual({
      readOnlyHint: true,
      consequentialHint: false,
      untrustedContentHint: true,
    });
    expect(tool(tools, 'delete_cron_audit').annotations['consequentialHint']).toBe(true);

    signedIn.set(false);
    TestBed.tick();
    expect(tools.size).toBe(0);
  });

  it('passes a call on as the signed-in account and shows what changed', async () => {
    const tools = fakeBrowser();
    start();
    await signIn(tools);
    const changed = vi.fn();
    document.addEventListener('app-speed:agent-change', changed, { once: true });

    const listed = tool(tools, 'list_audits').execute({ projectId: 'p1' });
    const list = await nextRequest('tools/call');
    expect(list.request.headers.get('Mcp-Name')).toBe('list_audits');
    expect(list.request.headers.get('Authorization')).toBe('Bearer session-token');
    expect(list.request.body.params).toMatchObject({ name: 'list_audits', arguments: { projectId: 'p1' } });
    list.flush(
      'data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n' +
        'data: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"Two audits"}]}}\n\n',
    );
    await expect(listed).resolves.toBe('Two audits');
    expect(changed).not.toHaveBeenCalled();

    const paused = tool(tools, 'pause_cron_audit').execute({});
    (await nextRequest('tools/call')).flush('{"result":{"content":[{"type":"text","text":"Paused"}]}}');
    await expect(paused).resolves.toBe('Paused');
    expect(changed).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('tells the agent why a call failed', async () => {
    const tools = fakeBrowser();
    start();
    await signIn(tools);
    const refused = tool(tools, 'delete_cron_audit').execute({});
    (await nextRequest('tools/call')).flush(
      '{"result":{"isError":true,"content":[{"type":"text","text":"Repeat the title to confirm."}]}}',
    );
    await expect(refused).rejects.toThrow('Repeat the title to confirm.');

    const unknown = tool(tools, 'pause_cron_audit').execute({});
    (await nextRequest('tools/call')).flush('{"error":{"code":-32602,"message":"Unknown tool"}}');
    await expect(unknown).rejects.toThrow('Unknown tool');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('stops the request when the agent stops the call', async () => {
    const tools = fakeBrowser();
    start();
    await signIn(tools);
    const agent = new AbortController();
    const call = tool(tools, 'list_audits').execute({}, { signal: agent.signal });
    const request = await nextRequest('tools/call');
    agent.abort();
    await expect(call).rejects.toThrow('The agent stopped the call.');
    expect(request.cancelled).toBe(true);
  });

  it('loads nothing in a browser without WebMCP', async () => {
    signedIn.set(true);
    start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    TestBed.tick();
    http.expectNone('/api/mcp');
  });
});
