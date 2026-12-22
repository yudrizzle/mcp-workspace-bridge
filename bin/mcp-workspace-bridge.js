#!/usr/bin/env node
import { main } from "../src/cli.js";

main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`mcp-workspace-bridge: ${error?.message ?? error}\n`);
  process.exitCode = 1;
});
