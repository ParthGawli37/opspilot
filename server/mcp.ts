import { McpServer } from '@modelcontextprotocol/server';
import { MCP_INSTRUCTIONS, type ToolName, TOOLS } from './tools.ts';

/** The same server is offered over HTTP by the app and over stdio by mcp-stdio.ts. `run` is what differs. */
export function mcpServer(version: string, run: (name: ToolName, args: unknown) => Promise<string>): McpServer {
  const s = new McpServer({ name: 'opspilot', title: 'OpsPilot', version }, { instructions: MCP_INSTRUCTIONS });
  for (const [name, t] of Object.entries(TOOLS) as [ToolName, { title: string; description: string; input: (typeof TOOLS)['list_tasks']['input'] }][]) {
    s.registerTool(name, { title: t.title, description: t.description, inputSchema: t.input, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }, async (args) => {
      try { return { content: [{ type: 'text' as const, text: await run(name, args) }] }; }
      catch (e) { return { isError: true, content: [{ type: 'text' as const, text: e instanceof Error ? e.message : String(e) }] }; }
    });
  }
  return s;
}
