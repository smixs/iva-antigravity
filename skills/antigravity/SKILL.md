---
name: antigravity
description: Use when delegating coding, research, or Gemini model tasks to Google Antigravity through official agy acp.
---

# Antigravity (Official ACP)

This plugin connects Iva to Google Antigravity through the official `agy acp` stdio server (MCP connection `mcp-antigravity--acp`). Antigravity runs as its own unmodified agent with its own local Google login — Iva never reads or proxies Google OAuth tokens.

## Tools

Discover them via `connection_search` (`mcp-antigravity--acp`):

- `antigravity_prompt`: send a task or follow-up to Gemini models (`prompt`, optional `session_id`, `model`, `thinking_level`, `mode`, `cwd`, `add_dirs`, `image_paths`, `timeout_seconds`).
- `antigravity_models`: query the live list of Gemini models, thinking levels, modes, and account tier from `agy acp`.
- `antigravity_sessions`: list recent Antigravity ACP sessions so you can resume prior work.
- `antigravity_close_session`: close a finished ACP session.
- `antigravity_status`: verify that `agy` is installed and signed in, and inspect the active permission profile.

## Workflow

1. **Check status first on setup errors.** If a call fails with `Authentication required` or `not found`, run `antigravity_status` and give the owner the exact next step (`agy acp --login` works over SSH without a browser, or setting `GEMINI_API_KEY` in `data/custom/plugins/antigravity.env`).
2. **Pick live Gemini models.** Never guess model IDs. Call `antigravity_models` when the owner asks what Gemini models are available or wants a specific tier (`gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`) and thinking level (`low`, `medium`, `high`, `xhigh`).
3. **Pass a clear workspace.** When delegating coding or file tasks, pass `cwd` pointing to the target repository or folder (and `add_dirs` if extra folders are needed). By default, `agy acp` runs with `--dangerously-skip-permissions` so it can edit files and run commands inside that workspace; ask the owner before delegating destructive or irreversible actions.
4. **Reuse `session_id` for follow-ups.** Save the `session_id` returned by `antigravity_prompt` and pass it back on follow-up steps so Antigravity keeps its full session context without replaying history.
5. **Attach images natively.** When the task involves local screenshots or photos, pass their paths in `image_paths` (up to 4 images, png/jpg/webp/gif).
6. **Report facts clearly.** Summarize Antigravity's answer, note which files or tools it touched (`tools_used`), and include the `session_id` if the owner may want to continue the thread.
