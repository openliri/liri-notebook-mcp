/** notebook-mcp Streamable HTTP 入口（B2）。 */
import {
  startMcpHttpServer,
  type HttpMcpServerHandle,
  type HttpMcpServerOptions,
} from '@openliri/mcp-http';
import { createNotebookMcpServer } from './server';

export interface NotebookMcpHttpServerOptions
  extends Omit<HttpMcpServerOptions, 'createServer' | 'name'> {
  workspaceRoot?: string;
}

function parsePort(raw: string | undefined): number | undefined {
  if (!raw?.trim()) return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : undefined;
}

export async function startNotebookHttpMcpServer(
  options: NotebookMcpHttpServerOptions = {}
): Promise<HttpMcpServerHandle> {
  const port =
    options.port ??
    parsePort(process.env['NOTEBOOK_MCP_HTTP_PORT']) ??
    parsePort(process.env['MCP_HTTP_PORT']) ??
    3336;
  return startMcpHttpServer({
    ...options,
    name: 'notebook-mcp',
    host: options.host ?? process.env['MCP_HTTP_HOST']?.trim() ?? '127.0.0.1',
    port,
    path: options.path ?? process.env['NOTEBOOK_MCP_HTTP_PATH']?.trim() ?? '/mcp',
    createServer: () =>
      createNotebookMcpServer({ workspaceRoot: options.workspaceRoot }),
  });
}

if (import.meta.main) {
  startNotebookHttpMcpServer()
    .then((handle) => {
      // eslint-disable-next-line no-console
      console.log(`[notebook-mcp] HTTP MCP listening at ${handle.url}`);
    })
    .catch((error) => {
      // eslint-disable-next-line no-console
      console.error('[notebook-mcp] failed to start HTTP server:', error instanceof Error ? error.message : String(error));
      process.exit(1);
    });
}
