/**
 * notebook-mcp stdio server（B2）：host-neutral 的 Jupyter notebook 读写/转换/校验执行面。
 *
 * 仅操作宿主 workspace 内的 .ipynb 文件；不直接持有 Liri 存储/DB/凭据。
 * 输出剥离内联二进制（image/png 等 base64），只返回文本/路径。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { Server as McpServer } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  type CallToolResult,
  type Tool as McpToolDefinition,
} from '@modelcontextprotocol/sdk/types.js';

const MAX_DESCRIPTION_CHARS = 800;
export const NOTEBOOK_MCP_TOOL_NAMES = [
  'notebook_read',
  'notebook_write_cell',
  'notebook_convert',
  'notebook_validate',
] as const;

export interface NotebookMcpServerOptions {
  workspaceRoot?: string;
}

const TOOL_SCHEMAS: Record<string, Record<string, unknown>> = {
  notebook_read: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Notebook path relative to workspace' },
    },
    required: ['path'],
  },
  notebook_write_cell: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Notebook path relative to workspace' },
      cellIndex: { type: 'number', description: 'Cell index to update; omit to append' },
      cellType: { type: 'string', enum: ['code', 'markdown'], description: 'Cell type for new cell' },
      source: { type: 'string', description: 'Cell source text' },
    },
    required: ['path', 'source'],
  },
  notebook_convert: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Input notebook path relative to workspace' },
      output: { type: 'string', description: 'Optional markdown output path relative to workspace' },
    },
    required: ['path'],
  },
  notebook_validate: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Notebook path relative to workspace' },
    },
    required: ['path'],
  },
};

export function getNotebookMcpToolDefinitions(): McpToolDefinition[] {
  const specs = [
    {
      name: 'notebook_read',
      description:
        'Read a Jupyter notebook (.ipynb) inside the host workspace: cell types, indices and source text. Binary/base64 outputs are stripped; host owns storage and credentials.',
      schema: TOOL_SCHEMAS.notebook_read,
    },
    {
      name: 'notebook_write_cell',
      description:
        'Append or update a cell in a Jupyter notebook (.ipynb) inside the host workspace. Writes only within workspace root; rejects workspace escape and invalid cell input.',
      schema: TOOL_SCHEMAS.notebook_write_cell,
    },
    {
      name: 'notebook_convert',
      description:
        'Convert a notebook to a Markdown artifact inside the host workspace (features summary + cells). Returns artifact path, never inline base64.',
      schema: TOOL_SCHEMAS.notebook_convert,
    },
    {
      name: 'notebook_validate',
      description:
        'Validate nbformat structure of a notebook (.ipynb) inside the host workspace and return structured errors/warnings.',
      schema: TOOL_SCHEMAS.notebook_validate,
    },
  ];
  return specs.map((spec) => ({
    name: spec.name,
    description:
      spec.description.length > MAX_DESCRIPTION_CHARS
        ? `${spec.description.slice(0, MAX_DESCRIPTION_CHARS - 1)}…`
        : spec.description,
    inputSchema: spec.schema as {
      type: 'object';
      properties?: Record<string, object>;
      required?: string[];
    },
  })) as McpToolDefinition[];
}

function okResult(payload: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

function errorResult(
  tool: string,
  message: string,
  failureKind = 'tool_failure',
  retryable = false
): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          ok: false,
          tool,
          error: message,
          failureKind,
          retryable,
        }),
      },
    ],
  };
}

function resolveWorkspacePath(workspaceRoot: string, raw: string): string | null {
  const root = resolve(workspaceRoot);
  const target = isAbsolute(raw) ? resolve(raw) : resolve(root, raw);
  const rel = relative(root, target);
  if (rel.startsWith('..') || isAbsolute(rel)) return null;
  return target;
}

function sourceToString(source: unknown): string {
  if (Array.isArray(source)) return source.join('');
  return typeof source === 'string' ? source : '';
}

function normalizeCell(cell: Record<string, unknown>): Record<string, unknown> {
  return {
    cell_type: cell.cell_type === 'code' ? 'code' : 'markdown',
    source: sourceToString(cell.source),
    metadata:
      cell.metadata && typeof cell.metadata === 'object' ? cell.metadata : {},
    ...(cell.cell_type === 'code' ? { outputs: [], execution_count: null } : {}),
  };
}

function readNotebook(file: string): {
  nbformat?: number;
  nbformat_minor?: number;
  cells?: Array<Record<string, unknown>>;
  metadata?: Record<string, unknown>;
} {
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
}

function safeRead(
  workspaceRoot: string,
  tool: string,
  rawPath: string
):
  | { ok: true; file: string; notebook: Record<string, unknown> }
  | { ok: false; result: CallToolResult } {
  const file = resolveWorkspacePath(workspaceRoot, rawPath);
  if (!file) {
    return {
      ok: false,
      result: errorResult(tool, `Path escapes workspace root: ${rawPath}`, 'workspace_escape'),
    };
  }
  if (!existsSync(file)) {
    return { ok: false, result: errorResult(tool, `Notebook not found: ${rawPath}`, 'not_found') };
  }
  try {
    const notebook = readNotebook(file);
    return { ok: true, file, notebook };
  } catch (error) {
    return {
      ok: false,
      result: errorResult(tool, `Invalid notebook JSON: ${error instanceof Error ? error.message : String(error)}`, 'invalid_args'),
    };
  }
}

export async function executeNotebookMcpTool(
  name: string,
  args: Record<string, unknown>,
  options: { workspaceRoot?: string } = {}
): Promise<CallToolResult> {
  const workspaceRoot = resolve(options.workspaceRoot ?? process.cwd());
  if (!(NOTEBOOK_MCP_TOOL_NAMES as readonly string[]).includes(name)) {
    return errorResult(name, `Unknown notebook tool: ${name}`, 'invalid_tool');
  }
  const rawPath = typeof args['path'] === 'string' ? args['path'] : '';
  if (!rawPath.trim()) {
    return errorResult(name, 'path is required', 'invalid_args');
  }

  if (name === 'notebook_read') {
    const read = safeRead(workspaceRoot, name, rawPath);
    if (!read.ok) return read.result;
    const cells = Array.isArray(read.notebook.cells) ? read.notebook.cells : [];
    return okResult({
      ok: true,
      tool: name,
      backend: 'mcp',
      data: {
        nbformat: read.notebook.nbformat ?? null,
        nbformat_minor: read.notebook.nbformat_minor ?? null,
        cells: cells.map((cell, index) => ({
          index,
          cell_type: cell.cell_type ?? 'markdown',
          source: sourceToString(cell.source),
          hasOutputs: Array.isArray(cell.outputs) && cell.outputs.length > 0,
        })),
      },
    });
  }

  if (name === 'notebook_validate') {
    const read = safeRead(workspaceRoot, name, rawPath);
    if (!read.ok) return read.result;
    const errors: string[] = [];
    if (!Number.isInteger(read.notebook.nbformat) || Number(read.notebook.nbformat) < 4) {
      errors.push('nbformat must be >= 4');
    }
    if (!Array.isArray(read.notebook.cells)) {
      errors.push('cells must be an array');
    } else {
      read.notebook.cells.forEach((cell, index) => {
        if (!cell || typeof cell !== 'object') errors.push(`cell ${index} is not an object`);
        else if (!['code', 'markdown', 'raw'].includes(String(cell.cell_type))) {
          errors.push(`cell ${index} has invalid cell_type`);
        } else if (typeof sourceToString(cell.source) !== 'string') {
          errors.push(`cell ${index} source is invalid`);
        }
      });
    }
    return okResult({
      ok: true,
      tool: name,
      backend: 'mcp',
      data: { valid: errors.length === 0, errors },
    });
  }

  if (name === 'notebook_write_cell') {
    const source = typeof args['source'] === 'string' ? args['source'] : null;
    if (source === null) return errorResult(name, 'source is required', 'invalid_args');
    const file = resolveWorkspacePath(workspaceRoot, rawPath);
    if (!file) return errorResult(name, `Path escapes workspace root: ${rawPath}`, 'workspace_escape');
    let notebook: { cells?: unknown; nbformat?: unknown; nbformat_minor?: unknown; metadata?: unknown };
    if (existsSync(file)) {
      try {
        notebook = readNotebook(file) as typeof notebook;
      } catch (error) {
        return errorResult(name, `Invalid notebook JSON: ${error instanceof Error ? error.message : String(error)}`, 'invalid_args');
      }
    } else {
      notebook = { cells: [], nbformat: 4, nbformat_minor: 5, metadata: {} };
    }
    const cells = Array.isArray(notebook.cells) ? [...notebook.cells] : [];
    const cellIndex = typeof args['cellIndex'] === 'number' ? args['cellIndex'] : undefined;
    const cellType = args['cellType'] === 'code' ? 'code' : 'markdown';
    const newCell = normalizeCell({ cell_type: cellType, source });
    if (cellIndex !== undefined) {
      if (!Number.isInteger(cellIndex) || cellIndex < 0 || cellIndex >= cells.length) {
        return errorResult(name, `cellIndex out of range: ${cellIndex}`, 'invalid_args');
      }
      cells[cellIndex] = { ...cells[cellIndex], ...newCell };
    } else {
      cells.push(newCell);
    }
    notebook.cells = cells;
    notebook.nbformat = notebook.nbformat ?? 4;
    notebook.nbformat_minor = notebook.nbformat_minor ?? 5;
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(notebook, null, 2)}\n`, 'utf8');
    } catch (error) {
      return errorResult(name, `Failed to write notebook: ${error instanceof Error ? error.message : String(error)}`, 'tool_failure');
    }
    return okResult({
      ok: true,
      tool: name,
      backend: 'mcp',
      data: { path: rawPath, cellIndex: cellIndex ?? cells.length - 1, cellCount: cells.length },
    });
  }

  // notebook_convert
  const read = safeRead(workspaceRoot, name, rawPath);
  if (!read.ok) return read.result;
  const cells = Array.isArray(read.notebook.cells) ? read.notebook.cells : [];
  const markdown = cells
    .map((cell) => {
      const source = sourceToString(cell.source);
      if (cell.cell_type === 'code') return `\`\`\`python\n${source}\n\`\`\``;
      return source;
    })
    .join('\n\n');
  const outputRaw = typeof args['output'] === 'string' && args['output'].trim()
    ? args['output']
    : rawPath.replace(/\.ipynb$/u, '') + '.md';
  const outputFile = resolveWorkspacePath(workspaceRoot, outputRaw);
  if (!outputFile) {
    return errorResult(name, `Output path escapes workspace root: ${outputRaw}`, 'workspace_escape');
  }
  try {
    mkdirSync(dirname(outputFile), { recursive: true });
    writeFileSync(outputFile, `${markdown}\n`, 'utf8');
  } catch (error) {
    return errorResult(name, `Failed to write markdown: ${error instanceof Error ? error.message : String(error)}`, 'tool_failure');
  }
  return okResult({
    ok: true,
    tool: name,
    backend: 'mcp',
    data: { input: rawPath, output: outputRaw, cells: cells.length, chars: markdown.length },
  });
}

function readNotebookResource(uri: string): string | null {
  if (uri !== 'notebook://capabilities') return null;
  return JSON.stringify(
    {
      tools: [...NOTEBOOK_MCP_TOOL_NAMES],
      storage: 'host workspace .ipynb / markdown artifact paths',
      security:
        'workspace_escape rejected; no inline base64; host owns storage, credentials and permissions',
    },
    null,
    2
  );
}

export function createNotebookMcpServer(options: NotebookMcpServerOptions = {}) {
  const workspaceRoot =
    options.workspaceRoot ??
    process.env['NOTEBOOK_MCP_WORKSPACE_ROOT'] ??
    process.cwd();
  const server = new McpServer(
    { name: 'openliri-notebook-mcp', version: '0.1.0' },
    {
      capabilities: { tools: {}, resources: {}, prompts: {} },
      instructions:
        'Notebook tools for Jupyter .ipynb inside host workspace. Host owns storage, credentials, permissions and approvals. Never inline base64 outputs.',
    }
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: getNotebookMcpToolDefinitions(),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) =>
    executeNotebookMcpTool(
      request.params.name,
      (request.params.arguments ?? {}) as Record<string, unknown>,
      { workspaceRoot }
    )
  );
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: 'notebook://capabilities',
        name: 'Notebook MCP capabilities and security contract',
        description: 'Notebook tools, workspace path rules and artifact contract.',
        mimeType: 'application/json',
      },
    ],
  }));
  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const text = readNotebookResource(request.params.uri);
    if (text === null) throw new Error(`Resource not found: ${request.params.uri}`);
    return { contents: [{ uri: request.params.uri, mimeType: 'application/json', text }] };
  });
  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: [
      {
        name: 'notebook-workflow',
        description: 'Guided notebook editing workflow',
        arguments: [{ name: 'goal', description: 'Notebook task goal', required: true }],
      },
    ],
  }));
  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    if (request.params.name !== 'notebook-workflow') {
      throw new Error(`Prompt not found: ${request.params.name}`);
    }
    const goal = (request.params.arguments?.['goal'] as string | undefined) ?? '<goal>';
    return {
      description: 'Guided notebook editing workflow',
      messages: [
        {
          role: 'user' as const,
          content: {
            type: 'text' as const,
            text: `Goal: ${goal}\nUse notebook_read/write_cell/validate/convert inside workspace; never inline base64.`,
          },
        },
      ],
    };
  });
  return server;
}

export async function startNotebookMcpServer(
  options: NotebookMcpServerOptions = {}
): Promise<McpServer> {
  const server = createNotebookMcpServer(options);
  await server.connect(new StdioServerTransport());
  return server;
}

if (import.meta.main) {
  startNotebookMcpServer().catch((error) => {
    // eslint-disable-next-line no-console
    console.error(
      '[notebook-mcp] failed to start:',
      error instanceof Error ? error.message : String(error)
    );
    process.exit(1);
  });
}
