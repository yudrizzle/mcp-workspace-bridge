import { Workspace, ToolError } from "./workspace.js";
import { TOOL_DEFINITIONS, validateArgs, createToolHandlers } from "./tools.js";

const VERSION = "0.1.0";
const LATEST_PROTOCOL = "2025-06-18";
const SUPPORTED_PROTOCOLS = new Set(["2024-11-05", "2025-03-26", LATEST_PROTOCOL]);

export class BridgeServer {
  constructor({ root, name = "workspace", logger = (line) => process.stderr.write(`${line}\n`) }) {
    this.workspace = new Workspace({ root, name });
    this.logger = logger;
    this.handlers = createToolHandlers(this.workspace);
    this.initialized = false;
    this.transport = undefined;
  }

  attach(transport) {
    this.transport = transport;
    transport.onmessage = (message) => {
      this.handle(message).catch((error) => this.logger(`[mcp-workspace-bridge] handler failure: ${error?.stack ?? error}`));
    };
    transport.onerror = (error) => {
      this.logger(`[mcp-workspace-bridge] transport error: ${error.message}`);
      transport.send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    };
  }

  #reply(id, result) {
    this.transport.send({ jsonrpc: "2.0", id, result });
  }

  #error(id, code, message) {
    this.transport.send({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  }

  async handle(message) {
    if (!message || typeof message !== "object" || Array.isArray(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      this.#error(message?.id, -32600, "Invalid Request");
      return;
    }
    const isNotification = !Object.prototype.hasOwnProperty.call(message, "id");
    if (isNotification) {
      if (message.method === "notifications/initialized") this.initialized = true;
      return;
    }
    const { id, method, params } = message;
    try {
      if (method === "initialize") {
        const requested = params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOLS.has(requested) ? requested : LATEST_PROTOCOL;
        const result = {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "mcp-workspace-bridge", title: "Workspace Bridge", version: VERSION },
          instructions:
            "Read-only tools for a scoped workspace. All paths are relative to the workspace root. Binary, oversized, symlinked, and credential-like files are excluded by default.",
        };
        this.#reply(id, result);
        return;
      }
      if (method === "ping") {
        this.#reply(id, {});
        return;
      }
      if (method === "tools/list") {
        if (!this.initialized) {
          this.#error(id, -32002, "Server not initialized");
          return;
        }
        this.#reply(id, { tools: TOOL_DEFINITIONS });
        return;
      }
      if (method === "tools/call") {
        if (!this.initialized) {
          this.#error(id, -32002, "Server not initialized");
          return;
        }
        if (!params || typeof params !== "object" || typeof params.name !== "string") {
          this.#error(id, -32602, "Invalid params: name is required");
          return;
        }
        const definition = TOOL_DEFINITIONS.find((tool) => tool.name === params.name);
        const handler = this.handlers[params.name];
        if (!definition || !handler) {
          this.#error(id, -32602, `Unknown tool: ${params.name}`);
          return;
        }
        const validationError = validateArgs(definition.inputSchema, params.arguments);
        if (validationError) {
          this.#error(id, -32602, `Invalid params: ${validationError}`);
          return;
        }
        try {
          const data = await handler(params.arguments ?? {});
          this.#reply(id, {
            content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
            isError: false,
          });
        } catch (error) {
          if (error instanceof ToolError) {
            this.#reply(id, {
              content: [{ type: "text", text: `Error (${error.code}): ${error.message}` }],
              isError: true,
            });
          } else {
            this.logger(`[mcp-workspace-bridge] unexpected tool error: ${error?.stack ?? error}`);
            this.#reply(id, {
              content: [{ type: "text", text: "Error (INTERNAL): The tool could not complete the request." }],
              isError: true,
            });
          }
        }
        return;
      }
      this.#error(id, -32601, `Method not found: ${method}`);
    } catch (error) {
      this.logger(`[mcp-workspace-bridge] request failure: ${error?.stack ?? error}`);
      this.#error(id, -32603, "Internal error");
    }
  }
}
