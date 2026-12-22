// Genie talks to Twiggy exactly like Claude Desktop or Cursor would: over MCP, with the user's bearer token.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { config } from '../config.ts';

export interface ToolOutcome {
  ok: boolean;
  data: any; // structuredContent, or parsed text
  error?: { code: string; message: string; details?: any };
}

export interface McpSession {
  tools: { name: string; description?: string; inputSchema: any }[];
  call(name: string, args: Record<string, unknown>): Promise<ToolOutcome>;
  close(): Promise<void>;
}

export async function connectMcp(token: string, baseUrl = config.selfUrl): Promise<McpSession> {
  const client = new Client({ name: 'genie', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', baseUrl), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  await client.connect(transport);
  const { tools } = await client.listTools();
  return {
    tools: tools as any,
    async call(name, args) {
      const r: any = await client.callTool({ name, arguments: args });
      let data = r.structuredContent;
      if (data === undefined) {
        const text = r.content?.find((c: any) => c.type === 'text')?.text ?? '';
        try {
          data = JSON.parse(text);
        } catch {
          data = { text };
        }
      }
      if (r.isError) return { ok: false, data, error: data?.error ?? { code: 'error', message: JSON.stringify(data) } };
      return { ok: true, data };
    },
    close: () => client.close(),
  };
}
