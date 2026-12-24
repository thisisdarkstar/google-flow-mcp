# google-flow-mcp

A unified **Model Context Protocol (MCP)** server that lets any AI agent (Claude Code, Claude Desktop, Cursor, Codex, Antigravity) generate **images** and **videos** with **Google Flow** (`flow.google.com`) using your own signed-in Chrome profile and Flow credits — no separate pay-per-use API key required.

Built by combining the strongest engineering patterns from:
- [`GTAI-1/flow-mcp`](https://github.com/GTAI-1/flow-mcp) — clean TypeScript CDP architecture, dual classic + Agent-first layout handling, human-paced serial queue, async task timeouts (`flow_wait`), and prompt playbook.
- [`Mitanshp5/Google-Flow_MCP`](https://github.com/Mitanshp5/Google-Flow_MCP) — account safety circuit breaker, passive `batchexecute` RPC telemetry, persistent credit ledger, and 4×2 FFmpeg QA contact sheets.
- [`ffroliva/gflow-cli`](https://github.com/ffroliva/gflow-cli) — `--no-spend` hard lockout flag and structured `charged: "no" | "yes" | "unknown"` error contracts.

---

## Key Features

- **Zero credential sharing:** Launches a dedicated Chrome profile (`~/.google-flow-mcp/chrome-profile`) via Chrome DevTools Protocol (CDP). You sign in once manually; your everyday browser profile is never touched.
- **Dual Flow layout support:** Works with both Flow's classic composer (`Flow Agent` switch) and the newer Agent-first layout (`/image`, `/video`, `/animate`).
- **Account safety circuit breaker:** Detects unusual-activity, CAPTCHA, and rate-limit signals (in both RPC responses and visible page text) and enforces persistent cooldowns in `~/.google-flow-mcp/security/account-cooldowns.json`.
- **Passive RPC telemetry:** Passively observes `batchexecute` responses (`ogiZ0b`, `eb1hJf`, `YhhmEf`, `nprQif`, `MZZa6b`, `jwpduf`) to capture `operationIds` and `mediaIds`. Never invokes private RPCs directly.
- **Credit protection:**
  - `dry_run: true` fills prompts/settings and reads live quotes **without clicking Generate**.
  - Live `max_credits` per-scene cap + persistent per-project budget ledger (`flow_budget`).
  - `--no-spend` / `FLOW_MCP_NO_SPEND=1` hard lockout to disable all paid video generations.
  - Refuses blind retries when `charged` status is `"unknown"`.
- **Timeout-safe async MCP calls:** Slow browser operations return a `task_id` before hitting typical 60s MCP client timeouts; poll `flow_wait` to collect the result.
- **Local FFmpeg helpers (optional, 0 credits):** Frame chaining (`chain_previous`), 4×2 video QA contact sheets (`flow_contact_sheet`), and clip assembly (`flow_assemble`).

---

## Requirements

- **Node.js >= 20.11** (Node 22/24 recommended)
- **Google Chrome** installed
- A Google account with access to [Google Flow](https://flow.google.com/)
- **FFmpeg** *(optional)* — for `chain_previous`, `flow_contact_sheet`, and `flow_assemble`

---

## Quick Start

```bash
npm install
npm run build
npm test
```

### 1. Sign in once

```bash
npm run login
```

In the dedicated Chrome window that opens:
1. Sign in to your Google account.
2. Open or create a Flow project (`https://flow.google.com/`).
3. Leave the Chrome window open while using the MCP server.

### 2. Connect to an MCP client

**Claude Code:**
```bash
claude mcp add --scope user google-flow -- node D:/Projects/google-flow-mcp/dist/index.js
```

**Antigravity / Claude Desktop / Cursor (`mcp_config.json`):**
```json
{
  "mcpServers": {
    "google-flow": {
      "command": "node",
      "args": ["D:\\Projects\\google-flow-mcp\\dist\\index.js"]
    }
  }
}
```

**Safe image-only (`--no-spend`) mode:**
```json
{
  "mcpServers": {
    "google-flow-free": {
      "command": "node",
      "args": ["D:\\Projects\\google-flow-mcp\\dist\\index.js", "--no-spend"]
    }
  }
}
```

---

## Tools

| Tool | Purpose |
|---|---|
| `flow_status` | Session state (signed in, project open, layout, plan, credits, cooldown), queue counts, and prompt playbook |
| `flow_generate` | Queue one or more image/video generations with live quote checking, `dry_run`, frames/refs, `chain_previous`, and `technique` presets |
| `flow_wait` | Wait for queued job IDs or slow `task_id` calls (returns within ~40s) |
| `flow_cancel` | Cancel a queued job before it starts |
| `flow_retry` | Retry a failed/cancelled job (blocked if `charged: "unknown"`) |
| `flow_assets` | List images, videos, and characters in the open Flow project |
| `flow_download` | Download an existing Flow asset by exact title (0 credits) |
| `flow_trash` | Move a single uniquely titled asset to Flow's recoverable Trash |
| `flow_budget` | Inspect or set the persistent credit budget cap for a project |
| `flow_techniques` | List curated camera, lighting, product, transition, and style prompt presets |
| `flow_contact_sheet` | Extract a 4×2 frame grid JPG from a local video using FFmpeg (0 credits) |
| `flow_assemble` | Concatenate local MP4 clips with optional audio/narration via FFmpeg (0 credits) |

---

## Architecture

```mermaid
flowchart LR
  Agent["AI Agent (Claude / Cursor / Codex / Antigravity)"] -->|stdio MCP| Server["google-flow-mcp (src/index.ts)"]
  Server --> Queue["Serial Queue (25-70s pause)"]
  Queue --> Driver["Flow Driver (src/flow.ts)"]
  Driver --> Safety["Circuit Breaker + Credit Ledger"]
  Driver --> Telemetry["Passive batchexecute RPC Observer"]
  Driver -->|Playwright CDP| Chrome["Dedicated Chrome Profile (?hl=en)"]
  Chrome --> Flow["Google Flow (flow.google.com)"]
```

---

## Agent Skill

In addition to the built-in `PLAYBOOK` returned by `flow_status`, this repo includes a portable agent skill at [`skills/google-flow/SKILL.md`](skills/google-flow/SKILL.md) compatible with Antigravity, Claude Code, and Codex.

To install it globally for Antigravity:
```powershell
New-Item -ItemType Directory -Force "$HOME\.gemini\config\skills\google-flow" | Out-Null
Copy-Item "skills\google-flow\SKILL.md" "$HOME\.gemini\config\skills\google-flow\SKILL.md"
```

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `FLOW_MCP_HOME` | `~/.google-flow-mcp` | Directory for profile, security cooldowns, and credit ledger |
| `FLOW_MCP_PROFILE_DIR` | `<HOME>/chrome-profile` | Dedicated Chrome user data dir |
| `FLOW_MCP_OUTPUT` | `~/google-flow-mcp-out` | Default download directory for generated media |
| `FLOW_MCP_CDP_PORT` | `9333` | Remote debugging port for Chrome CDP |
| `FLOW_MCP_CDP_URL` | `http://127.0.0.1:<PORT>` | Override CDP URL to attach to an already-running Chrome |
| `FLOW_MCP_CHROME` | auto-detected | Explicit path to Chrome executable |
| `FLOW_MCP_NO_SPEND` | `false` | Hard-disable paid video generation |
| `FLOW_MCP_MAX_CREDITS` | `25` | Default per-scene credit cap |
| `FLOW_MCP_PROJECT_BUDGET` | `50` | Default per-project cumulative credit budget |
| `FLOW_MCP_PAUSE_MIN_S` | `25` | Minimum random human-paced pause between generations |
| `FLOW_MCP_PAUSE_MAX_S` | `70` | Maximum random human-paced pause between generations |
| `FLOW_MCP_DEBUG` | `false` | Log debug info to stderr |
