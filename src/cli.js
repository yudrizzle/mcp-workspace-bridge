import process from "node:process";
import { StdioServerTransport } from "./stdio.js";
import { BridgeServer } from "./server.js";

const HELP = `mcp-workspace-bridge

Usage:
  mcp-workspace-bridge --root <directory> [--name <label>]
  mcp-workspace-bridge --help

Options:
  --root <dir>   Workspace boundary. Defaults to MCP_WORKSPACE_ROOT or cwd.
  --name <label> Human-readable workspace label shown in tool descriptions.
  --help         Show this help.
  --version      Print the package version.

Transport: MCP over stdio (one JSON-RPC message per line).
Logs go to stderr so stdout stays machine-readable.
`;

function parseArgs(argv) {
  const options = { root: process.env.MCP_WORKSPACE_ROOT || process.cwd(), name: "workspace" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--version") options.version = true;
    else if (arg === "--root" || arg === "--name") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${arg} requires a value`);
      options[arg.slice(2)] = value;
      index += 1;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
}

export async function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write(HELP);
    return;
  }
  if (options.version) {
    process.stdout.write("0.1.0\n");
    return;
  }
  const server = new BridgeServer({ root: options.root, name: options.name });
  await server.workspace.initialize();
  const transport = new StdioServerTransport(process.stdin, process.stdout);
  server.attach(transport);
  process.stderr.write(`[mcp-workspace-bridge] ready root=${server.workspace.root} mode=read-only\n`);
  await new Promise((resolve) => {
    process.stdin.once("end", resolve);
    process.stdin.once("close", resolve);
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
  await transport.close();
}
