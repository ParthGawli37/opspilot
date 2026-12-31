// Started by an AI app such as Claude Desktop. It holds no data: every question goes to the OpsPilot running on this computer.
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { mcpServer } from './mcp.ts';

const port = Number(process.env.OPSPILOT_PORT) || 4317;
serveStdio(() => mcpServer(process.env.OPSPILOT_VERSION ?? '0', async (name, args) => {
  let r: Response;
  try { r = await fetch(`http://127.0.0.1:${port}/mcp/call`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, args }) }); }
  catch { throw new Error('OpsPilot is not running. Open OpsPilot from the Start menu, then ask again.'); }
  const d = await r.json() as { text?: string; error?: string };
  if (!r.ok) throw new Error(d.error ?? 'OpsPilot could not answer.');
  return d.text ?? '';
}));
