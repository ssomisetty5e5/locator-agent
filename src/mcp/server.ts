// ============================================================
// Minimal MCP server over stdio (newline-delimited JSON-RPC 2.0).
// Implements just what a client needs to list and call tools, so the
// package takes no extra dependency for it.
// ============================================================

import * as readline from 'readline';
import { createTools, ToolDefinition } from './tools';
import { PageProvider } from './cdpSession';

const PROTOCOL_VERSION = '2024-11-05';
const SUPPORTED_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

interface Request {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface McpServerOptions {
  name?: string;
  version?: string;
}

export class McpServer {
  private readonly tools: Map<string, ToolDefinition>;

  constructor(provider: PageProvider, private readonly options: McpServerOptions = {}, tools?: ToolDefinition[]) {
    this.tools = new Map((tools ?? createTools(provider)).map((t) => [t.name, t]));
  }

  /** Handle one message; returns the response, or null for notifications (which get none). */
  async handle(msg: Request): Promise<Record<string, unknown> | null> {
    const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id ?? null, result });
    const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });

    if (msg.id === undefined || msg.id === null) return null; // notification (e.g. notifications/initialized)

    switch (msg.method) {
      case 'initialize': {
        const asked = typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '';
        return reply({
          protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: this.options.name ?? 'locator-agent', version: this.options.version ?? '0.0.0' },
          instructions:
            'Ask these tools for locators instead of guessing selectors. They check each locator against the live page ' +
            'and say whether it is unique. Prefer a verified locator; if one is flagged weak, use it and note the suggested hook.',
        });
      }
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({
          tools: [...this.tools.values()].map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
        });
      case 'tools/call': {
        const name = String(msg.params?.name ?? '');
        const tool = this.tools.get(name);
        if (!tool) return fail(-32602, `Unknown tool: ${name}`);
        try {
          const text = await tool.run((msg.params?.arguments as Record<string, unknown>) ?? {});
          return reply({ content: [{ type: 'text', text }] });
        } catch (err) {
          // Tool failures are results the assistant can read and act on, not protocol errors
          return reply({ content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true });
        }
      }
      default:
        return fail(-32601, `Method not found: ${msg.method}`);
    }
  }

  /** Serve over stdio until the client closes it. stdout carries protocol messages only. */
  async serve(input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): Promise<void> {
    const rl = readline.createInterface({ input });
    const pending = new Set<Promise<void>>();

    rl.on('line', (line) => {
      if (!line.trim()) return;
      const job = (async () => {
        let msg: Request;
        try {
          msg = JSON.parse(line);
        } catch {
          output.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
          return;
        }
        const response = await this.handle(msg);
        if (response) output.write(`${JSON.stringify(response)}\n`);
      })();
      pending.add(job);
      job.finally(() => pending.delete(job));
    });

    await new Promise<void>((resolve) => rl.on('close', resolve));
    await Promise.all(pending);
  }
}
