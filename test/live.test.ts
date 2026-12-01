import test from "node:test";
import assert from "node:assert/strict";
import {
  checkAntigravityStatus,
  closeAntigravitySession,
  discoverAntigravity,
  isGeminiModelId,
  runAntigravityPrompt,
} from "../lib/acp-client.ts";
import { loadConfig } from "../lib/config.ts";

const LIVE = process.env.IVA_ANTIGRAVITY_LIVE === "1";

test(
  "live official agy acp round-trip (status, models, prompt, resume, close)",
  { skip: !LIVE },
  async () => {
    const config = loadConfig(process.env);
    const status = await checkAntigravityStatus(config);
    assert.equal(status.installed, true, status.authError);
    assert.equal(status.authenticated, true, status.authError);

    const { session } = await discoverAntigravity(config);
    const geminiModels = session.availableModels.filter((m) => isGeminiModelId(m.modelId));
    assert.ok(geminiModels.length > 0, "expected at least one Gemini model from agy acp");

    const first = await runAntigravityPrompt(config, {
      prompt: "Reply with exactly one word: LIVE_ACP_OK",
      model: "gemini-4-carbon",
      thinkingLevel: "low",
    });
    assert.ok(first.sessionId.length > 0);
    assert.match(first.text, /LIVE_ACP_OK/);

    const second = await runAntigravityPrompt(config, {
      sessionId: first.sessionId,
      prompt: "What exact word did you just reply with? Reply with only that word.",
    });
    assert.equal(second.sessionId, first.sessionId);
    assert.match(second.text, /LIVE_ACP_OK/);

    await closeAntigravitySession(config, first.sessionId);
  },
);
