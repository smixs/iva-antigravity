import test from "node:test";
import assert from "node:assert/strict";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");

function walkFiles(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!rel && entry.name === ".git") continue;
    const full = join(dir, entry.name);
    const path = rel ? `${rel}/${entry.name}` : entry.name;
    assert.equal(lstatSync(full).isSymbolicLink(), false, `symlink forbidden: ${path}`);
    if (entry.isDirectory()) out.push(...walkFiles(full, path));
    else out.push(path);
  }
  return out;
}

test("plugin.json and mcp.json conform to Agent Plugins 1.0.0", () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, "plugin.json"), "utf8")) as Record<
    string,
    unknown
  >;
  assert.equal(
    manifest.$schema,
    "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  );
  assert.equal(manifest.name, "antigravity");
  assert.equal(manifest.license, "MIT");

  const mcp = JSON.parse(readFileSync(join(ROOT, "mcp.json"), "utf8")) as {
    $schema: string;
    mcpServers: Record<string, { type: string; command: string; args: string[] }>;
  };
  assert.equal(mcp.$schema, "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json");
  assert.equal(mcp.mcpServers.acp?.type, "stdio");
  assert.equal(mcp.mcpServers.acp?.command, "node");
  assert.deepEqual(mcp.mcpServers.acp?.args, ["server.ts"]);
});

test("SKILL.md frontmatter exists and description is <= 120 UTF-16 code units", () => {
  const skill = readFileSync(join(ROOT, "skills/antigravity/SKILL.md"), "utf8");
  const match = /^---\n([\s\S]*?)\n---/u.exec(skill);
  assert.ok(match, "SKILL.md must start with YAML frontmatter");
  const descMatch = /^description:\s*(.+)$/mu.exec(match[1] ?? "");
  assert.ok(descMatch, "SKILL.md frontmatter must declare description");
  const desc = descMatch[1]!.trim().replace(/^["']|["']$/gu, "");
  assert.ok(desc.length > 0 && desc.length <= 120, `description length ${desc.length} > 120`);
});

test("README.md declares ## Keys and ## Network, LICENSE exists, and no personal data is shipped", () => {
  const readme = readFileSync(join(ROOT, "README.md"), "utf8");
  assert.match(readme, /^## Keys\b/mu);
  assert.match(readme, /^## Network\b/mu);

  const license = readFileSync(join(ROOT, "LICENSE"), "utf8");
  assert.match(license, /MIT License/);

  const files = walkFiles(ROOT);
  const personalPattern = /\/home\/|\/Users\/|@gmail|[0-9]{8,}:[A-Za-z0-9_-]{30,}/u;
  for (const rel of files) {
    if (rel === "test/plugin-manifest.test.ts") continue;
    const text = readFileSync(join(ROOT, rel), "utf8");
    assert.equal(personalPattern.test(text), false, `personal path/secret found in ${rel}`);
  }
});
