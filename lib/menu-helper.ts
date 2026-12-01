import { spawn } from "node:child_process";
import {
  checkAntigravityStatus,
  discoverAntigravity,
  isGeminiModelId,
} from "./acp-client.ts";
import { loadConfig } from "./config.ts";

const mode = process.argv[2] ?? "status";
const config = loadConfig(process.env);

if (mode === "status") {
  const status = await checkAntigravityStatus(config);
  if (!status.installed) {
    console.log(
      JSON.stringify({
        state: "missing",
        summary: "Antigravity CLI (agy) is not installed on this server.",
        hint: "Install once on the server: curl -fsSL https://antigravity.google/cli/install.sh | bash — then tap Refresh.",
      }),
    );
    process.exit(0);
  }
  if (!status.authenticated) {
    console.log(
      JSON.stringify({
        state: "auth_required",
        summary: `Antigravity ACP ${status.agentVersion ?? ""} is ready, not signed in yet.`.trim(),
        hint: "Tap Sign in to Google below (or set GEMINI_API_KEY).",
      }),
    );
    process.exit(0);
  }
  const tier = status.tier?.name ? ` · ${status.tier.name}` : "";
  const count =
    status.geminiModelCount !== undefined
      ? ` · ${status.geminiModelCount} Gemini models`
      : "";
  const activeModel =
    config.defaultModel || status.currentModelId || "server default";
  console.log(
    JSON.stringify({
      state: "ok",
      summary: `Connected${tier}${count}`,
      detail: `Model: ${activeModel} · Permissions: ${config.permissions} · ACP ${status.agentVersion ?? ""}`.trim(),
    }),
  );
  process.exit(0);
}

if (mode === "models") {
  try {
    const { session } = await discoverAntigravity(config);
    const modelConfig = session.configOptions.find((o) => o.id === "model");
    const baseOptions =
      modelConfig?.options
        ?.filter((o) => isGeminiModelId(o.value))
        .map((o) => ({ value: o.value, label: o.name ?? o.value })) ?? [];
    if (baseOptions.length > 0) {
      console.log(JSON.stringify(baseOptions));
    } else {
      const fallback = session.availableModels
        .filter((m) => isGeminiModelId(m.modelId))
        .map((m) => ({ value: m.modelId, label: m.name }));
      console.log(JSON.stringify(fallback));
    }
  } catch {
    console.log("[]");
  }
  process.exit(0);
}

if (mode === "login") {
  const child = spawn(config.command, [...config.baseArgs, "acp", "--login"], {
    env: { ...config.childEnv },
    stdio: "inherit",
  });
  child.on("error", (error: Error) => {
    console.error(error.message);
    process.exit(1);
  });
  child.on("close", (code) => {
    process.exit(code ?? 1);
  });
} else {
  console.error(`Unknown menu-helper mode: ${mode}`);
  process.exit(2);
}
