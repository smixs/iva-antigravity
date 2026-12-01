import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SERVER_PATH = resolve(import.meta.dirname, "..", "server.ts");
const FAKE_ACP = resolve(import.meta.dirname, "fake-acp.ts");

function makeFakeAgyShim(dir: string): string {
  const shim = join(dir, "fake-agy");
  writeFileSync(
    shim,
    `#!/bin/sh\nexec "${process.execPath}" "${FAKE_ACP}" "$@"\n`,
    "utf8",
  );
  chmodSync(shim, 0o755);
  return shim;
}

async function runMcpSession(
  env: Record<string, string>,
  requests: Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  const child = spawn(process.execPath, [SERVER_PATH], {
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const responses: Record<string, unknown>[] = [];
  let buf = "";

  const done = new Promise<void>((resolveDone, rejectDone) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectDone(new Error("MCP server test timed out"));
    }, 15_000);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buf += chunk;
      for (;;) {
        const nl = buf.indexOf("\n");
        if (nl < 0) return;
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        responses.push(JSON.parse(line) as Record<string, unknown>);
        if (responses.length === requests.filter((r) => "id" in r).length) {
          clearTimeout(timer);
          child.stdin.end();
        }
      }
    });

    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolveDone();
      else rejectDone(new Error(`MCP server exited with code ${code}`));
    });
  });

  for (const req of requests) {
    child.stdin.write(`${JSON.stringify(req)}\n`);
  }
  await done;
  return responses;
}

test("stdio MCP server handles initialize, tools/list, and all five Antigravity tools", async () => {
  const dir = mkdtempSync(join(tmpdir(), "iva-agy-mcp-"));
  try {
    const shim = makeFakeAgyShim(dir);
    const responses = await runMcpSession(
      {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        PLUGIN_DATA: dir,
        AGY_COMMAND: shim,
      },
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-03-26", clientInfo: { name: "test", version: "1" } },
        },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "antigravity_status", arguments: {} },
        },
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "antigravity_models", arguments: { gemini_only: true } },
        },
        {
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            name: "antigravity_prompt",
            arguments: { prompt: "ping from mcp", model: "gemini-4-neon" },
          },
        },
        {
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: { name: "antigravity_sessions", arguments: { limit: 5 } },
        },
        {
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: { name: "antigravity_close_session", arguments: { session_id: "sess-fake-1" } },
        },
      ],
    );

    const byId = new Map(responses.map((r) => [r.id, r]));

    const init = byId.get(1)?.result as Record<string, unknown>;
    assert.equal(init.protocolVersion, "2025-03-26");

    const list = byId.get(2)?.result as { tools: { name: string }[] };
    assert.deepEqual(
      list.tools.map((t) => t.name),
      [
        "antigravity_prompt",
        "antigravity_models",
        "antigravity_sessions",
        "antigravity_close_session",
        "antigravity_status",
      ],
    );

    const statusText = (
      (byId.get(3)?.result as { content: { text: string }[] }).content[0]?.text ?? ""
    );
    const status = JSON.parse(statusText) as { authenticated: boolean; geminiModelCount: number };
    assert.equal(status.authenticated, true);
    assert.equal(status.geminiModelCount, 4);

    const modelsText = (
      (byId.get(4)?.result as { content: { text: string }[] }).content[0]?.text ?? ""
    );
    const models = JSON.parse(modelsText) as { models: { modelId: string }[] };
    assert.equal(models.models.every((m) => m.modelId.startsWith("gemini-")), true);

    const promptText = (
      (byId.get(5)?.result as { content: { text: string }[] }).content[0]?.text ?? ""
    );
    assert.match(promptText, /ping from mcp/);
    assert.match(promptText, /session_id: sess-fake-1/);

    const sessionsText = (
      (byId.get(6)?.result as { content: { text: string }[] }).content[0]?.text ?? ""
    );
    const sessions = JSON.parse(sessionsText) as { sessions: { sessionId: string }[] };
    assert.equal(sessions.sessions.length, 2);

    const closeText = (
      (byId.get(7)?.result as { content: { text: string }[] }).content[0]?.text ?? ""
    );
    assert.match(closeText, /Closed Antigravity session sess-fake-1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
