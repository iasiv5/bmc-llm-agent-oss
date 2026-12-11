import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** 自定义兼容端点非敏感配置（baseUrl + model） */
export interface CustomProviderEntry {
  baseUrl: string;
  model: string;
}

export function validateCustomProviderEntry(entry: unknown): CustomProviderEntry {
  if (!entry || typeof entry !== "object") {
    throw new Error("custom provider payload must be an object");
  }
  const rec = entry as Record<string, unknown>;
  const baseUrl = String(rec.baseUrl ?? "").trim();
  const model = String(rec.model ?? "").trim();
  if (!baseUrl) throw new Error("baseUrl is required");
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error(`invalid baseUrl: ${baseUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`baseUrl must use http:// or https://: ${baseUrl}`);
  }
  if (!model) throw new Error("model is required");
  return { baseUrl: baseUrl.replace(/\/+$/, ""), model };
}

/**
 * 文件版自定义 Provider 存储（0600 JSON：{ [providerId]: { baseUrl, model } }）。
 * 与只读 config.json 分离，避免 WebUI 编辑覆盖运维基础配置。
 */
export class CustomProviderStore {
  private cache: Map<string, CustomProviderEntry> | null = null;

  constructor(readonly path: string) {}

  private load(): Map<string, CustomProviderEntry> {
    if (this.cache) return this.cache;
    const map = new Map<string, CustomProviderEntry>();
    if (existsSync(this.path)) {
      try {
        const raw = JSON.parse(readFileSync(this.path, "utf8")) as Record<string, CustomProviderEntry>;
        for (const [k, v] of Object.entries(raw)) {
          if (v && typeof v.baseUrl === "string" && typeof v.model === "string") {
            map.set(k, { baseUrl: v.baseUrl, model: v.model });
          }
        }
      } catch {
        // 损坏文件视同空库，下次写入重建
      }
    }
    this.cache = map;
    return map;
  }

  private save(map: Map<string, CustomProviderEntry>) {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(Object.fromEntries(map), null, 2), { mode: 0o600 });
  }

  get(providerId: string): CustomProviderEntry | undefined {
    return this.load().get(providerId);
  }

  set(providerId: string, entry: CustomProviderEntry): CustomProviderEntry {
    const validated = validateCustomProviderEntry(entry);
    const map = this.load();
    map.set(providerId, validated);
    this.save(map);
    return validated;
  }

  delete(providerId: string): void {
    const map = this.load();
    if (map.delete(providerId)) {
      this.save(map);
    }
  }

  list(): Record<string, CustomProviderEntry> {
    return Object.fromEntries(this.load());
  }
}

export function customProviderStorePath(): string {
  return process.env.BMC_AGENT_CUSTOM_PROVIDERS ?? "/var/lib/bmc-agent/custom-providers.json";
}
