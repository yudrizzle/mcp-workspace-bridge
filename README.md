<div align="center">

# mcp-workspace-bridge

**A small, auditable MCP server that gives AI assistants read-only access to a workspace.**

Zero runtime dependencies · Node.js 20+ · root-confined · stdio transport

[![CI](https://github.com/yudrizzle/mcp-workspace-bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/yudrizzle/mcp-workspace-bridge/actions/workflows/ci.yml)
[![Node.js 20+](https://img.shields.io/badge/node-%E2%89%A520-3c873a?logo=node.js&logoColor=white)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-38bdf8.svg)](LICENSE)

</div>

---

## Why this exists

Giving an agent a shell or a filesystem root is a large, hard-to-review capability. Most coding-assistant tasks start with a much smaller need: *look around, read a file, find where something is mentioned*.

`mcp-workspace-bridge` packages exactly those three capabilities behind the [Model Context Protocol](https://modelcontextprotocol.io/). It is intentionally narrow so that the trust boundary fits in a few files you can read in one sitting.

```text
┌──────────────────┐    JSON-RPC 2.0 over stdio   ┌──────────────────────┐    fs.*    ┌─────────────┐
│   MCP client     │ ───────────────────────────► │ mcp-workspace-bridge │ ─────────► │  workspace  │
│  (agent / IDE)   │ ◄─────────────────────────── │   3 read-only tools  │ ◄───────── │    root     │
└──────────────────┘     newline-delimited JSON  └──────────────────────┘            └─────────────┘
```

## Tools

| Tool | What it does | Boundaries |
| --- | --- | --- |
| `list_directory` | Lists a directory tree with file sizes | Depth 1–4, 500 entries, skips ignored dirs, never follows symlinks |
| `read_text` | Reads UTF-8 text with line numbers and pagination | Max 256 KiB, 400 lines per call, binary/secret-like files refused |
| `search_text` | Literal text search returning file, line, and matching context | Max 100 results, 512 KiB per file, max 5,000 candidate files inspected |

All paths are **relative to the configured workspace root**. Responses are structured JSON serialized into MCP `text` content so they are easy for a model to consume and for a human to audit.

## Quick start

Requires Node.js 20 or newer. There is nothing to install.

```bash
git clone https://github.com/yudrizzle/mcp-workspace-bridge.git
cd mcp-workspace-bridge
node bin/mcp-workspace-bridge.js --root /absolute/path/to/your/workspace
```

On Windows PowerShell:

```powershell
node .\bin\mcp-workspace-bridge.js --root D:\path\to\workspace
```

The process speaks newline-delimited JSON-RPC on stdin/stdout. A one-line smoke test:

```bash
echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"shell","version":"1.0"}}}' | node bin/mcp-workspace-bridge.js --root .
```

### Connect an MCP client

Use the absolute path to the entry point on your machine. This is the standard `mcpServers` shape used by desktop and editor clients that launch stdio servers:

```json
{
  "mcpServers": {
    "workspace": {
      "command": "node",
      "args": [
        "/absolute/path/to/mcp-workspace-bridge/bin/mcp-workspace-bridge.js",
        "--root",
        "/absolute/path/to/your/workspace",
        "--name",
        "my-project"
      ]
    }
  }
}
```

Or expose the CLI on your `PATH` with `npm link`, then use `"command": "mcp-workspace-bridge"`.

### CLI options

```text
--root <dir>    Workspace boundary. Defaults to MCP_WORKSPACE_ROOT, then the current directory.
--name <label>  Friendly workspace name included in responses.
--help          Show help.
--version       Print version.
```

Only the root directory is in scope. Restart the server to change it.

## Protocol support

- Transport: stdio, one JSON-RPC 2.0 message per line.
- Protocol versions: `2024-11-05`, `2025-03-26`, `2025-06-18`. The server echoes a requested supported version and otherwise negotiates `2025-06-18`.
- Lifecycle: `initialize`, `notifications/initialized`, `ping`.
- Tools: `tools/list`, `tools/call`.
- Errors: standard JSON-RPC errors for malformed requests, unknown methods/tools, and invalid arguments; MCP tool results with `isError: true` for runtime policy refusals (for example, a traversal attempt).
- `stdout` carries protocol frames only. Diagnostics go to `stderr`.

Example tool call after initialization:

```json
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"search_text","arguments":{"query":"retryPolicy","path":"src","max_results":10}}}
```

## Security model

This is a **capability reduction boundary for a cooperative local agent**, not an operating-system sandbox. The server runs with your user account's permissions.

- **Read-only by construction.** No write, move, execute, shell, or network tools exist.
- **Segment validation first.** Absolute paths, drive paths, UNC paths, `..` segments, NUL bytes, and Windows alternate data streams (`:`) are rejected before filesystem access.
- **Real-path confinement.** Existing paths are canonicalized with `fs.realpath`, then checked again against the canonical root, so a symlink cannot redirect a read outside the workspace.
- **No symlink traversal.** Directory listing shows symlink entries without following them; recursive search ignores them.
- **Default-deny for secrets.** `.env*`, `.npmrc`, `.pypirc`, `.netrc`, `.git-credentials`, common private-key names, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, and some cloud credential names are refused in both read and search paths and omitted from listings.
- **Binary and oversized input limits.** Images, archives, executables, and NUL-containing content are not decoded. Per-call byte, line, depth, entry, and result limits bound output.
- **Noise reduction.** `.git`, `node_modules`, virtualenvs, build outputs, caches, and similar generated folders are skipped.

Do **not** point this at a directory containing files that an arbitrary remote user should never be able to social-engineer into disclosure. The denylist reduces accidental exposure; it is not a substitute for file permissions or isolating secrets outside the workspace.

## Tests

```bash
npm test
npm run check
```

The suite has 14 tests across two layers:

- `tests/workspace.test.js` — path traversal, real-path escape through a symlink, secret/binary refusal, pagination, search scoping, truncation, ignored folders.
- `tests/server.test.js` — spawns the real CLI and checks the MCP handshake, notification handling, tool discovery, successful calls, invalid params, and policy errors over stdio.

## Project layout

```text
bin/mcp-workspace-bridge.js   executable entry point
src/cli.js                    argument parsing and process lifecycle
src/stdio.js                  newline-delimited JSON transport
src/server.js                 MCP lifecycle + JSON-RPC dispatch
src/tools.js                  tool contracts and input validation
src/workspace.js              path confinement, filesystem capabilities, limits
tests/                        unit + end-to-end tests (node:test)
```

## Design notes

The goal is a server small enough to audit, not a general-purpose filesystem MCP. Likely next increments are an opt-in config file for extra ignored paths, additional read-only tools (for example git status), and multi-root workspaces. Each should preserve the same rule: capabilities are explicit and bounded.

## License

[MIT](LICENSE) © 2026 Yu
