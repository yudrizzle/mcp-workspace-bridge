import { StringDecoder } from "node:string_decoder";

/**
 * Minimal newline-delimited JSON-RPC transport for MCP stdio.
 * stdout is reserved exclusively for protocol messages.
 */
export class StdioServerTransport {
  #input;
  #output;
  #decoder = new StringDecoder("utf8");
  #buffer = "";
  #closed = false;

  constructor(input, output) {
    this.#input = input;
    this.#output = output;
    this.onmessage = undefined;
    this.onerror = undefined;
    this.#input.on("data", (chunk) => this.#receive(chunk));
  }

  #receive(chunk) {
    if (this.#closed) return;
    this.#buffer += this.#decoder.write(chunk);
    let newline;
    while ((newline = this.#buffer.indexOf("\n")) !== -1) {
      const line = this.#buffer.slice(0, newline).trim();
      this.#buffer = this.#buffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        this.onerror?.(new Error("Invalid JSON on stdin"));
        continue;
      }
      this.onmessage?.(message);
    }
  }

  send(message) {
    if (this.#closed) throw new Error("Transport is closed");
    this.#output.write(`${JSON.stringify(message)}\n`);
  }

  async close() {
    if (this.#closed) return;
    this.#closed = true;
    const tail = (this.#buffer + this.#decoder.end()).trim();
    this.#buffer = "";
    if (tail) {
      try {
        this.onmessage?.(JSON.parse(tail));
      } catch {
        this.onerror?.(new Error("Invalid trailing JSON on stdin"));
      }
    }
    if (typeof this.#output.flush === "function") {
      await new Promise((resolve) => this.#output.flush(resolve));
    }
  }
}
