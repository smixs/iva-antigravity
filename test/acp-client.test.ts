import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AcpError,
  buildAgyArgs,
  checkAntigravityStatus,
  closeAntigravitySession,
  discoverAntigravity,
  isGeminiModelId,
  listAntigravitySessions,
  runAntigravityPrompt,
} from "../lib/acp-client.ts";
import {
  buildChildEnv,
  loadConfig,
  parsePermissionProfile,
  parseTimeoutMs,
  type PluginConfig,
} from "../lib/config.ts";

const FAKE_ACP = resolve(import.meta.dirname, "fake-acp.ts");

function makeConfig(overrides: Partial<PluginConfig> = {}): PluginConfig {
  return {
    command: process.execPath,
    baseArgs: [FAKE_ACP],
    permissions: "autonomous",
    defaultModel: "",
    defaultThinkingLevel: "",
    defaultMode: "",
    defaultWorkdir: process.cwd(),
    timeoutMs: 15_000,
    disableTelemetry: false,
    childEnv: buildChildEnv(process.env),
    ...overrides,
  };
}

test("buildChildEnv strips unrelated secrets and keeps allowlisted keys", () => {
  const env = buildChildEnv({
    PATH: "/usr/bin",
    HOME: "/var/tmp/alice-home",
    TELEGRAM_BOT_TOKEN: "secret-tg",
    OPENAI_API_KEY: "secret-openai",
    GEMINI_API_KEY: "gemini-key",
  });
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.HOME, "/var/tmp/alice-home");
  assert.equal(env.GEMINI_API_KEY, "gemini-key");
  assert.equal("TELEGRAM_BOT_TOKEN" in env, false);
  assert.equal("OPENAI_API_KEY" in env, false);
});

test("buildAgyArgs reflects permission profile, telemetry, and add-dirs", () => {
  assert.deepEqual(
    buildAgyArgs(makeConfig({ baseArgs: [], permissions: "autonomous" }), ["/tmp"]),
    ["acp", "--dangerously-skip-permissions", "--add-dir", "/tmp"],
  );
  assert.deepEqual(
    buildAgyArgs(makeConfig({ baseArgs: [], permissions: "sandbox", disableTelemetry: true })),
    ["acp", "--sandbox", "--disable-telemetry"],
  );
  assert.deepEqual(
    buildAgyArgs(makeConfig({ baseArgs: [], permissions: "default" })),
    ["acp"],
  );
});

test("parsePermissionProfile and parseTimeoutMs validate bounds", () => {
  assert.equal(parsePermissionProfile(undefined), "autonomous");
  assert.equal(parsePermissionProfile("sandbox"), "sandbox");
  assert.throws(() => parsePermissionProfile("unsafe"), /Invalid AGY_PERMISSIONS/);
  assert.equal(parseTimeoutMs("100"), 5_000);
  assert.equal(parseTimeoutMs("99999999"), 1_800_000);
  assert.equal(parseTimeoutMs("not-a-number"), 300_000);
});

test("isGeminiModelId separates Gemini models from third-party models", () => {
  assert.equal(isGeminiModelId("gemini-4-neon-high"), true);
  assert.equal(isGeminiModelId("gemini-pro-orchestrator-neon"), true);
  assert.equal(isGeminiModelId("claude-opus-5-5-high"), false);
});

test("runAntigravityPrompt streams text, applies model/thinking/mode, and returns usage", async () => {
  const result = await runAntigravityPrompt(makeConfig(), {
    prompt: "hello world",
    model: "gemini-4-carbon",
    thinkingLevel: "medium",
    mode: "auto",
  });
  assert.equal(result.sessionId, "sess-fake-1");
  assert.equal(result.model, "gemini-4-carbon");
  assert.equal(result.thinkingLevel, "medium");
  assert.equal(result.mode, "auto");
  assert.equal(result.stopReason, "end_turn");
  assert.match(result.text, /ECHO\(gemini-4-carbon\/medium\/auto/);
  assert.match(result.text, /--dangerously-skip-permissions/);
  assert.equal(result.toolsUsed.length, 1);
  assert.equal(result.toolsUsed[0]?.title, "Read file");
  assert.equal(result.usage?.inputTokens, 120);
  assert.equal(result.usage?.thoughtTokens, 10);
  assert.equal(result.tier?.name, "Google AI Ultra");
});

test("runAntigravityPrompt resumes an existing session and attaches images", async () => {
  const dir = mkdtempSync(join(tmpdir(), "iva-agy-img-"));
  try {
    const imgPath = join(dir, "sample.png");
    writeFileSync(imgPath, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const result = await runAntigravityPrompt(makeConfig(), {
      prompt: "inspect screenshot",
      sessionId: "sess-existing-99",
      imagePaths: [imgPath],
    });
    assert.equal(result.sessionId, "sess-existing-99");
    assert.match(result.text, /imgs=1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("permission requests are approved in autonomous mode and rejected in sandbox mode", async () => {
  const autoRes = await runAntigravityPrompt(
    makeConfig({ permissions: "autonomous" }),
    { prompt: "__PERMISSION__" },
  );
  assert.match(autoRes.text, /perm=opt-allow/);
  assert.equal(autoRes.permissionDenials, 0);

  const sandboxRes = await runAntigravityPrompt(
    makeConfig({ permissions: "sandbox" }),
    { prompt: "__PERMISSION__" },
  );
  assert.match(sandboxRes.text, /perm=opt-reject/);
  assert.equal(sandboxRes.permissionDenials, 1);
});

test("authentication required returns actionable login instructions", async () => {
  const cfg = makeConfig({
    childEnv: { ...buildChildEnv(process.env), FAKE_ACP_REQUIRE_AUTH: "1" },
  });
  await assert.rejects(
    () => runAntigravityPrompt(cfg, { prompt: "hi" }),
    (err: unknown) => {
      assert.ok(err instanceof AcpError);
      assert.equal(err.authRequired, true);
      assert.match(err.message, /agy acp --login/);
      return true;
    },
  );

  const status = await checkAntigravityStatus(cfg);
  assert.equal(status.installed, true);
  assert.equal(status.authenticated, false);
  assert.match(status.authError ?? "", /agy acp --login/);
});

test("discoverAntigravity, listAntigravitySessions, and closeAntigravitySession work", async () => {
  const cfg = makeConfig();
  const { init, session } = await discoverAntigravity(cfg);
  assert.equal(init.agentInfo?.name, "Fake Antigravity ACP Server");
  assert.equal(session.availableModels.length, 5);

  const sessions = await listAntigravitySessions(cfg, { limit: 1 });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]?.sessionId, "sess-fake-1");

  await closeAntigravitySession(cfg, "sess-fake-1");
});

test("timeout cancels cleanly and terminates the child process", async () => {
  const cfg = makeConfig();
  await assert.rejects(
    () => runAntigravityPrompt(cfg, { prompt: "__SLOW__", timeoutMs: 150 }),
    /timed out/i,
  );
});

test("loadConfig respects PLUGIN_DATA as default workdir", () => {
  const dir = mkdtempSync(join(tmpdir(), "iva-agy-cfg-"));
  try {
    const cfg = loadConfig({
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      PLUGIN_DATA: dir,
      AGY_PERMISSIONS: "sandbox",
      AGY_THINKING_LEVEL: "extra",
    });
    assert.equal(cfg.defaultWorkdir, dir);
    assert.equal(cfg.permissions, "sandbox");
    assert.equal(cfg.defaultThinkingLevel, "xhigh");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("child process does not receive ambient secrets from parent env", async () => {
  const dir = mkdtempSync(join(tmpdir(), "iva-agy-env-"));
  try {
    const dumpPath = join(dir, "env.json");
    const cfg = makeConfig({
      childEnv: {
        ...buildChildEnv({ ...process.env, SECRET_TOKEN: "must-not-leak" }),
        FAKE_ACP_ENV_DUMP: dumpPath,
      },
    });
    await runAntigravityPrompt(cfg, { prompt: "check env" });
    const dumped = JSON.parse(readFileSync(dumpPath, "utf8")) as { envKeys: string[] };
    assert.equal(dumped.envKeys.includes("SECRET_TOKEN"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
