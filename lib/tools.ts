import {
  checkAntigravityStatus,
  closeAntigravitySession,
  discoverAntigravity,
  isGeminiModelId,
  listAntigravitySessions,
  runAntigravityPrompt,
  type AcpPromptResult,
} from "./acp-client.ts";
import {
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  type PluginConfig,
} from "./config.ts";
import type { McpToolDefinition, McpToolResult } from "./mcp-protocol.ts";

export const ANTIGRAVITY_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "antigravity_prompt",
    description:
      "Send a task or question to Google Antigravity via the official `agy acp` server using Gemini models. " +
      "Supports multi-turn sessions (`session_id`), model and thinking level selection, workspace paths, and image attachments.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["prompt"],
      properties: {
        prompt: {
          type: "string",
          description: "Task, question, or follow-up instruction for Antigravity.",
        },
        session_id: {
          type: "string",
          description:
            "Optional ACP session ID from a previous call to continue the same Antigravity conversation.",
        },
        model: {
          type: "string",
          description:
            "Optional Gemini model ID (e.g. gemini-4-neon, gemini-4-neon-high, gemini-4-carbon, gemini-4-hydrogen). Call antigravity_models for the live list.",
        },
        thinking_level: {
          type: "string",
          enum: ["low", "medium", "high", "xhigh"],
          description: "Optional thinking level supported by the chosen model.",
        },
        mode: {
          type: "string",
          enum: ["default", "accept-edits", "auto", "plan"],
          description: "Optional ACP session mode.",
        },
        cwd: {
          type: "string",
          description:
            "Optional working directory for the Antigravity session (defaults to AGY_WORKDIR or PLUGIN_DATA).",
        },
        add_dirs: {
          type: "array",
          items: { type: "string" },
          description: "Optional extra workspace directories passed via `agy acp --add-dir`.",
        },
        image_paths: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional local image file paths (png, jpg, jpeg, webp, gif; up to 4 files, 10 MB each) attached to the prompt.",
        },
        timeout_seconds: {
          type: "number",
          description: "Optional timeout for this turn in seconds (5 to 1800).",
        },
      },
    },
  },
  {
    name: "antigravity_models",
    description:
      "Discover live models, thinking levels, modes, and subscription tier advertised by the local official `agy acp` server.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        gemini_only: {
          type: "boolean",
          description:
            "When true (default), returns Gemini models (which Antigravity ACP enables for every client). Set false to see the full server list.",
        },
      },
    },
  },
  {
    name: "antigravity_sessions",
    description:
      "List recent Antigravity ACP sessions so you can resume an existing conversation with `antigravity_prompt`.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        cwd: {
          type: "string",
          description: "Optional working directory filter.",
        },
        limit: {
          type: "number",
          description: "Maximum number of sessions to return (default 20, max 100).",
        },
      },
    },
  },
  {
    name: "antigravity_close_session",
    description: "Close an Antigravity ACP session by ID.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["session_id"],
      properties: {
        session_id: {
          type: "string",
          description: "The ACP session ID to close.",
        },
      },
    },
  },
  {
    name: "antigravity_status",
    description:
      "Check whether the official `agy` CLI is installed, ACP handshake version, authentication status, subscription tier, and permission profile.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
];

function ok(text: string): McpToolResult {
  return { content: [{ type: "text", text }] };
}

function fail(text: string): McpToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

function optionalString(args: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new Error(`${key} must be a string`);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function optionalStringArray(
  args: Readonly<Record<string, unknown>>,
  key: string,
): string[] | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${key} must be an array of strings`);
  }
  return value.map((item) => item.trim()).filter(Boolean);
}

function optionalNumber(args: Readonly<Record<string, unknown>>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${key} must be a finite number`);
  }
  return value;
}

export function formatPromptResult(result: AcpPromptResult): string {
  const lines: string[] = [];
  if (result.text) {
    lines.push(result.text);
  } else {
    lines.push(`(Antigravity returned no text; stopReason=${result.stopReason})`);
  }

  lines.push("");
  lines.push("---");
  lines.push(`session_id: ${result.sessionId}`);
  lines.push(
    `model: ${result.model} | thinking: ${result.thinkingLevel} | mode: ${result.mode} | stop_reason: ${result.stopReason}`,
  );
  if (result.tier?.name) {
    lines.push(`tier: ${result.tier.name}`);
  }
  if (result.toolsUsed.length > 0) {
    lines.push("tools_used:");
    for (const tool of result.toolsUsed) {
      const parts = [tool.title, tool.kind ? `(${tool.kind})` : "", tool.status ? `[${tool.status}]` : ""].filter(
        Boolean,
      );
      lines.push(`- ${parts.join(" ")}`);
    }
  }
  if (result.permissionDenials > 0) {
    lines.push(
      `permission_denials: ${result.permissionDenials} (increase permissions via AGY_PERMISSIONS=autonomous if needed)`,
    );
  }
  if (result.usage) {
    const u = result.usage;
    const stats = [
      u.inputTokens !== undefined ? `in=${u.inputTokens}` : "",
      u.outputTokens !== undefined ? `out=${u.outputTokens}` : "",
      u.thoughtTokens !== undefined ? `thought=${u.thoughtTokens}` : "",
      u.cachedReadTokens !== undefined ? `cache_read=${u.cachedReadTokens}` : "",
      u.totalTokens !== undefined ? `total=${u.totalTokens}` : "",
    ].filter(Boolean);
    if (stats.length > 0) {
      lines.push(`usage: ${stats.join(", ")}`);
    }
  }
  return lines.join("\n");
}

export function createToolDispatcher(config: PluginConfig) {
  return async (
    name: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<McpToolResult> => {
    try {
      if (name === "antigravity_prompt") {
        const prompt = optionalString(args, "prompt");
        if (!prompt) return fail("prompt is required");
        const timeoutSeconds = optionalNumber(args, "timeout_seconds");
        const timeoutMs =
          timeoutSeconds !== undefined
            ? Math.max(
                MIN_TIMEOUT_MS,
                Math.min(MAX_TIMEOUT_MS, Math.trunc(timeoutSeconds * 1000)),
              )
            : config.timeoutMs;
        const result = await runAntigravityPrompt(config, {
          prompt,
          sessionId: optionalString(args, "session_id"),
          model: optionalString(args, "model"),
          thinkingLevel: optionalString(args, "thinking_level"),
          mode: optionalString(args, "mode"),
          cwd: optionalString(args, "cwd"),
          addDirs: optionalStringArray(args, "add_dirs"),
          imagePaths: optionalStringArray(args, "image_paths"),
          timeoutMs,
        });
        return ok(formatPromptResult(result));
      }

      if (name === "antigravity_models") {
        const geminiOnly = args.gemini_only === undefined ? true : Boolean(args.gemini_only);
        const { init, session } = await discoverAntigravity(config);
        const models = geminiOnly
          ? session.availableModels.filter((m) => isGeminiModelId(m.modelId))
          : session.availableModels;
        const modelOption = session.configOptions.find((opt) => opt.id === "model");
        const thinkingOption = session.configOptions.find((opt) => opt.id === "thought_level");
        const modeOption = session.configOptions.find((opt) => opt.id === "mode");

        const payload = {
          agent: init.agentInfo,
          tier: session.tier ?? null,
          currentModelId: session.currentModelId ?? modelOption?.currentValue ?? null,
          geminiOnly,
          models,
          thinkingLevels: thinkingOption?.options?.map((o) => o.value) ?? [],
          modes: modeOption?.options?.map((o) => o.value) ?? [],
        };
        return ok(JSON.stringify(payload, null, 2));
      }

      if (name === "antigravity_sessions") {
        const sessions = await listAntigravitySessions(config, {
          cwd: optionalString(args, "cwd"),
          limit: optionalNumber(args, "limit"),
        });
        return ok(JSON.stringify({ sessions }, null, 2));
      }

      if (name === "antigravity_close_session") {
        const sessionId = optionalString(args, "session_id");
        if (!sessionId) return fail("session_id is required");
        await closeAntigravitySession(config, sessionId);
        return ok(`Closed Antigravity session ${sessionId}.`);
      }

      if (name === "antigravity_status") {
        const status = await checkAntigravityStatus(config);
        return ok(JSON.stringify(status, null, 2));
      }

      return fail(`Unknown tool: ${name}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return fail(message);
    }
  };
}
