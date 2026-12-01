#!/usr/bin/env node
/**
 * Deterministic fake Antigravity ACP v1 server for credential-free tests.
 * Behavior can be steered via prompt keywords (`__AUTH_FAIL__`, `__PERMISSION__`, `__SLOW__`)
 * or environment flags (`FAKE_ACP_REQUIRE_AUTH=1`).
 */
import { writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const requireAuth = process.env.FAKE_ACP_REQUIRE_AUTH === "1";

if (process.env.FAKE_ACP_ENV_DUMP) {
  writeFileSync(
    process.env.FAKE_ACP_ENV_DUMP,
    JSON.stringify({ argv, envKeys: Object.keys(process.env).sort() }),
    "utf8",
  );
}

let buf = "";
let currentModel = "gemini-4-neon";
let currentThinking = "high";
let currentMode = "default";
const closedSessions: string[] = [];
const pendingPermissions = new Map<number, (result: unknown) => void>();
let serverReqId = 1000;

function send(msg: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function configOptions() {
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: currentModel,
      options: [
        { value: "gemini-4-neon", name: "Gemini 4 Neon" },
        { value: "gemini-4-carbon", name: "Gemini 4 Carbon" },
        { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
        { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
      ],
    },
    {
      id: "thought_level",
      name: "Thinking Level",
      category: "thought_level",
      type: "select",
      currentValue: currentThinking,
      options: [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
        { value: "xhigh", name: "Extra" },
      ],
    },
    {
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: currentMode,
      options: [
        { value: "default", name: "Default" },
        { value: "accept-edits", name: "Accept edits" },
        { value: "auto", name: "Auto" },
        { value: "plan", name: "Plan" },
      ],
    },
  ];
}

function availableModels() {
  return [
    { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
    { modelId: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (XHigh)" },
    { modelId: "gemini-4-carbon-medium", name: "Gemini 4 Carbon (Medium)" },
    { modelId: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" },
    { modelId: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
  ];
}

function askPermission(): Promise<unknown> {
  const id = serverReqId++;
  return new Promise((resolve) => {
    pendingPermissions.set(id, resolve);
    send({
      jsonrpc: "2.0",
      id,
      method: "session/request_permission",
      params: {
        sessionId: "sess-fake-1",
        toolCall: { toolCallId: "tc-perm", title: "Run command" },
        options: [
          { optionId: "opt-allow", kind: "allow_once", name: "Allow once" },
          { optionId: "opt-reject", kind: "reject_once", name: "Deny" },
        ],
      },
    });
  });
}

async function handle(msg: Record<string, unknown>): Promise<void> {
  if (typeof msg.id === "number" && !msg.method && pendingPermissions.has(msg.id)) {
    const resolve = pendingPermissions.get(msg.id)!;
    pendingPermissions.delete(msg.id);
    resolve(msg.result);
    return;
  }

  const id = msg.id as number | string | undefined;
  const method = typeof msg.method === "string" ? msg.method : "";
  const params = (msg.params ?? {}) as Record<string, unknown>;

  if (id === undefined) return;

  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "Fake Antigravity ACP Server", version: "1.5.21-test" },
        agentCapabilities: {
          promptCapabilities: { image: true, audio: false, embeddedContext: true },
          sessionCapabilities: { resume: {}, close: {}, load: {}, list: {} },
        },
        authMethods: [
          { id: "oauth-personal", name: "Log in with Google" },
          { id: "gemini-api-key", name: "Gemini API key" },
        ],
      },
    });
    return;
  }

  if (requireAuth) {
    send({
      jsonrpc: "2.0",
      id,
      error: { code: -32000, message: "Authentication required" },
    });
    return;
  }

  if (method === "session/new") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        sessionId: "sess-fake-1",
        models: { availableModels: availableModels(), currentModelId: "gemini-4-neon-high" },
        configOptions: configOptions(),
        _meta: { antigravity: { tier: { name: "Google AI Ultra", id: "g1-ultra-tier" } } },
      },
    });
    return;
  }

  if (method === "session/resume") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        sessionId: String(params.sessionId ?? "sess-fake-resumed"),
        models: { availableModels: availableModels(), currentModelId: "gemini-4-neon-high" },
        configOptions: configOptions(),
        _meta: { antigravity: { tier: { name: "Google AI Ultra", id: "g1-ultra-tier" } } },
      },
    });
    return;
  }

  if (method === "session/set_config_option") {
    const configId = String(params.configId ?? "");
    const value = String(params.value ?? "");
    if (configId === "model") {
      if (value === "gemini-4-carbon-medium") {
        currentModel = "gemini-4-carbon";
        currentThinking = "medium";
      } else {
        currentModel = value;
      }
    } else if (configId === "thought_level") {
      currentThinking = value;
    } else if (configId === "mode") {
      currentMode = value;
    }
    send({ jsonrpc: "2.0", id, result: { configOptions: configOptions() } });
    return;
  }

  if (method === "session/list") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        sessions: [
          {
            sessionId: "sess-fake-1",
            cwd: String(params.cwd ?? process.cwd()),
            title: "First Fake Session",
            updatedAt: "2026-12-01T19:00:00Z",
          },
          {
            sessionId: "sess-fake-2",
            cwd: "/tmp",
            title: "Second Fake Session",
            updatedAt: "2026-12-01T18:00:00Z",
          },
        ],
      },
    });
    return;
  }

  if (method === "session/close") {
    closedSessions.push(String(params.sessionId ?? ""));
    send({ jsonrpc: "2.0", id, result: {} });
    return;
  }

  if (method === "session/prompt") {
    const sid = String(params.sessionId ?? "sess-fake-1");
    const blocks = Array.isArray(params.prompt)
      ? (params.prompt as Record<string, unknown>[])
      : [];
    const textBlock = blocks.find((b) => b.type === "text");
    const promptText = typeof textBlock?.text === "string" ? textBlock.text : "";
    const imageCount = blocks.filter((b) => b.type === "image").length;

    if (promptText.includes("__SLOW__")) {
      setTimeout(() => {
        send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      }, 60_000);
      return;
    }

    let permNote = "";
    if (promptText.includes("__PERMISSION__")) {
      const decision = (await askPermission()) as Record<string, unknown>;
      const outcome = (decision?.outcome ?? {}) as Record<string, unknown>;
      permNote = ` perm=${String(outcome.optionId ?? outcome.outcome ?? "unknown")}`;
    }

    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: { sessionUpdate: "session_info_update", title: "Fake Title" },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc-1",
          title: "Read file",
          kind: "read",
          status: "completed",
        },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: `ECHO(${currentModel}/${currentThinking}/${currentMode} args=${argv.join(",")} imgs=${imageCount}${permNote}): ${promptText}`,
          },
        },
      },
    });
    send({
      jsonrpc: "2.0",
      id,
      result: {
        stopReason: "end_turn",
        usage: {
          inputTokens: 120,
          outputTokens: 30,
          thoughtTokens: 10,
          cachedReadTokens: 40,
          totalTokens: 150,
        },
      },
    });
    return;
  }

  send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown method: ${method}` } });
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buf += chunk;
  for (;;) {
    const nl = buf.indexOf("\n");
    if (nl < 0) return;
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    void handle(parsed);
  }
});
