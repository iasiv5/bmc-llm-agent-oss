# bmc-llm-agent

On-device LLM diagnostic agent service for OpenBMC, built on `@earendil-works/pi-agent-core` and `@earendil-works/pi-ai`. It compiles into a single self-contained Node.js ESM bundle (`dist/agent.mjs`) for arm64/x86_64 BMC targets without shipping `node_modules`.

## Features

- **10 Built-in Official API-Key Providers**:
  - `zai-coding-cn` (Z.AI Coding CN / 智谱 Coding Plan, default)
  - `deepseek` (DeepSeek)
  - `openai` (OpenAI)
  - `anthropic` (Anthropic)
  - `google` (Google Gemini)
  - `openrouter` (OpenRouter)
  - `kimi-coding` (Kimi Coding)
  - `moonshotai-cn` (Moonshot AI CN)
  - `minimax-cn` (MiniMax CN)
  - `qwen-token-plan-cn` (Qwen Token Plan CN)
- **2 Custom Compatible Endpoints**:
  - `openai-compatible` (OpenAI Chat Completions compatible `baseUrl` + `model`, optional key for air-gapped vLLM / Ollama)
  - `anthropic-compatible` (Anthropic Messages compatible `baseUrl` + `model`, optional key)
- **BMC Diagnostic Tools**: `run_command`, `read_file`, `write_file`, `read_journal`.
- **Three-File Configuration Separation**:
  - `config.json` (read-only operator settings: port, TLS certs, default provider/model, CORS)
  - `credentials.json` (`0600`, runtime API keys managed via WebUI / REST API)
  - `custom-providers.json` (`0600`, runtime custom endpoint `baseUrl` and `model`)
- **Same-Origin WebUI Session Auth**: Validates `SESSION` cookie against local `bmcweb:443` (`/redfish/v1/Managers/bmc`), with optional `Bearer` token fallback for CLI debugging.

## Quick Start

Requires **Node.js 22+**.

```bash
npm install
npm run typecheck
npm run build      # outputs single-file dist/agent.mjs
npm test           # runs offline unit + HTTP integration tests
```

Copy `config.example.json` to `/var/lib/bmc-agent/config.json` (or override via `BMC_AGENT_CONFIG`), then run:

```bash
BMC_AGENT_CONFIG=./config.example.json node dist/agent.mjs
```

Environment variable overrides:

| Variable | Default | Purpose |
|---|---|---|
| `BMC_AGENT_CONFIG` | `/var/lib/bmc-agent/config.json` | Read-only service config |
| `BMC_AGENT_CREDENTIALS` | `/var/lib/bmc-agent/credentials.json` | `0600` credential store |
| `BMC_AGENT_CUSTOM_PROVIDERS` | `/var/lib/bmc-agent/custom-providers.json` | `0600` custom endpoint store |

## HTTP API

All endpoints except `GET /healthz` and `OPTIONS *` require either a valid OpenBMC `SESSION` cookie or `Authorization: Bearer <token>` (when `token` is configured).

| Method & Path | Description |
|---|---|
| `GET /healthz` | Unauthenticated liveness check (`{ ok, provider, model }`) |
| `GET /providers` | List all 10 official + 2 custom providers, auth status, and models |
| `POST /providers/:id` | Save provider config (`{ apiKey, verify? }` for official; `{ baseUrl, model, apiKey?, verify? }` for custom) and run optional connectivity probe |
| `DELETE /providers/:id` | Remove stored credential (and custom endpoint config for custom providers) |
| `POST /chat` | Stream SSE agent response (`event: text \| tool \| tool_result \| error \| done`) for `{ message, provider?, model?, history? }` (`history` optional array of `{ role: "user" \| "assistant", content }`, capped at last 20 messages / 32KB; stateless on BMC) |

## Security Boundaries

> **Read before deploying.**

1. **Privilege & Tool Scope**: This service exposes `run_command`, `read_file`, `write_file`, and `read_journal` to the LLM. On OpenBMC it typically runs as `root` or a privileged diagnostic user to inspect `systemd` and `D-Bus`.
2. **Auth Model**: Anyone who holds a valid OpenBMC WebUI `SESSION` cookie (or the configured `Bearer` token) can invoke the agent and its shell tools.
3. **Intended Environment**: Deploy **only** on trusted management networks, lab EVBs, or controlled development/bring-up environments. Do **not** expose port `3000` directly to untrusted networks.
4. **Prompt Injection Awareness**: System logs and command outputs are treated as untrusted data in the system prompt, but prompt injection cannot be guaranteed impossible at the model layer. Always review sensitive actions in controlled environments.

## License

Apache License 2.0 — see [LICENSE](./LICENSE).
