import { readFileSync } from "node:fs";

/** 只读运维基础配置（/var/lib/bmc-agent/config.json） */
export interface AgentConfig {
  port: number;
  token: string;
  certFile: string;
  keyFile: string;
  defaultProvider: string;
  /** 默认模型 ID（当使用 defaultProvider 时优先） */
  model: string;
  /** CORS 允许的 WebUI origin，"*" 表示不限 */
  corsOrigin: string;
}

const DEFAULTS = {
  port: 3000,
  defaultProvider: "zai-coding-cn",
  model: "glm-5.3-flash",
  corsOrigin: "*",
};

/** 兼容旧版 provider 别名（如 "zhipu" → "zai-coding-cn"） */
export function normalizeProviderAlias(id: string): string {
  const trimmed = id.trim();
  if (trimmed === "zhipu") return "zai-coding-cn";
  return trimmed;
}

/**
 * 从指定路径（或 BMC_AGENT_CONFIG，默认 /var/lib/bmc-agent/config.json）只读加载基础配置。
 * 静默忽略已废弃字段（copilotModel、zhipuProtocol）。
 */
export function loadConfig(configPath?: string): AgentConfig {
  const path = configPath ?? process.env.BMC_AGENT_CONFIG ?? "/var/lib/bmc-agent/config.json";
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch (e: any) {
    if (e?.code === "ENOENT") {
      throw new Error(`config not found: ${path} (set BMC_AGENT_CONFIG to override)`);
    }
    throw new Error(`config parse failed: ${path}: ${e?.message ?? e}`);
  }

  const rawDefault =
    typeof raw.defaultProvider === "string" && raw.defaultProvider.trim()
      ? raw.defaultProvider
      : DEFAULTS.defaultProvider;

  return {
    port: typeof raw.port === "number" ? raw.port : DEFAULTS.port,
    token: typeof raw.token === "string" && raw.token ? raw.token : "",
    certFile: typeof raw.certFile === "string" ? raw.certFile : "",
    keyFile: typeof raw.keyFile === "string" ? raw.keyFile : "",
    defaultProvider: normalizeProviderAlias(rawDefault),
    model: typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : DEFAULTS.model,
    corsOrigin: typeof raw.corsOrigin === "string" && raw.corsOrigin ? raw.corsOrigin : DEFAULTS.corsOrigin,
  };
}
