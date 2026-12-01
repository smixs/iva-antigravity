import type { Readable, Writable } from "node:stream";

export type JsonSchema = Record<string, unknown>;

export type McpToolDefinition = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
};

export type McpToolResult = {
  readonly content: readonly { readonly type: "text"; readonly text: string }[];
  readonly isError?: boolean;
};

export type McpToolHandler = (
  args: Readonly<Record<string, unknown>>,
) => Promise<McpToolResult>;

export type McpServerOptions = {
  readonly name: string;
  readonly version: string;
  readonly tools: readonly McpToolDefinition[];
  readonly callTool: (
    name: string,
    args: Readonly<Record<string, unknown>>,
  ) => Promise<McpToolResult>;
  readonly input?: Readable;
  readonly output?: Writable;
  readonly onClose?: () => Promise<void> | void;
};

const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
]);
const DEFAULT_PROTOCOL_VERSION = "2024-11-05";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Minimal zero-dependency MCP JSON-RPC 2.0 server over stdio.
 * Speaks standard line-delimited JSON-RPC matching `@modelcontextprotocol/sdk`
 * (used by Iva's built-in MCP proxy).
 */
export function startMcpStdioServer(options: McpServerOptions): {
  readonly done: Promise<void>;
} {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  let buffer = "";
  let closed = false;

  const write = (message: Record<string, unknown>): void => {
    if (closed) return;
    output.write(`${JSON.stringify(message)}\n`);
  };

  const replyResult = (id: string | number, result: unknown): void => {
    write({ jsonrpc: "2.0", id, result });
  };

  const replyError = (
    id: string | number | null,
    code: number,
    message: string,
  ): void => {
    write({ jsonrpc: "2.0", id, error: { code, message } });
  };

  const handleMessage = async (raw: unknown): Promise<void> => {
    if (!isRecord(raw)) return;
    const method = typeof raw.method === "string" ? raw.method : "";
    const hasId = typeof raw.id === "number" || typeof raw.id === "string";
    const id = hasId ? (raw.id as number | string) : null;

    if (!method) return;

    // Notifications require no response.
    if (id === null) {
      return;
    }

    if (method === "initialize") {
      const requested =
        isRecord(raw.params) && typeof raw.params.protocolVersion === "string"
          ? raw.params.protocolVersion
          : DEFAULT_PROTOCOL_VERSION;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested)
        ? requested
        : DEFAULT_PROTOCOL_VERSION;
      replyResult(id, {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: options.name, version: options.version },
      });
      return;
    }

    if (method === "ping") {
      replyResult(id, {});
      return;
    }

    if (method === "tools/list") {
      replyResult(id, { tools: options.tools });
      return;
    }

    if (method === "tools/call") {
      const params = isRecord(raw.params) ? raw.params : {};
      const name = typeof params.name === "string" ? params.name : "";
      const args = isRecord(params.arguments) ? params.arguments : {};
      if (!name) {
        replyError(id, -32602, "tools/call requires a string tool name");
        return;
      }
      try {
        const result = await options.callTool(name, args);
        replyResult(id, result);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        replyResult(id, {
          isError: true,
          content: [{ type: "text", text: message }],
        });
      }
      return;
    }

    replyError(id, -32601, `Method not found: ${method}`);
  };

  const inFlight = new Set<Promise<void>>();

  input.setEncoding("utf8");
  input.on("data", (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const nl = buffer.indexOf("\n");
      if (nl < 0) return;
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        replyError(null, -32700, "Parse error");
        continue;
      }
      const task = handleMessage(parsed).finally(() => {
        inFlight.delete(task);
      });
      inFlight.add(task);
    }
  });

  const done = new Promise<void>((resolveDone) => {
    const finish = async () => {
      if (closed) return;
      await Promise.allSettled([...inFlight]);
      closed = true;
      await options.onClose?.();
      resolveDone();
    };
    input.once("end", () => void finish());
    input.once("close", () => void finish());
  });

  return { done };
}
