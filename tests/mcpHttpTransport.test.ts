import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { startNotebookHttpMcpServer } from '@openliri/notebook-mcp/httpServer';

const tempDirs: string[] = [];
const previousEnv = new Map<string, string | undefined>();
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const [key, value] of previousEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  previousEnv.clear();
});

describe('notebook-mcp Streamable HTTP', () => {
  it('requires auth, serves healthz and lists notebook tools', async () => {
    for (const key of ['MCP_HTTP_AUTH_TOKEN', 'MCP_HTTP_ALLOW_INSECURE']) {
      if (!previousEnv.has(key)) previousEnv.set(key, process.env[key]);
      delete process.env[key];
    }
    const dir = mkdtempSync(join(tmpdir(), 'notebook-mcp-http-'));
    tempDirs.push(dir);
    const handle = await startNotebookHttpMcpServer({
      host: '127.0.0.1',
      port: 0,
      authToken: 'notebook-token',
      workspaceRoot: dir,
    });
    try {
      const unauthorized = await fetch(handle.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(unauthorized.status).toBe(401);
      expect((await fetch(`${handle.origin}/healthz`)).status).toBe(200);
      const transport = new StreamableHTTPClientTransport(new URL(handle.url), {
        requestInit: { headers: { Authorization: 'Bearer notebook-token' } },
      });
      const client = new Client({ name: 'notebook-mcp-test', version: '0.1.0' });
      await client.connect(transport);
      try {
        const tools = await client.listTools();
        expect(tools.tools.map((tool) => tool.name)).toEqual([
          'notebook_read',
          'notebook_write_cell',
          'notebook_convert',
          'notebook_validate',
        ]);
      } finally {
        await client.close();
        await transport.close();
      }
    } finally {
      await handle.close();
    }
  });

  it('rejects non-loopback host without token (fail-closed)', async () => {
    for (const key of ['MCP_HTTP_AUTH_TOKEN', 'MCP_HTTP_ALLOW_INSECURE']) {
      if (!previousEnv.has(key)) previousEnv.set(key, process.env[key]);
      delete process.env[key];
    }
    const dir = mkdtempSync(join(tmpdir(), 'notebook-mcp-http-'));
    tempDirs.push(dir);
    await expect(
      startNotebookHttpMcpServer({ host: '0.0.0.0', port: 0, workspaceRoot: dir })
    ).rejects.toThrow(/MCP_HTTP_AUTH_TOKEN|ALLOW_INSECURE/);
  });
});
