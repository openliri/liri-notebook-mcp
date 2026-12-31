import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  NOTEBOOK_MCP_TOOL_NAMES,
  executeNotebookMcpTool,
  getNotebookMcpToolDefinitions,
} from '@openliri/notebook-mcp/server';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'notebook-mcp-'));
  dirs.push(dir);
  return dir;
}

function text(result: { content: unknown }): string {
  const first = Array.isArray(result.content) ? result.content[0] : undefined;
  return first && typeof first === 'object' && 'text' in first
    ? String((first as { text?: unknown }).text ?? '')
    : '';
}

describe('notebook-mcp', () => {
  it('exposes notebook tool contracts', () => {
    const defs = getNotebookMcpToolDefinitions();
    expect(defs.map((def) => def.name)).toEqual([...NOTEBOOK_MCP_TOOL_NAMES]);
    for (const def of defs) {
      expect(def.description?.length ?? 0).toBeLessThanOrEqual(800);
      expect(def.inputSchema.type).toBe('object');
    }
  });

  it('writes, reads, validates, converts and rejects workspace escape', async () => {
    const dir = workspace();
    const nb = join(dir, 'demo.ipynb');
    writeFileSync(
      nb,
      JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [] })
    );

    const appended = await executeNotebookMcpTool(
      'notebook_write_cell',
      { path: 'demo.ipynb', source: '# Hi\nprint(1)', cellType: 'code' },
      { workspaceRoot: dir }
    );
    expect(appended.isError).not.toBe(true);
    const written = JSON.parse(readFileSync(nb, 'utf8')) as {
      cells: Array<{ cell_type: string; source: string }>;
    };
    expect(written.cells).toHaveLength(1);
    expect(written.cells[0].cell_type).toBe('code');
    expect(written.cells[0].source).toContain('print(1)');

    const read = await executeNotebookMcpTool(
      'notebook_read',
      { path: 'demo.ipynb' },
      { workspaceRoot: dir }
    );
    expect(JSON.parse(text(read)).data.cells[0].source).toContain('print(1)');

    const validated = await executeNotebookMcpTool(
      'notebook_validate',
      { path: 'demo.ipynb' },
      { workspaceRoot: dir }
    );
    expect(JSON.parse(text(validated)).data.valid).toBe(true);

    const converted = await executeNotebookMcpTool(
      'notebook_convert',
      { path: 'demo.ipynb' },
      { workspaceRoot: dir }
    );
    expect(converted.isError).not.toBe(true);
    expect(existsSync(join(dir, 'demo.md'))).toBe(true);
    expect(readFileSync(join(dir, 'demo.md'), 'utf8')).toContain('```python');

    const escaped = await executeNotebookMcpTool(
      'notebook_write_cell',
      { path: '../escape.ipynb', source: 'x' },
      { workspaceRoot: dir }
    );
    expect(escaped.isError).toBe(true);
    expect(JSON.parse(text(escaped)).failureKind).toBe('workspace_escape');
  });

  it('returns invalid_tool for unknown tool', async () => {
    const result = await executeNotebookMcpTool('not_bool', {});
    expect(result.isError).toBe(true);
    expect(JSON.parse(text(result)).failureKind).toBe('invalid_tool');
  });
});
