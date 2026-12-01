import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { extname, resolve } from "node:path";
import {
  ensureExistingDirectory,
  normalizeMode,
  normalizeThinkingLevel,
  type PermissionProfile,
  type PluginConfig,
} from "./config.ts";

export const ACP_PROTOCOL_VERSION = 1;
const HANDSHAKE_TIMEOUT_MS = 20_000;
const CONTROL_TIMEOUT_MS = 20_000;
const EXIT_GRACE_MS = 1_500;
const MAX_STDERR_CHARS = 8_000;
const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TOOL_EVENTS = 60;

const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

type JsonRecord = Record<string, unknown>;

export type AcpAuthMethod = {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
};

export type AcpInitializeResult = {
  readonly protocolVersion: number;
  readonly agentInfo?: { readonly name?: string; readonly version?: string };
  readonly agentCapabilities?: JsonRecord;
  readonly authMethods: readonly AcpAuthMethod[];
};

export type AcpModelInfo = {
  readonly modelId: string;
  readonly name: string;
};

export type AcpConfigOption = {
  readonly id: string;
  readonly name?: string;
  readonly category?: string;
  readonly currentValue?: string;
  readonly options?: readonly {
    readonly value: string;
    readonly name?: string;
    readonly description?: string;
  }[];
};

export type AcpTierInfo = {
  readonly name?: string;
  readonly id?: string;
};

export type AcpSessionMetadata = {
  readonly sessionId: string;
  readonly currentModelId?: string;
  readonly availableModels: readonly AcpModelInfo[];
  readonly configOptions: readonly AcpConfigOption[];
  readonly tier?: AcpTierInfo;
};

export type AcpToolSummary = {
  readonly toolCallId: string;
  readonly title: string;
  readonly kind?: string;
  readonly status?: string;
};

export type AcpUsage = {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cachedReadTokens?: number;
  readonly cachedWriteTokens?: number;
  readonly thoughtTokens?: number;
  readonly totalTokens?: number;
};

export type AcpPromptRequest = {
  readonly prompt: string;
  readonly sessionId?: string;
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly mode?: string;
  readonly cwd?: string;
  readonly addDirs?: readonly string[];
  readonly imagePaths?: readonly string[];
  readonly timeoutMs?: number;
};

export type AcpPromptResult = {
  readonly sessionId: string;
  readonly model: string;
  readonly thinkingLevel: string;
  readonly mode: string;
  readonly stopReason: string;
  readonly text: string;
  readonly title?: string;
  readonly toolsUsed: readonly AcpToolSummary[];
  readonly permissionDenials: number;
  readonly usage?: AcpUsage;
  readonly tier?: AcpTierInfo;
};

export type AcpSessionSummary = {
  readonly sessionId: string;
  readonly cwd?: string;
  readonly title?: string;
  readonly updatedAt?: string;
};

export type AcpStatusReport = {
  readonly installed: boolean;
  readonly command: string;
  readonly permissions: PermissionProfile;
  readonly defaultWorkdir: string;
  readonly agentName?: string;
  readonly agentVersion?: string;
  readonly protocolVersion?: number;
  readonly authenticated: boolean;
  readonly authError?: string;
  readonly tier?: AcpTierInfo;
  readonly currentModelId?: string;
  readonly geminiModelCount?: number;
  readonly authMethods: readonly AcpAuthMethod[];
};

export class AcpError extends Error {
  override readonly name = "AcpError";
  readonly code?: number;
  readonly authRequired: boolean;
  constructor(message: string, options?: { code?: number; authRequired?: boolean; cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.code = options?.code;
    this.authRequired = options?.authRequired ?? false;
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function parseUsage(raw: unknown): AcpUsage | undefined {
  if (!isRecord(raw)) return undefined;
  const usage: AcpUsage = {
    inputTokens: asNonNegativeInt(raw.inputTokens),
    outputTokens: asNonNegativeInt(raw.outputTokens),
    cachedReadTokens: asNonNegativeInt(raw.cachedReadTokens),
    cachedWriteTokens: asNonNegativeInt(raw.cachedWriteTokens),
    thoughtTokens: asNonNegativeInt(raw.thoughtTokens),
    totalTokens: asNonNegativeInt(raw.totalTokens),
  };
  const hasAny = Object.values(usage).some((entry) => entry !== undefined);
  return hasAny ? usage : undefined;
}

function parseSessionMetadata(raw: unknown): AcpSessionMetadata {
  if (!isRecord(raw)) {
    throw new AcpError("Antigravity ACP server returned a malformed session response");
  }
  const sessionId = asString(raw.sessionId);
  if (!sessionId) {
    throw new AcpError("Antigravity ACP server returned no sessionId");
  }

  const availableModels: AcpModelInfo[] = [];
  let currentModelId: string | undefined;
  if (isRecord(raw.models)) {
    currentModelId = asString(raw.models.currentModelId);
    if (Array.isArray(raw.models.availableModels)) {
      for (const item of raw.models.availableModels) {
        if (!isRecord(item)) continue;
        const modelId = asString(item.modelId);
        if (!modelId) continue;
        availableModels.push({
          modelId,
          name: asString(item.name) ?? modelId,
        });
      }
    }
  }

  const configOptions: AcpConfigOption[] = [];
  if (Array.isArray(raw.configOptions)) {
    for (const item of raw.configOptions) {
      if (!isRecord(item)) continue;
      const id = asString(item.id);
      if (!id) continue;
      const options = Array.isArray(item.options)
        ? item.options
            .filter(isRecord)
            .map((opt) => ({
              value: asString(opt.value) ?? "",
              name: asString(opt.name),
              description: asString(opt.description),
            }))
            .filter((opt) => opt.value.length > 0)
        : undefined;
      configOptions.push({
        id,
        name: asString(item.name),
        category: asString(item.category),
        currentValue: asString(item.currentValue),
        options,
      });
    }
  }

  let tier: AcpTierInfo | undefined;
  if (isRecord(raw._meta) && isRecord(raw._meta.antigravity) && isRecord(raw._meta.antigravity.tier)) {
    tier = {
      name: asString(raw._meta.antigravity.tier.name),
      id: asString(raw._meta.antigravity.tier.id),
    };
  }

  return {
    sessionId,
    currentModelId,
    availableModels,
    configOptions,
    tier,
  };
}

function configValue(options: readonly AcpConfigOption[], id: string): string {
  return options.find((item) => item.id === id)?.currentValue ?? "";
}

export function isGeminiModelId(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  return lower.startsWith("gemini-") || lower.includes("gemini");
}

export function buildAgyArgs(
  config: PluginConfig,
  addDirs: readonly string[] = [],
): string[] {
  const args = [...config.baseArgs, "acp"];
  if (config.permissions === "autonomous") {
    args.push("--dangerously-skip-permissions");
  } else if (config.permissions === "sandbox") {
    args.push("--sandbox");
  }
  if (config.disableTelemetry) {
    args.push("--disable-telemetry");
  }
  for (const dir of addDirs) {
    args.push("--add-dir", dir);
  }
  return args;
}

function loadImageBlocks(
  imagePaths: readonly string[],
): { readonly type: "image"; readonly mimeType: string; readonly data: string }[] {
  if (imagePaths.length > MAX_IMAGES) {
    throw new AcpError(`At most ${MAX_IMAGES} images can be attached per prompt (got ${imagePaths.length})`);
  }
  const blocks: { type: "image"; mimeType: string; data: string }[] = [];
  for (const rawPath of imagePaths) {
    const fullPath = resolve(rawPath);
    const mimeType = IMAGE_MIME_BY_EXT[extname(fullPath).toLowerCase()];
    if (!mimeType) {
      throw new AcpError(
        `Unsupported image format for ${rawPath}; expected one of: png, jpg, jpeg, webp, gif`,
      );
    }
    let stats;
    try {
      stats = statSync(fullPath);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new AcpError(`Cannot read image ${rawPath}: ${detail}`, { cause: error });
    }
    if (!stats.isFile()) {
      throw new AcpError(`Image path is not a regular file: ${rawPath}`);
    }
    if (stats.size === 0 || stats.size > MAX_IMAGE_BYTES) {
      throw new AcpError(
        `Image ${rawPath} size (${stats.size} bytes) must be between 1 byte and ${MAX_IMAGE_BYTES} bytes`,
      );
    }
    const data = readFileSync(fullPath).toString("base64");
    blocks.push({ type: "image", mimeType, data });
  }
  return blocks;
}

function isAuthRequiredError(code: unknown, message: string): boolean {
  return (
    code === -32000 &&
    /auth(?:entication)?\s+required|sign\s*in|not\s+logged\s+in/iu.test(message)
  );
}

function authHelpMessage(rawMessage: string): string {
  return (
    `Antigravity ACP requires authentication (${rawMessage}). ` +
    `On this machine or over SSH, run: agy acp --login  ` +
    `(or set GEMINI_API_KEY in data/custom/plugins/antigravity.env).`
  );
}

type PendingRpc = {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
};

const activeChildren = new Set<AcpProcess>();

/** Terminate all running `agy acp` subprocesses cleanly (called on server exit). */
export async function shutdownAllAcpProcesses(): Promise<void> {
  await Promise.allSettled([...activeChildren].map((proc) => proc.close()));
}

class AcpProcess {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly permissions: PermissionProfile;
  private readonly pending = new Map<number, PendingRpc>();
  private nextId = 1;
  private stdoutBuffer = "";
  private stderrTail = "";
  private closed = false;
  private exited = false;
  private exitError: Error | null = null;
  private onNotification: ((method: string, params: unknown) => void) | null = null;
  permissionDenials = 0;

  constructor(
    config: PluginConfig,
    addDirs: readonly string[],
    cwd: string,
  ) {
    this.permissions = config.permissions;
    const args = buildAgyArgs(config, addDirs);
    const detached = process.platform !== "win32";
    this.child = spawn(config.command, args, {
      cwd,
      env: { ...config.childEnv },
      stdio: ["pipe", "pipe", "pipe"],
      detached,
    });
    activeChildren.add(this);

    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");

    this.child.stdout.on("data", (chunk: string) => this.handleStdout(chunk));
    this.child.stderr.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-MAX_STDERR_CHARS);
    });
    this.child.on("error", (error: NodeJS.ErrnoException) => {
      const msg =
        error.code === "ENOENT"
          ? `Antigravity CLI (${config.command}) was not found on PATH. Install it from https://antigravity.google/download or set AGY_COMMAND in data/custom/plugins/antigravity.env.`
          : `Failed to start ${config.command} acp: ${error.message}`;
      this.failAll(new AcpError(msg, { cause: error }));
    });
    this.child.on("exit", (code, signal) => {
      this.exited = true;
      activeChildren.delete(this);
      if (!this.closed) {
        const tail = this.stderrTail.trim();
        const suffix = tail ? ` (stderr: ${tail.slice(-500)})` : "";
        this.failAll(
          new AcpError(
            `Antigravity ACP server exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})${suffix}`,
          ),
        );
      }
    });
  }

  setNotificationHandler(handler: ((method: string, params: unknown) => void) | null): void {
    this.onNotification = handler;
  }

  private failAll(error: Error): void {
    this.exitError = error;
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(error);
    }
  }

  private writeMessage(payload: JsonRecord): void {
    if (this.exited || this.closed || !this.child.stdin.writable) {
      throw this.exitError ?? new AcpError("Antigravity ACP process is not running");
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private handleStdout(chunk: string): void {
    this.stdoutBuffer += chunk;
    for (;;) {
      const nl = this.stdoutBuffer.indexOf("\n");
      if (nl < 0) return;
      const line = this.stdoutBuffer.slice(0, nl).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(nl + 1);
      if (!line) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isRecord(parsed)) continue;

      const hasId = typeof parsed.id === "number" || typeof parsed.id === "string";
      const hasMethod = typeof parsed.method === "string";

      if (hasId && !hasMethod) {
        this.handleResponse(parsed);
      } else if (hasId && hasMethod) {
        this.handleServerRequest(parsed.id as number | string, parsed.method as string, parsed.params);
      } else if (!hasId && hasMethod) {
        this.onNotification?.(parsed.method as string, parsed.params);
      }
    }
  }

  private handleResponse(message: JsonRecord): void {
    const id = typeof message.id === "number" ? message.id : Number(message.id);
    const entry = this.pending.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(id);

    if (isRecord(message.error)) {
      const code = typeof message.error.code === "number" ? message.error.code : undefined;
      const rawMessage = asString(message.error.message) ?? "ACP RPC error";
      if (isAuthRequiredError(code, rawMessage)) {
        entry.reject(new AcpError(authHelpMessage(rawMessage), { code, authRequired: true }));
      } else {
        entry.reject(new AcpError(`ACP error (${code ?? "unknown"}): ${rawMessage}`, { code }));
      }
      return;
    }

    entry.resolve(message.result);
  }

  private handleServerRequest(
    id: number | string,
    method: string,
    params: unknown,
  ): void {
    if (method === "session/request_permission") {
      const outcome = this.decidePermission(params);
      try {
        this.writeMessage({ jsonrpc: "2.0", id, result: { outcome } });
      } catch {
        /* process exiting */
      }
      return;
    }

    try {
      this.writeMessage({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Client does not implement ${method}` },
      });
    } catch {
      /* process exiting */
    }
  }

  private decidePermission(params: unknown): JsonRecord {
    const options =
      isRecord(params) && Array.isArray(params.options)
        ? params.options.filter(isRecord)
        : [];

    if (this.permissions === "autonomous") {
      const allow = options.find((opt) => {
        const kind = asString(opt.kind) ?? "";
        return kind === "allow_always" || kind === "allow_once";
      });
      const optionId = asString(allow?.optionId);
      if (optionId) {
        return { outcome: "selected", optionId };
      }
    }

    this.permissionDenials += 1;
    const reject = options.find((opt) => {
      const kind = asString(opt.kind) ?? "";
      return kind === "reject_once" || kind === "reject_always";
    });
    const rejectId = asString(reject?.optionId);
    if (rejectId) {
      return { outcome: "selected", optionId: rejectId };
    }
    return { outcome: "cancelled" };
  }

  request(method: string, params: JsonRecord, timeoutMs: number): Promise<unknown> {
    if (this.exitError) return Promise.reject(this.exitError);
    const id = this.nextId++;
    return new Promise<unknown>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(
          new AcpError(`Antigravity ACP ${method} timed out after ${Math.round(timeoutMs / 1000)}s`),
        );
      }, timeoutMs);
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      try {
        this.writeMessage({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        rejectPromise(error instanceof Error ? error : new AcpError(String(error)));
      }
    });
  }

  notify(method: string, params: JsonRecord): void {
    try {
      this.writeMessage({ jsonrpc: "2.0", method, params });
    } catch {
      /* ignore best-effort notification when process is already closing */
    }
  }

  async initialize(): Promise<AcpInitializeResult> {
    const raw = await this.request(
      "initialize",
      {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: "iva-antigravity", version: "0.1.0" },
      },
      HANDSHAKE_TIMEOUT_MS,
    );
    if (!isRecord(raw)) {
      throw new AcpError("Antigravity ACP server returned an invalid initialize response");
    }
    const authMethods: AcpAuthMethod[] = Array.isArray(raw.authMethods)
      ? raw.authMethods
          .filter(isRecord)
          .map((item) => ({
            id: asString(item.id) ?? "",
            name: asString(item.name) ?? "",
            description: asString(item.description),
          }))
          .filter((item) => item.id.length > 0)
      : [];
    const agentInfo = isRecord(raw.agentInfo)
      ? { name: asString(raw.agentInfo.name), version: asString(raw.agentInfo.version) }
      : undefined;
    return {
      protocolVersion:
        typeof raw.protocolVersion === "number" ? raw.protocolVersion : ACP_PROTOCOL_VERSION,
      agentInfo,
      agentCapabilities: isRecord(raw.agentCapabilities) ? raw.agentCapabilities : undefined,
      authMethods,
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(new AcpError("Antigravity ACP connection closed"));
    }
    try {
      this.child.stdin.end();
    } catch {
      /* ignore */
    }
    if (this.exited) {
      activeChildren.delete(this);
      return;
    }

    const terminate = (signal: NodeJS.Signals) => {
      if (this.exited) return;
      try {
        if (process.platform !== "win32" && typeof this.child.pid === "number") {
          process.kill(-this.child.pid, signal);
        } else {
          this.child.kill(signal);
        }
      } catch {
        try {
          this.child.kill(signal);
        } catch {
          /* already gone */
        }
      }
    };

    terminate("SIGTERM");
    await new Promise<void>((done) => {
      if (this.exited) {
        done();
        return;
      }
      const killTimer = setTimeout(() => {
        terminate("SIGKILL");
        done();
      }, EXIT_GRACE_MS);
      this.child.once("exit", () => {
        clearTimeout(killTimer);
        done();
      });
    });
    activeChildren.delete(this);
  }
}

async function applySessionOptions(
  proc: AcpProcess,
  session: AcpSessionMetadata,
  overrides: {
    readonly model?: string;
    readonly thinkingLevel?: string;
    readonly mode?: string;
  },
): Promise<readonly AcpConfigOption[]> {
  let current = session.configOptions;

  if (overrides.model) {
    const raw = await proc.request(
      "session/set_config_option",
      { sessionId: session.sessionId, configId: "model", value: overrides.model },
      CONTROL_TIMEOUT_MS,
    );
    if (isRecord(raw) && Array.isArray(raw.configOptions)) {
      current = parseSessionMetadata({
        sessionId: session.sessionId,
        configOptions: raw.configOptions,
      }).configOptions;
    }
  }

  if (overrides.thinkingLevel) {
    const raw = await proc.request(
      "session/set_config_option",
      {
        sessionId: session.sessionId,
        configId: "thought_level",
        value: overrides.thinkingLevel,
      },
      CONTROL_TIMEOUT_MS,
    );
    if (isRecord(raw) && Array.isArray(raw.configOptions)) {
      current = parseSessionMetadata({
        sessionId: session.sessionId,
        configOptions: raw.configOptions,
      }).configOptions;
    }
  }

  if (overrides.mode) {
    const raw = await proc.request(
      "session/set_config_option",
      { sessionId: session.sessionId, configId: "mode", value: overrides.mode },
      CONTROL_TIMEOUT_MS,
    );
    if (isRecord(raw) && Array.isArray(raw.configOptions)) {
      current = parseSessionMetadata({
        sessionId: session.sessionId,
        configOptions: raw.configOptions,
      }).configOptions;
    }
  }

  return current;
}

export async function discoverAntigravity(config: PluginConfig): Promise<{
  readonly init: AcpInitializeResult;
  readonly session: AcpSessionMetadata;
}> {
  const cwd = ensureExistingDirectory(config.defaultWorkdir, "AGY_WORKDIR");
  const proc = new AcpProcess(config, [], cwd);
  try {
    const init = await proc.initialize();
    const rawSession = await proc.request(
      "session/new",
      { cwd, mcpServers: [] },
      CONTROL_TIMEOUT_MS,
    );
    const session = parseSessionMetadata(rawSession);
    await proc
      .request("session/close", { sessionId: session.sessionId }, CONTROL_TIMEOUT_MS)
      .catch(() => undefined);
    return { init, session };
  } finally {
    await proc.close();
  }
}

export async function checkAntigravityStatus(
  config: PluginConfig,
): Promise<AcpStatusReport> {
  let cwd: string;
  try {
    cwd = ensureExistingDirectory(config.defaultWorkdir, "AGY_WORKDIR");
  } catch {
    cwd = process.cwd();
  }

  const proc = new AcpProcess(config, [], cwd);
  try {
    let init: AcpInitializeResult;
    try {
      init = await proc.initialize();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        installed: false,
        command: config.command,
        permissions: config.permissions,
        defaultWorkdir: cwd,
        authenticated: false,
        authError: message,
        authMethods: [],
      };
    }

    try {
      const rawSession = await proc.request(
        "session/new",
        { cwd, mcpServers: [] },
        CONTROL_TIMEOUT_MS,
      );
      const session = parseSessionMetadata(rawSession);
      await proc
        .request("session/close", { sessionId: session.sessionId }, CONTROL_TIMEOUT_MS)
        .catch(() => undefined);
      return {
        installed: true,
        command: config.command,
        permissions: config.permissions,
        defaultWorkdir: cwd,
        agentName: init.agentInfo?.name,
        agentVersion: init.agentInfo?.version,
        protocolVersion: init.protocolVersion,
        authenticated: true,
        tier: session.tier,
        currentModelId: session.currentModelId ?? configValue(session.configOptions, "model"),
        geminiModelCount: session.availableModels.filter((m) => isGeminiModelId(m.modelId)).length,
        authMethods: init.authMethods,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        installed: true,
        command: config.command,
        permissions: config.permissions,
        defaultWorkdir: cwd,
        agentName: init.agentInfo?.name,
        agentVersion: init.agentInfo?.version,
        protocolVersion: init.protocolVersion,
        authenticated: false,
        authError: message,
        authMethods: init.authMethods,
      };
    }
  } finally {
    await proc.close();
  }
}

export async function listAntigravitySessions(
  config: PluginConfig,
  options?: { readonly cwd?: string; readonly limit?: number },
): Promise<readonly AcpSessionSummary[]> {
  const cwd = ensureExistingDirectory(options?.cwd ?? config.defaultWorkdir, "cwd");
  const proc = new AcpProcess(config, [], cwd);
  try {
    await proc.initialize();
    const params: JsonRecord = options?.cwd ? { cwd } : {};
    const raw = await proc.request("session/list", params, CONTROL_TIMEOUT_MS);
    if (!isRecord(raw) || !Array.isArray(raw.sessions)) return [];
    const sessions: AcpSessionSummary[] = [];
    for (const item of raw.sessions) {
      if (!isRecord(item)) continue;
      const sessionId = asString(item.sessionId);
      if (!sessionId) continue;
      sessions.push({
        sessionId,
        cwd: asString(item.cwd),
        title: asString(item.title),
        updatedAt: asString(item.updatedAt),
      });
    }
    const limit = options?.limit && options.limit > 0 ? Math.min(options.limit, 100) : 20;
    return sessions.slice(0, limit);
  } finally {
    await proc.close();
  }
}

export async function closeAntigravitySession(
  config: PluginConfig,
  sessionId: string,
): Promise<void> {
  const trimmed = sessionId.trim();
  if (!trimmed) throw new AcpError("session_id is required");
  const cwd = ensureExistingDirectory(config.defaultWorkdir, "AGY_WORKDIR");
  const proc = new AcpProcess(config, [], cwd);
  try {
    await proc.initialize();
    await proc.request("session/close", { sessionId: trimmed }, CONTROL_TIMEOUT_MS);
  } finally {
    await proc.close();
  }
}

export async function runAntigravityPrompt(
  config: PluginConfig,
  request: AcpPromptRequest,
): Promise<AcpPromptResult> {
  const promptText = request.prompt.trim();
  if (!promptText) {
    throw new AcpError("prompt must be a non-empty string");
  }

  const cwd = ensureExistingDirectory(request.cwd ?? config.defaultWorkdir, "cwd");
  const addDirs = (request.addDirs ?? []).map((dir, index) =>
    ensureExistingDirectory(dir, `add_dirs[${index}]`),
  );
  const imageBlocks = loadImageBlocks(request.imagePaths ?? []);
  const requestedModel = (request.model ?? config.defaultModel).trim() || undefined;
  const requestedThinking =
    normalizeThinkingLevel(request.thinkingLevel ?? config.defaultThinkingLevel) || undefined;
  const requestedMode = normalizeMode(request.mode ?? config.defaultMode) || undefined;
  const timeoutMs = request.timeoutMs ?? config.timeoutMs;

  const proc = new AcpProcess(config, addDirs, cwd);
  const textParts: string[] = [];
  const toolMap = new Map<string, AcpToolSummary>();
  let title: string | undefined;

  proc.setNotificationHandler((method, params) => {
    if (method !== "session/update" || !isRecord(params) || !isRecord(params.update)) {
      return;
    }
    const update = params.update;
    const kind = asString(update.sessionUpdate);
    if (kind === "agent_message_chunk") {
      if (isRecord(update.content) && update.content.type === "text" && typeof update.content.text === "string") {
        textParts.push(update.content.text);
      }
      return;
    }
    if (kind === "session_info_update") {
      title = asString(update.title) ?? title;
      return;
    }
    if (kind === "tool_call" || kind === "tool_call_update") {
      const toolCallId = asString(update.toolCallId);
      if (!toolCallId) return;
      const existing = toolMap.get(toolCallId);
      if (!existing && toolMap.size >= MAX_TOOL_EVENTS) return;
      toolMap.set(toolCallId, {
        toolCallId,
        title: asString(update.title) ?? existing?.title ?? "tool",
        kind: asString(update.kind) ?? existing?.kind,
        status: asString(update.status) ?? existing?.status,
      });
    }
  });

  try {
    await proc.initialize();

    const sessionIdParam = request.sessionId?.trim();
    const rawSession = sessionIdParam
      ? await proc.request(
          "session/resume",
          { sessionId: sessionIdParam, cwd, mcpServers: [] },
          CONTROL_TIMEOUT_MS,
        )
      : await proc.request(
          "session/new",
          { cwd, mcpServers: [] },
          CONTROL_TIMEOUT_MS,
        );

    const session = parseSessionMetadata(rawSession);
    const updatedOptions = await applySessionOptions(proc, session, {
      model: requestedModel,
      thinkingLevel: requestedThinking,
      mode: requestedMode,
    });

    const promptBlocks: JsonRecord[] = [
      { type: "text", text: promptText },
      ...imageBlocks,
    ];

    let rawResult: unknown;
    try {
      rawResult = await proc.request(
        "session/prompt",
        { sessionId: session.sessionId, prompt: promptBlocks },
        timeoutMs,
      );
    } catch (error) {
      proc.notify("session/cancel", { sessionId: session.sessionId });
      throw error;
    }

    const stopReason =
      isRecord(rawResult) && typeof rawResult.stopReason === "string"
        ? rawResult.stopReason
        : "end_turn";
    const usage = isRecord(rawResult) ? parseUsage(rawResult.usage) : undefined;

    return {
      sessionId: session.sessionId,
      model:
        configValue(updatedOptions, "model") ||
        requestedModel ||
        session.currentModelId ||
        "default",
      thinkingLevel: configValue(updatedOptions, "thought_level") || requestedThinking || "default",
      mode: configValue(updatedOptions, "mode") || requestedMode || "default",
      stopReason,
      text: textParts.join("").trim(),
      title,
      toolsUsed: [...toolMap.values()],
      permissionDenials: proc.permissionDenials,
      usage,
      tier: session.tier,
    };
  } finally {
    await proc.close();
  }
}
