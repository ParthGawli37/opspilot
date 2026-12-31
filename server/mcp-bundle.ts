import { zipSync } from 'fflate';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TOOLS } from './tools.ts';

/** Made by "npm run build". One file with no other dependencies. */
export const mcpScript = fileURLToPath(new URL('../dist/opspilot-mcp.mjs', import.meta.url));

/** The one-click extension for the Claude desktop app. It holds the connector only, never any data or key. */
export async function mcpBundle(version: string, port: number): Promise<Uint8Array> {
  if (!existsSync(mcpScript)) throw new Error('The connector has not been built yet. Run: npm run build');
  const manifest = {
    manifest_version: '0.3', name: 'opspilot', display_name: 'OpsPilot', version,
    description: 'Lets Claude read your OpsPilot tasks, blockers, vendors and messages. Read-only.',
    author: { name: 'OpsPilot' },
    server: { type: 'node', entry_point: 'server/index.mjs', mcp_config: { command: 'node', args: ['${__dirname}/server/index.mjs'], env: { OPSPILOT_PORT: String(port), OPSPILOT_VERSION: version } } },
    tools: Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description })),
    compatibility: { platforms: ['win32', 'darwin', 'linux'], runtimes: { node: '>=20.0.0' } },
  };
  return zipSync({ 'manifest.json': Buffer.from(JSON.stringify(manifest, null, 2)), 'server/index.mjs': readFileSync(mcpScript) });
}
