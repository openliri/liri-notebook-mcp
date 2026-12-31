# liri-notebook-mcp

Host-neutral Notebook MCP Server for Jupyter `.ipynb` files inside a host workspace.

## Tools

- `notebook_read` — read notebook cell types/index/source (binary outputs stripped)
- `notebook_write_cell` — append/update a code/markdown cell; workspace path enforced
- `notebook_convert` — convert `.ipynb` to Markdown artifact inside workspace
- `notebook_validate` — validate nbformat structure and return structured errors

## Run

```bash
bun install --frozen-lockfile
bun run typecheck
bun test
bun run smoke

# stdio
bun run packages/notebook-mcp/src/server.ts

# Streamable HTTP (default 127.0.0.1:3336/mcp)
MCP_HTTP_AUTH_TOKEN=dev-token \
NOTEBOOK_MCP_WORKSPACE_ROOT=/path/to/workspace \
  bun run packages/notebook-mcp/src/httpServer.ts
```

Workspace escape is rejected with structured `workspace_escape`; no inline base64.
Tool names/schema are pinned in `openliri/liri-mcp-contracts` (`notebook-mcp.json`).
