#!/usr/bin/env bun
/** notebook-mcp 独立 MCP Client 冒烟（stdio）。 */
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const REPO_ROOT = resolve(import.meta.dir, '..');
const transport = new StdioClientTransport({
  command: process.execPath,
  args: ['run', resolve(REPO_ROOT, 'packages/notebook-mcp/src/server.ts')],
  cwd: REPO_ROOT,
  env: { ...process.env, NOTEBOOK_MCP_WORKSPACE_ROOT: REPO_ROOT } as Record<string, string>,
});
const client = new Client({ name: 'liri-notebook-mcp-smoke', version: '0.1.0' });
await client.connect(transport);
try {
  const tools = await client.listTools();
  if (tools.tools.length === 0) throw new Error('notebook-mcp tools/list 返回空');
  process.stdout.write(`${JSON.stringify({ ok: true, server: 'notebook-mcp', tools: tools.tools.map((t) => t.name) }, null, 2)}\n`);
} finally {
  await client.close();
}
