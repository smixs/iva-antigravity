import { shutdownAllAcpProcesses } from "./lib/acp-client.ts";
import { loadConfig } from "./lib/config.ts";
import { startMcpStdioServer } from "./lib/mcp-protocol.ts";
import { ANTIGRAVITY_TOOLS, createToolDispatcher } from "./lib/tools.ts";

const config = loadConfig(process.env);
const callTool = createToolDispatcher(config);

let shuttingDown = false;
const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  await shutdownAllAcpProcesses();
};

process.on("SIGTERM", () => {
  void shutdown().finally(() => process.exit(0));
});
process.on("SIGINT", () => {
  void shutdown().finally(() => process.exit(0));
});

const server = startMcpStdioServer({
  name: "iva-antigravity",
  version: "0.1.0",
  tools: ANTIGRAVITY_TOOLS,
  callTool,
  onClose: shutdown,
});

await server.done;
