import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const HELPER = join(ROOT, "lib", "menu-helper.ts");
const FAKE_ACP = join(ROOT, "test", "fake-acp.ts");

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

test("sh.iva/menu.json declares status, fields, and auth-code login action", () => {
  const menu = JSON.parse(readFileSync(join(ROOT, "sh.iva", "menu.json"), "utf8")) as {
    $schema: string;
    status: { command: string };
    fields: { id: string }[];
    actions: { id: string; kind: string }[];
  };
  assert.equal(menu.$schema, "https://iva-agent.com/schemas/1.0.0/menu.schema.json");
  assert.equal(menu.status.command, "node");
  assert.deepEqual(
    menu.fields.map((f) => f.id),
    ["model", "thinking", "permissions", "workdir", "api_key"],
  );
  assert.deepEqual(menu.actions, [{ id: "login", kind: "auth-code", label: menu.actions[0]!.label, command: "node", args: ["lib/menu-helper.ts", "login"], style: "success", prompt: menu.actions[0]!.prompt }]);
});

test("menu-helper status and models work against fake ACP server", () => {
  const dir = mkdtempSync(join(tmpdir(), "iva-agy-mhelper-"));
  try {
    const shim = makeFakeAgyShim(dir);
    const statusRes = spawnSync(process.execPath, [HELPER, "status"], {
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", PLUGIN_DATA: dir, AGY_COMMAND: shim },
      encoding: "utf8",
    });
    assert.equal(statusRes.status, 0);
    const status = JSON.parse(statusRes.stdout) as { state: string; summary: string };
    assert.equal(status.state, "ok");
    assert.match(status.summary, /Google AI Ultra/);

    const modelsRes = spawnSync(process.execPath, [HELPER, "models"], {
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", PLUGIN_DATA: dir, AGY_COMMAND: shim },
      encoding: "utf8",
    });
    assert.equal(modelsRes.status, 0);
    const models = JSON.parse(modelsRes.stdout) as { value: string; label: string }[];
    assert.ok(models.length >= 3);
    assert.equal(models.every((m) => m.value.startsWith("gemini-")), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
