export const TOOL_DEFINITIONS = [
  {
    name: "list_directory",
    description:
      "List files and directories inside the workspace. Read-only. Symlinks are reported but never followed; credential-like files and dependency/build folders are hidden.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        path: {
          type: "string",
          description: "Directory relative to the workspace root. Defaults to '.'.",
          default: ".",
          maxLength: 512,
        },
        depth: {
          type: "integer",
          description: "Recursion depth from 1 to 4. Defaults to 1.",
          minimum: 1,
          maximum: 4,
          default: 1,
        },
      },
    },
  },
  {
    name: "read_text",
    description:
      "Read a UTF-8 text file inside the workspace with line numbers and pagination. Read-only; files above 256 KiB, binary files, and credential-like files are refused.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["path"],
      properties: {
        path: {
          type: "string",
          description: "File path relative to the workspace root.",
          minLength: 1,
          maxLength: 512,
        },
        start_line: {
          type: "integer",
          description: "First 1-based line to return. Defaults to 1.",
          minimum: 1,
          default: 1,
        },
        end_line: {
          type: "integer",
          description: "Last 1-based line to return, inclusive. At most 400 lines are returned per call.",
          minimum: 1,
        },
      },
    },
  },
  {
    name: "search_text",
    description:
      "Search for a literal text string inside workspace files. Read-only. Skips binary, oversized, credential-like, symlinked, ignored, and dependency/build files. Returns bounded context lines.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: {
        query: {
          type: "string",
          description: "Literal text to find (not a regular expression).",
          minLength: 1,
          maxLength: 200,
        },
        path: {
          type: "string",
          description: "Optional relative file or directory to search. Defaults to the workspace root.",
          default: ".",
          maxLength: 512,
        },
        max_results: {
          type: "integer",
          description: "Maximum number of matching lines to return (1-100). Defaults to 20.",
          minimum: 1,
          maximum: 100,
          default: 20,
        },
        case_sensitive: {
          type: "boolean",
          description: "Use case-sensitive matching. Defaults to false.",
          default: false,
        },
      },
    },
  },
];

/** Returns an error string when args do not satisfy the deliberately small JSON Schema subset. */
export function validateArgs(schema, rawArgs) {
  if (rawArgs === undefined || rawArgs === null) rawArgs = {};
  if (typeof rawArgs !== "object" || Array.isArray(rawArgs)) return "arguments must be an object";
  for (const key of Object.keys(rawArgs)) {
    if (!(key in schema.properties)) return `unknown argument: ${key}`;
  }
  for (const required of schema.required ?? []) {
    if (!(required in rawArgs)) return `missing required argument: ${required}`;
  }
  for (const [key, spec] of Object.entries(schema.properties)) {
    if (!(key in rawArgs)) continue;
    const value = rawArgs[key];
    if (spec.type === "string") {
      if (typeof value !== "string") return `${key} must be a string`;
      if (spec.minLength !== undefined && value.length < spec.minLength) return `${key} is too short`;
      if (spec.maxLength !== undefined && value.length > spec.maxLength) return `${key} is too long`;
    } else if (spec.type === "integer") {
      if (!Number.isInteger(value)) return `${key} must be an integer`;
      if (spec.minimum !== undefined && value < spec.minimum) return `${key} must be >= ${spec.minimum}`;
      if (spec.maximum !== undefined && value > spec.maximum) return `${key} must be <= ${spec.maximum}`;
    } else if (spec.type === "boolean") {
      if (typeof value !== "boolean") return `${key} must be a boolean`;
    }
  }
  return null;
}

export function createToolHandlers(workspace) {
  return {
    list_directory: (args) => workspace.listDirectory(args),
    read_text: (args) => workspace.readText(args),
    search_text: (args) => workspace.searchText(args),
  };
}
