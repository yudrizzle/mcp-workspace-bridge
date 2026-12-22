import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bin = path.join(projectRoot, "bin", "mcp-workspace-bridge.js");

let tmp;
let child;
let nextId = 1;
const pending = new Map();

before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-bridge-e2e-"));
  await fs.writeFile(path.join(tmp, "hello.md"), "One\nTwo\nThree\n");
  child = spawn(process.execPath, [bin, "--root", tmp, "--name", "e2e"], { stdio: ["pipe", "pipe", "pipe"] });
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const message = JSON.parse(line);
    if (message.id !== undefined && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  });
  child.stderr.resume();
});

after(async () => {
  child.stdin.end();
  await new Promise((resolve) => child.once("exit", resolve));
  await fs.rm(tmp, { recursive: true, force: true });
});

function send(method, params) {
  const id = nextId++;
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 5000);
    pending.set(id, (message) => {
      clearTimeout(timer);
      resolve(message);
    });
  });
}

test("handshake negotiates a supported protocol version", async () => {
  const response = await send("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" },
  });
  assert.equal(response.result.protocolVersion, "2024-11-05");
  assert.equal(response.result.serverInfo.name, "mcp-workspace-bridge");
  assert.equal(response.result.capabilities.tools.listChanged, false);
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  // Give the notification a tick to be processed before the next request.
  await new Promise((resolve) => setTimeout(resolve, 50));
});

test("ping returns an empty result object", async () => {
  const response = await send("ping");
  assert.deepEqual(response.result, {});
});

test("tools/list exposes three read-only tools", async () => {
  const response = await send("tools/list");
  assert.deepEqual(response.result.tools.map((tool) => tool.name).sort(), ["list_directory", "read_text", "search_text"]);
});

test("tools/call reads a file and returns structured text content", async () => {
  const response = await send("tools/call", { name: "read_text", arguments: { path: "hello.md", start_line: 2, end_line: 3 } });
  assert.equal(response.result.isError, false);
  const data = JSON.parse(response.result.content[0].text);
  assert.equal(data.text, "    2 | Two\n    3 | Three");
});

test("unknown arguments are rejected as invalid params", async () => {
  const response = await send("tools/call", { name: "search_text", arguments: { query: "One", regex: true } });
  assert.equal(response.error.code, -32602);
  assert.match(response.error.message, /unknown argument: regex/);
});

test("path traversal becomes a tool error, not a leaked file", async () => {
  const response = await send("tools/call", { name: "read_text", arguments: { path: "../outside.txt" } });
  assert.equal(response.result.isError, true);
  assert.match(response.result.content[0].text, /OUTSIDE_WORKSPACE/);
});

test("unknown tools and methods use standard JSON-RPC errors", async () => {
  const tool = await send("tools/call", { name: "delete_file", arguments: {} });
  assert.equal(tool.error.code, -32602);
  const method = await send("workspace/delete_everything");
  assert.equal(method.error.code, -32601);
});
