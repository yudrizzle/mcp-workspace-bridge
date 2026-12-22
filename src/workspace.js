import fs from "node:fs/promises";
import path from "node:path";

const IGNORED_DIRECTORIES = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  ".nuxt",
  "dist",
  "build",
  "coverage",
  "target",
  ".cache",
]);

const BINARY_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".pdf",
  ".zip", ".gz", ".tar", ".7z", ".rar", ".exe", ".dll", ".so", ".dylib",
  ".wasm", ".class", ".jar", ".pyc", ".o", ".a", ".bin", ".mp3", ".mp4",
  ".mov", ".avi", ".wav", ".woff", ".woff2", ".ttf", ".otf", ".eot",
  ".sqlite", ".sqlite3", ".db", ".lockb",
]);

const SECRET_NAMES = new Set([
  ".env", ".npmrc", ".pypirc", ".netrc", ".git-credentials", ".htpasswd",
  ".dockercfg", "credentials", "credentials.json", "secrets.json",
  "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519",
]);

const SECRET_EXTENSIONS = new Set([".pem", ".key", ".p12", ".pfx", ".jks", ".keystore"]);
const READ_LIMIT_BYTES = 256 * 1024;
const SEARCH_FILE_LIMIT_BYTES = 512 * 1024;
const MAX_SEARCH_FILES = 5_000;
const DEFAULT_IGNORE_CASE = false;

export class ToolError extends Error {
  constructor(message, code = "TOOL_ERROR") {
    super(message);
    this.name = "ToolError";
    this.code = code;
  }
}

export class Workspace {
  #realRoot;

  constructor({ root, name = "workspace" }) {
    this.configuredRoot = root;
    this.name = name;
  }

  async initialize() {
    this.#realRoot = await fs.realpath(this.configuredRoot);
    const stat = await fs.stat(this.#realRoot);
    if (!stat.isDirectory()) throw new Error(`Workspace root is not a directory: ${this.#realRoot}`);
    this.root = this.#realRoot;
  }

  /** Validate a user-supplied relative path without touching the filesystem. */
  normalizeRelative(input = ".") {
    if (typeof input !== "string" || input.includes("\0")) {
      throw new ToolError("Path must be a string without NUL bytes", "INVALID_PATH");
    }
    const raw = input.trim();
    if (!raw || raw === ".") return ".";
    if (path.isAbsolute(raw) || /^[a-zA-Z]:/.test(raw) || raw.startsWith("\\\\")) {
      throw new ToolError("Absolute paths are not allowed; use a path relative to the workspace root", "OUTSIDE_WORKSPACE");
    }
    const segments = raw.replaceAll("\\", "/").split("/").filter((part) => part && part !== ".");
    if (segments.length === 0) return ".";
    for (const segment of segments) {
      if (segment === "..") throw new ToolError("Parent traversal is not allowed", "OUTSIDE_WORKSPACE");
      if (segment.includes(":")) throw new ToolError("Alternate data streams are not allowed", "INVALID_PATH");
    }
    return segments.join("/");
  }

  #assertInside(realPath) {
    const relative = path.relative(this.#realRoot, realPath);
    if (relative === "") return;
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new ToolError("Resolved path escapes the workspace root", "OUTSIDE_WORKSPACE");
    }
  }

  /** Resolve an existing path and re-check it after following symlinks. */
  async resolveExisting(input = ".", { expect = "any" } = {}) {
    const relative = this.normalizeRelative(input);
    const lexical = path.resolve(this.#realRoot, ...relative.split("/"));
    this.#assertInside(lexical);
    let real;
    try {
      real = await fs.realpath(lexical);
    } catch (error) {
      if (error?.code === "ENOENT") throw new ToolError(`Path not found: ${relative}`, "NOT_FOUND");
      throw error;
    }
    this.#assertInside(real);
    const stat = await fs.stat(real);
    if (expect === "file" && !stat.isFile()) throw new ToolError(`Not a regular file: ${relative}`, "NOT_A_FILE");
    if (expect === "directory" && !stat.isDirectory()) throw new ToolError(`Not a directory: ${relative}`, "NOT_A_DIRECTORY");
    return { relative, real, stat };
  }

  #relativeFromRoot(absolutePath) {
    const relative = path.relative(this.#realRoot, absolutePath);
    return relative === "" ? "." : relative.split(path.sep).join("/");
  }

  isSecretName(name) {
    const lower = name.toLowerCase();
    if (lower.startsWith(".env.")) return true;
    if (lower.startsWith("secrets.") && !lower.endsWith(".example")) return true;
    if (lower.includes("service-account") && lower.endsWith(".json")) return true;
    return SECRET_NAMES.has(lower) || SECRET_EXTENSIONS.has(path.extname(lower));
  }

  isIgnoredDirectory(name) {
    return IGNORED_DIRECTORIES.has(name);
  }

  isLikelyBinary(name) {
    return BINARY_EXTENSIONS.has(path.extname(name).toLowerCase());
  }

  async #readTextCandidate(realPath, name, maxBytes) {
    if (this.isSecretName(name)) throw new ToolError("Access to credential-like files is blocked", "BLOCKED_FILE");
    if (this.isLikelyBinary(name)) throw new ToolError("Binary files are not readable through this tool", "NOT_TEXT");
    const handle = await fs.open(realPath, "r");
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw new ToolError("Not a regular file", "NOT_A_FILE");
      if (stat.size > maxBytes) throw new ToolError(`File exceeds the ${maxBytes}-byte limit`, "FILE_TOO_LARGE");
      const buffer = Buffer.alloc(stat.size);
      await handle.read(buffer, 0, stat.size, 0);
      if (buffer.includes(0)) throw new ToolError("Binary content detected (NUL byte)", "NOT_TEXT");
      return buffer.toString("utf8");
    } finally {
      await handle.close();
    }
  }

  async listDirectory({ path: relPath = ".", depth = 1 } = {}) {
    const { real } = await this.resolveExisting(relPath, { expect: "directory" });
    const entries = [];
    let truncated = false;
    const maxEntries = 500;

    const walk = async (dir, currentDepth) => {
      if (currentDepth > depth || truncated) return;
      let dirents;
      try {
        dirents = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      dirents.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
      for (const entry of dirents) {
        if (entries.length >= maxEntries) {
          truncated = true;
          return;
        }
        const full = path.join(dir, entry.name);
        const relative = this.#relativeFromRoot(full);
        if (entry.isSymbolicLink()) {
          entries.push({ path: relative, type: "symlink" });
          continue;
        }
        if (entry.isDirectory()) {
          if (this.isIgnoredDirectory(entry.name)) continue;
          entries.push({ path: relative, type: "directory" });
          if (currentDepth < depth) await walk(full, currentDepth + 1);
        } else if (entry.isFile()) {
          if (this.isSecretName(entry.name)) continue;
          let size;
          try { size = (await fs.stat(full)).size; } catch { continue; }
          entries.push({ path: relative, type: "file", size });
        }
      }
    };

    await walk(real, 1);
    return {
      workspace: this.name,
      path: this.#relativeFromRoot(real),
      depth,
      entries,
      truncated,
    };
  }

  async readText({ path: relPath, start_line: startLine = 1, end_line: endLine } = {}) {
    if (relPath === undefined) throw new ToolError("path is required", "INVALID_ARGUMENT");
    const { real, relative } = await this.resolveExisting(relPath, { expect: "file" });
    const name = path.basename(real);
    const content = await this.#readTextCandidate(real, name, READ_LIMIT_BYTES);
    const lines = content.length === 0 ? [] : content.split(/\r?\n/);
    // A trailing newline should not show up as a phantom numbered line.
    if (lines.length > 0 && lines.at(-1) === "" && content.endsWith("\n")) lines.pop();
    const total = lines.length;
    if (!Number.isInteger(startLine) || startLine < 1) throw new ToolError("start_line must be an integer >= 1", "INVALID_ARGUMENT");
    if (endLine !== undefined && (!Number.isInteger(endLine) || endLine < startLine)) {
      throw new ToolError("end_line must be an integer >= start_line", "INVALID_ARGUMENT");
    }
    if (total === 0) {
      return { path: relative === "." ? name : relative, total_lines: 0, start_line: 1, end_line: 0, has_more: false, text: "" };
    }
    if (startLine > total) throw new ToolError(`start_line ${startLine} exceeds total lines (${total})`, "INVALID_ARGUMENT");
    const last = Math.min(endLine ?? total, startLine + 399, total);
    const selected = lines.slice(startLine - 1, last);
    const numbered = selected.map((line, index) => `${String(startLine + index).padStart(5, " ")} | ${line}`).join("\n");
    return {
      path: relative === "." ? name : relative,
      total_lines: total,
      start_line: startLine,
      end_line: last,
      has_more: last < total,
      text: numbered,
    };
  }

  async searchText({ query, path: relPath = ".", max_results: maxResults = 20, case_sensitive: caseSensitive = DEFAULT_IGNORE_CASE } = {}) {
    if (typeof query !== "string" || query.length === 0) throw new ToolError("query must be a non-empty string", "INVALID_ARGUMENT");
    if (query.length > 200) throw new ToolError("query must be at most 200 characters", "INVALID_ARGUMENT");
    if (query.includes("\0")) throw new ToolError("query contains a forbidden NUL byte", "INVALID_ARGUMENT");
    const target = await this.resolveExisting(relPath, { expect: "any" });
    const needle = caseSensitive ? query : query.toLowerCase();
    const matches = [];
    let truncated = false;
    let filesScanned = 0;

    const scanFile = async (file) => {
      if (truncated || filesScanned >= MAX_SEARCH_FILES) {
        if (filesScanned >= MAX_SEARCH_FILES) truncated = true;
        return;
      }
      const name = path.basename(file);
      if (this.isSecretName(name) || this.isLikelyBinary(name)) return;
      filesScanned += 1;
      let text;
      try {
        text = await this.#readTextCandidate(file, name, SEARCH_FILE_LIMIT_BYTES);
      } catch {
        return; // unreadable, oversized, or binary: skip quietly during search
      }
      const lines = text.split(/\r?\n/);
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        const haystack = caseSensitive ? line : line.toLowerCase();
        if (!haystack.includes(needle)) continue;
        if (matches.length >= maxResults) {
          truncated = true;
          return;
        }
        matches.push({
          path: this.#relativeFromRoot(file),
          line: index + 1,
          text: line.trim().slice(0, 240),
        });
      }
    };

    const walk = async (dir) => {
      if (truncated) return;
      let dirents;
      try { dirents = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      dirents.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of dirents) {
        if (truncated) return;
        const full = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (!this.isIgnoredDirectory(entry.name)) await walk(full);
        } else if (entry.isFile()) {
          await scanFile(full);
        }
      }
    };

    if (target.stat.isFile()) {
      if (this.normalizeRelative(relPath) === ".") {
        await scanFile(target.real);
      } else {
        await scanFile(target.real);
      }
    } else {
      await walk(target.real);
    }
    return {
      query,
      case_sensitive: caseSensitive,
      matches,
      truncated,
      files_scanned: filesScanned,
    };
  }
}
