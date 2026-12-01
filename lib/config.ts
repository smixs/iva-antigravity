import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";

export type PermissionProfile = "autonomous" | "sandbox" | "default";

export type PluginConfig = {
  /** Executable path or command name for the official Antigravity CLI (`agy`). */
  readonly command: string;
  /** Extra arguments passed before `acp`, when `AGY_COMMAND` is overridden. */
  readonly baseArgs: readonly string[];
  /** Permission profile for `agy acp`: autonomous (default), sandbox, or default. */
  readonly permissions: PermissionProfile;
  /** Default Gemini model id (empty = server default). */
  readonly defaultModel: string;
  /** Default thinking level (`low` | `medium` | `high` | `xhigh` | empty). */
  readonly defaultThinkingLevel: string;
  /** Default ACP session mode (`default` | `accept-edits` | `auto` | `plan` | empty). */
  readonly defaultMode: string;
  /** Default working directory for `agy acp` sessions. */
  readonly defaultWorkdir: string;
  /** Default timeout for a single `session/prompt` turn in milliseconds. */
  readonly timeoutMs: number;
  /** Whether to pass `--disable-telemetry` to `agy acp`. */
  readonly disableTelemetry: boolean;
  /** Allowlisted environment passed to the child `agy acp` process. */
  readonly childEnv: Readonly<Record<string, string>>;
};

export const DEFAULT_TIMEOUT_MS = 300_000;
export const MIN_TIMEOUT_MS = 5_000;
export const MAX_TIMEOUT_MS = 1_800_000;

const VALID_PERMISSIONS: ReadonlySet<string> = new Set([
  "autonomous",
  "sandbox",
  "default",
]);

const VALID_THINKING_LEVELS: ReadonlySet<string> = new Set([
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

const VALID_MODES: ReadonlySet<string> = new Set([
  "default",
  "accept-edits",
  "auto",
  "plan",
]);

/**
 * Exact environment keys forwarded from the MCP server process to `agy acp`.
 * Iva's MCP proxy already strips Iva's own `.env`; this second allowlist ensures
 * unrelated variables never leak into the child process even when run standalone.
 */
const CHILD_ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "TERM",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "DBUS_SESSION_BUS_ADDRESS",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
  "GEMINI_API_KEY",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
] as const;

function isExecutableFile(candidate: string): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Locate the official `agy` binary without invoking a shell.
 * Checks an explicit override first, then `PATH`, then common user/system bin folders
 * (useful under systemd user units where `~/.local/bin` may not be in default `PATH`).
 */
export function resolveAgyCommand(
  env: Readonly<Record<string, string | undefined>>,
): { readonly command: string; readonly extraPathEntries: readonly string[] } {
  const override = (env.AGY_COMMAND ?? "").trim();
  if (override.length > 0) {
    return { command: override, extraPathEntries: [] };
  }

  const pathDirs = (env.PATH ?? "")
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);

  for (const dir of pathDirs) {
    const candidate = join(dir, "agy");
    if (isExecutableFile(candidate)) {
      return { command: candidate, extraPathEntries: [] };
    }
  }

  const home = (env.HOME ?? "").trim();
  const fallbackDirs = [
    ...(home ? [join(home, ".local", "bin"), join(home, ".antigravity", "bin")] : []),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
  ];

  for (const dir of fallbackDirs) {
    const candidate = join(dir, "agy");
    if (isExecutableFile(candidate)) {
      return { command: candidate, extraPathEntries: [dir] };
    }
  }

  return { command: "agy", extraPathEntries: [] };
}

export function buildChildEnv(
  env: Readonly<Record<string, string | undefined>>,
  extraPathEntries: readonly string[] = [],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of CHILD_ENV_ALLOWLIST) {
    const value = env[key];
    if (typeof value === "string" && value.length > 0) {
      out[key] = value;
    }
  }
  if (extraPathEntries.length > 0) {
    const existing = (out.PATH ?? "").split(delimiter).filter(Boolean);
    const merged = [...existing];
    for (const dir of extraPathEntries) {
      if (!merged.includes(dir)) merged.push(dir);
    }
    out.PATH = merged.join(delimiter);
  }
  return out;
}

export function parseTimeoutMs(
  raw: string | undefined,
  fallback = DEFAULT_TIMEOUT_MS,
): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.trunc(parsed)));
}

export function parsePermissionProfile(raw: string | undefined): PermissionProfile {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (!normalized) return "autonomous";
  if (VALID_PERMISSIONS.has(normalized)) return normalized as PermissionProfile;
  throw new Error(
    `Invalid AGY_PERMISSIONS ${JSON.stringify(raw)}; expected one of: autonomous, sandbox, default`,
  );
}

export function normalizeThinkingLevel(raw: string | undefined): string {
  const value = (raw ?? "").trim().toLowerCase();
  if (!value) return "";
  if (value === "extra") return "xhigh";
  if (!VALID_THINKING_LEVELS.has(value)) {
    throw new Error(
      `Invalid thinking_level ${JSON.stringify(raw)}; expected one of: low, medium, high, xhigh`,
    );
  }
  return value;
}

export function normalizeMode(raw: string | undefined): string {
  const value = (raw ?? "").trim().toLowerCase();
  if (!value) return "";
  if (!VALID_MODES.has(value)) {
    throw new Error(
      `Invalid mode ${JSON.stringify(raw)}; expected one of: default, accept-edits, auto, plan`,
    );
  }
  return value;
}

export function loadConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): PluginConfig {
  const resolved = resolveAgyCommand(env);
  const rawWorkdir = (env.AGY_WORKDIR ?? "").trim();
  const pluginData = (env.PLUGIN_DATA ?? "").trim();
  const defaultWorkdir = rawWorkdir
    ? resolve(rawWorkdir)
    : pluginData
      ? resolve(pluginData)
      : process.cwd();

  const rawTelemetry = (env.AGY_DISABLE_TELEMETRY ?? "").trim().toLowerCase();
  const disableTelemetry =
    rawTelemetry === "1" || rawTelemetry === "true" || rawTelemetry === "yes";

  return {
    command: resolved.command,
    baseArgs: [],
    permissions: parsePermissionProfile(env.AGY_PERMISSIONS),
    defaultModel: (env.AGY_DEFAULT_MODEL ?? "").trim(),
    defaultThinkingLevel: normalizeThinkingLevel(env.AGY_THINKING_LEVEL),
    defaultMode: normalizeMode(env.AGY_MODE),
    defaultWorkdir,
    timeoutMs: parseTimeoutMs(env.AGY_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    disableTelemetry,
    childEnv: buildChildEnv(env, resolved.extraPathEntries),
  };
}

export function ensureExistingDirectory(
  candidate: string,
  label: string,
): string {
  const resolved = isAbsolute(candidate) ? candidate : resolve(candidate);
  let stats;
  try {
    stats = statSync(resolved);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${label} does not exist or is unreadable (${resolved}): ${detail}`);
  }
  if (!stats.isDirectory()) {
    throw new Error(`${label} is not a directory: ${resolved}`);
  }
  return resolved;
}
