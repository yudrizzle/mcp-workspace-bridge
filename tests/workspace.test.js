import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Workspace, ToolError } from "../src/workspace.js";

let tmp;
let root;
let outside;
let workspace;

before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-bridge-test-"));
  root = path.join(tmp, "project");
  outside = path.join(tmp, "outside");
  await fs.mkdir(path.join(root, "src", "nested"), { recursive: true });
  await fs.mkdir(path.join(root, "node_modules", "pkg"), { recursive: true });
  await fs.mkdir(outside, { recursive: true });
  await fs.writeFile(path.join(root, "README.md"), "# Bridge\n\nHello World\nSecond line\nThird line\n");
  await fs.writeFile(path.join(root, "src", "app.js"), "export const name = 'bridge';\n// HELLO from code\n");
  await fs.writeFile(path.join(root, "src", "nested", "notes.txt"), "alpha\nbeta\n");
  await fs.writeFile(path.join(root, ".env"), "API_KEY=should-never-leak\n");
  await fs.writeFile(path.join(root, "node_modules", "pkg", "index.js"), "bridge should be ignored\n");
  await fs.writeFile(path.join(root, "binary.dat"), Buffer.from([98, 114, 105, 100, 103, 101, 0, 1, 2]));
  await fs.writeFile(path.join(outside, "secret.txt"), "outside workspace\n");
  workspace = new Workspace({ root, name: "fixture" });
  await workspace.initialize();
});

after(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

test("rejects traversal and absolute paths before filesystem access", () => {
  for (const bad of ["../outside/secret.txt", "src/../../outside", "/etc/passwd", "C:\\Windows\\win.ini", "src\\..\\..\\outside"]) {
    assert.throws(() => workspace.normalizeRelative(bad), (error) => error instanceof ToolError && error.code === "OUTSIDE_WORKSPACE");
  }
});

test("lists directories without ignored folders or credential files", async () => {
  const result = await workspace.listDirectory({ path: ".", depth: 2 });
  const paths = result.entries.map((entry) => entry.path);
  assert.ok(paths.includes("README.md"));
  assert.ok(paths.includes("src/app.js"));
  assert.ok(paths.includes("src/nested"));
  assert.ok(!paths.some((item) => item.includes("node_modules")));
  assert.ok(!paths.includes(".env"));
  assert.equal(result.workspace, "fixture");
  assert.equal(result.truncated, false);
});

test("reads paginated numbered UTF-8 text", async () => {
  const page = await workspace.readText({ path: "README.md", start_line: 3, end_line: 4 });
  assert.equal(page.start_line, 3);
  assert.equal(page.end_line, 4);
  assert.equal(page.total_lines, 5);
  assert.equal(page.has_more, true);
  assert.match(page.text, /^ {4}3 \| Hello World\n {4}4 \| Second line$/);
});

test("refuses credential-like and binary files", async () => {
  await assert.rejects(() => workspace.readText({ path: ".env" }), (error) => error.code === "BLOCKED_FILE");
  await assert.rejects(() => workspace.readText({ path: "binary.dat" }), (error) => error.code === "NOT_TEXT");
});

test("searches literal text, skips ignored folders, and honors case sensitivity", async () => {
  const insensitive = await workspace.searchText({ query: "hello" });
  assert.deepEqual(insensitive.matches.map((match) => match.path).sort(), ["README.md", "src/app.js"]);
  assert.equal(insensitive.case_sensitive, false);
  const sensitive = await workspace.searchText({ query: "HELLO", case_sensitive: true });
  assert.deepEqual(sensitive.matches.map((match) => match.path), ["src/app.js"]);
  const scoped = await workspace.searchText({ query: "bridge", path: "README.md" });
  assert.equal(scoped.matches.length, 1);
  assert.equal(scoped.matches[0].line, 1);
});

test("caps result count and flags truncation", async () => {
  const result = await workspace.searchText({ query: "line", max_results: 1 });
  assert.equal(result.matches.length, 1);
  assert.equal(result.truncated, true);
});

test("does not follow symlinks out of the workspace", async (t) => {
  const link = path.join(root, "escape-link");
  try {
    await fs.symlink(outside, link, "junction");
  } catch (error) {
    if (["EPERM", "EACCES", "ENOSYS"].includes(error.code)) return t.skip(`symlink unavailable: ${error.code}`);
    throw error;
  }
  await assert.rejects(() => workspace.readText({ path: "escape-link/secret.txt" }), (error) => error.code === "OUTSIDE_WORKSPACE");
  const listing = await workspace.listDirectory({ depth: 2 });
  assert.ok(listing.entries.some((entry) => entry.path === "escape-link" && entry.type === "symlink"));
  await fs.rm(link, { recursive: true, force: true });
  t.diagnostic("symlink escape denied");
});
