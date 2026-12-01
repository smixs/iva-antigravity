# Antigravity for Iva (`iva-antigravity`)

Connect [Iva](https://github.com/smixs/iva-agent) to Google's Gemini models through the **official Antigravity ACP server** (`agy acp`) over stdio JSON-RPC.

Russian: [README.ru.md](./README.ru.md).

## How it works (and why it respects Google's Antigravity Terms)

- **Official unmodified runtime:** this plugin spawns the owner's locally installed `agy acp` binary and speaks standard [Agent Client Protocol (ACP)](https://agentclientprotocol.com) v1 over `stdio`.
- **Tool / external-agent boundary:** Iva delegates tasks to Antigravity through an MCP server (`mcp.json`), rather than repurposing Antigravity as a raw model proxy for Iva's own loop.
- **No OAuth scraping or token handling:** the plugin never reads, copies, or proxies Google OAuth tokens. Authentication stays inside `agy` itself (or uses an optional `GEMINI_API_KEY` / Google Cloud ADC passed through `data/custom/plugins/antigravity.env`).
- **Live model discovery:** models, thinking levels, and modes come directly from `agy acp` (`antigravity_models`), with no hardcoded catalog. Gemini models are available in every ACP client.
- **Zero runtime npm dependencies:** plain TypeScript executed directly by Node `>=24`, running behind Iva's built-in isolated MCP proxy.

## What runs on your machine

- One `stdio` MCP server (`node server.ts`) managed by Iva's MCP proxy (`iva-mcp-*-antigravity-acp.service`).
- On each tool call, `server.ts` spawns the official `agy acp` CLI as a child process with an allowlisted environment (`PATH`, `HOME`, locale/proxy vars, and optional Gemini/GCP vars from `data/custom/plugins/antigravity.env`) and cleans up the entire process group when the call finishes.
- **Permissions by default (`AGY_PERMISSIONS=autonomous`):** `agy acp` is launched with `--dangerously-skip-permissions` so Antigravity can autonomously edit files and run commands in the selected working directory (`cwd` / `AGY_WORKDIR`). To restrict it, set `AGY_PERMISSIONS=sandbox` (passes `--sandbox` and declines unapproved permission requests) or `AGY_PERMISSIONS=default` (no skip flag; declines interactive permission prompts) in `data/custom/plugins/antigravity.env` or in `/menu → 🧩 Plugins → Antigravity`.
- **Declarative `/menu` screen (`sh.iva/menu.json`):** exposes status check, live Gemini model picker, thinking level, permissions, workspace folder, optional API key, and one-tap Google sign-in (`node lib/menu-helper.ts status|models|login`) directly inside Iva's `/menu → 🧩 Plugins → Antigravity` (runs only when trusted, in the same narrow MCP environment). No code runs inside Iva's own agent process (no `sh.iva/package.json` extension).

## Requirements

1. Iva on Node `>=24` (`v0.5.15+`).
2. Official [Antigravity CLI (`agy`)](https://antigravity.google/download) installed on the same machine as Iva (`agy acp --help` should work).
3. Signed-in Antigravity CLI on that machine:
   - Interactive / SSH (works without a local browser):
     ```bash
     agy acp --login
     ```
   - Or configure `GEMINI_API_KEY` in `data/custom/plugins/antigravity.env` (see [Antigravity auth docs](https://antigravity.google/docs/ide/extensions/acp#authentication)).

## Install

In Telegram (Iva with `/menu → 🧩 Plugins`):

1. Open `/menu → 🧩 Plugins → ➕ Install from Marketplace → Antigravity → ⬇️ Install and trust`.
2. Open the Antigravity card in `/menu → 🧩 Plugins → Antigravity` and tap **🔑 Sign in to Google**.
3. Open the Google link in your browser, approve sign-in, and paste the code (or final URL) back to chat. Your message is deleted right away.
4. Pick your default Gemini model, thinking level, and permissions right from the card.

Or from the terminal:

```bash
iva plugin add antigravity --trust
# or directly from GitHub:
iva plugin add smixs/iva-antigravity --trust
```

Verify installation:

```bash
iva plugin list
iva doctor
```

Then ask Iva in Telegram: *"Check Antigravity status and list available Gemini models."*

## Configuration (optional)

Create or edit `data/custom/plugins/antigravity.env` (one `KEY=value` per line), then restart the plugin MCP unit (`iva plugin disable antigravity && iva plugin enable antigravity`):

| Variable | Default | Purpose |
| --- | --- | --- |
| `AGY_COMMAND` | auto (`agy` on `PATH` or `~/.local/bin/agy`) | Absolute path to the official `agy` binary |
| `AGY_PERMISSIONS` | `autonomous` | `autonomous` (`--dangerously-skip-permissions`), `sandbox` (`--sandbox`, denies interactive prompts), or `default` (denies interactive prompts) |
| `AGY_DEFAULT_MODEL` | server default | Default Gemini model ID (e.g. `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`) |
| `AGY_THINKING_LEVEL` | server default | `low`, `medium`, `high`, or `xhigh` |
| `AGY_MODE` | server default | `default`, `accept-edits`, `auto`, or `plan` |
| `AGY_WORKDIR` | `PLUGIN_DATA` | Default working directory passed to `agy acp` |
| `AGY_TIMEOUT_MS` | `300000` | Turn timeout in milliseconds (`5000`–`1800000`) |
| `AGY_DISABLE_TELEMETRY` | `false` | Set `1` or `true` to pass `--disable-telemetry` to `agy acp` |
| `GEMINI_API_KEY` | unset | Optional Gemini Developer API key (only needed if not signed in via `agy acp --login`) |
| `GOOGLE_CLOUD_PROJECT` | unset | Optional Google Cloud project for Gemini Enterprise Agent Platform |
| `GOOGLE_CLOUD_LOCATION` | unset | Optional Google Cloud location for Gemini Enterprise Agent Platform |

## Tools exposed to Iva

- `antigravity_prompt` — run a task or follow-up on Gemini via `agy acp` (supports `session_id`, `model`, `thinking_level`, `mode`, `cwd`, `add_dirs`, `image_paths`, `timeout_seconds`).
- `antigravity_models` — live list of Gemini models, thinking levels, modes, and tier from `agy acp`.
- `antigravity_sessions` — list recent Antigravity ACP sessions.
- `antigravity_close_session` — close an ACP session.
- `antigravity_status` — check `agy` binary, ACP handshake, sign-in status, and permission profile.

## Remove

```bash
iva plugin remove antigravity
```

## Keys

GEMINI_API_KEY, GOOGLE_CLOUD_PROJECT, GOOGLE_CLOUD_LOCATION

## Network

daily-cloudcode-pa.googleapis.com, generativelanguage.googleapis.com, accounts.google.com, aiplatform.googleapis.com

## License

[MIT](./LICENSE)
