import { createModels, createProvider, envApiKeyAuth } from "@earendil-works/pi-ai";
import type { Credential, CredentialStore, Model, Provider } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { zaiCodingCnProvider } from "@earendil-works/pi-ai/providers/zai-coding-cn";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { kimiCodingProvider } from "@earendil-works/pi-ai/providers/kimi-coding";
import { moonshotaiCnProvider } from "@earendil-works/pi-ai/providers/moonshotai-cn";
import { minimaxCnProvider } from "@earendil-works/pi-ai/providers/minimax-cn";
import { qwenTokenPlanCnProvider } from "@earendil-works/pi-ai/providers/qwen-token-plan-cn";
import { normalizeProviderAlias, type AgentConfig } from "./config.js";
import type { CustomProviderEntry, CustomProviderStore } from "./custom-provider-store.js";

export type ProviderKind = "official" | "custom";

export interface OfficialProviderMeta {
  readonly id: string;
  readonly name: string;
  readonly kind: "official";
  readonly factory: () => Provider<any>;
}

export interface CustomProviderMeta {
  readonly id: "openai-compatible" | "anthropic-compatible";
  readonly name: string;
  readonly kind: "custom";
  readonly protocol: "openai-completions" | "anthropic-messages";
}

export interface ProviderStatusItem {
  id: string;
  name: string;
  kind: ProviderKind;
  configured: boolean;
  authSource: string | null;
  models: string[];
  baseUrl?: string;
  defaultModel?: string;
}

export interface ProbeResult {
  ok: boolean;
  error?: string;
  latencyMs: number;
}

export const OFFICIAL_PROVIDERS: readonly OfficialProviderMeta[] = [
  { id: "zai-coding-cn", name: "Z.AI Coding CN (智谱)", kind: "official", factory: zaiCodingCnProvider },
  { id: "deepseek", name: "DeepSeek", kind: "official", factory: deepseekProvider },
  { id: "openai", name: "OpenAI", kind: "official", factory: openaiProvider },
  { id: "anthropic", name: "Anthropic", kind: "official", factory: anthropicProvider },
  { id: "google", name: "Google Gemini", kind: "official", factory: googleProvider },
  { id: "openrouter", name: "OpenRouter", kind: "official", factory: openrouterProvider },
  { id: "kimi-coding", name: "Kimi Coding", kind: "official", factory: kimiCodingProvider },
  { id: "moonshotai-cn", name: "Moonshot AI CN", kind: "official", factory: moonshotaiCnProvider },
  { id: "minimax-cn", name: "MiniMax CN", kind: "official", factory: minimaxCnProvider },
  { id: "qwen-token-plan-cn", name: "Qwen Token Plan CN", kind: "official", factory: qwenTokenPlanCnProvider },
];

export const CUSTOM_PROVIDERS: readonly CustomProviderMeta[] = [
  {
    id: "openai-compatible",
    name: "OpenAI-Compatible (Custom)",
    kind: "custom",
    protocol: "openai-completions",
  },
  {
    id: "anthropic-compatible",
    name: "Anthropic-Compatible (Custom)",
    kind: "custom",
    protocol: "anthropic-messages",
  },
];

const OFFICIAL_MAP = new Map<string, OfficialProviderMeta>(OFFICIAL_PROVIDERS.map((p) => [p.id, p]));
const CUSTOM_MAP = new Map<string, CustomProviderMeta>(CUSTOM_PROVIDERS.map((p) => [p.id, p]));

export function normalizeProviderId(id: string): string {
  return normalizeProviderAlias(id);
}

export function isOfficialProvider(id: string): boolean {
  return OFFICIAL_MAP.has(normalizeProviderId(id));
}

export function isCustomProvider(id: string): boolean {
  return CUSTOM_MAP.has(normalizeProviderId(id));
}

export function isKnownProvider(id: string): boolean {
  const norm = normalizeProviderId(id);
  return OFFICIAL_MAP.has(norm) || CUSTOM_MAP.has(norm);
}

/** 为免鉴权自定义端点包装 CredentialStore：当目标自定义 provider 无存储 Key 时回退占位 "no-key" */
function withCustomNoKeyFallback(store: CredentialStore, customProviderId: string): CredentialStore {
  return {
    async read(providerId, options) {
      const existing = await store.read(providerId, options);
      if (existing) return existing;
      if (providerId === customProviderId) {
        return { type: "api_key", key: "no-key" } as Credential;
      }
      return undefined;
    },
    list: (options) => store.list(options),
    modify: (providerId, fn, options) => store.modify(providerId, fn, options),
    delete: (providerId, options) => store.delete(providerId, options),
  };
}

function buildCustomPiProvider(meta: CustomProviderMeta, entry: CustomProviderEntry, modelId: string): Provider<any> {
  const baseModel = {
    id: modelId,
    name: modelId,
    provider: meta.id,
    baseUrl: entry.baseUrl,
    reasoning: false,
    input: ["text"] as ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 8192,
    type: "chat" as const,
  };

  if (meta.protocol === "openai-completions") {
    return createProvider({
      id: meta.id,
      name: meta.name,
      baseUrl: entry.baseUrl,
      auth: { apiKey: envApiKeyAuth(`${meta.name} API key`, []) },
      models: [{ ...baseModel, api: "openai-completions" as const }],
      api: openAICompletionsApi(),
    });
  }

  return createProvider({
    id: meta.id,
    name: meta.name,
    baseUrl: entry.baseUrl,
    auth: { apiKey: envApiKeyAuth(`${meta.name} API key`, []) },
    models: [{ ...baseModel, api: "anthropic-messages" as const }],
    api: anthropicMessagesApi(),
  });
}

/**
 * 构建指定 provider 的 Models 实例与目标 Model。
 * 回退规则：
 * - 官方默认 provider：modelOverride || config.model（不在目录内时回退目录首项）
 * - 官方非默认 provider：modelOverride || 目录首项
 * - 自定义 provider：modelOverride || customStore.get(id).model
 */
export function buildModel(
  config: AgentConfig,
  providerId: string,
  credentials: CredentialStore,
  customStore: CustomProviderStore,
  modelOverride?: string,
): { models: ReturnType<typeof createModels>; model: Model<any>; providerId: string } {
  const normId = normalizeProviderId(providerId || config.defaultProvider);

  const official = OFFICIAL_MAP.get(normId);
  if (official) {
    const models = createModels({ credentials });
    models.setProvider(official.factory());
    const catalog = models.getModels(normId);
    let targetId = modelOverride?.trim() || "";
    if (!targetId) {
      if (normId === config.defaultProvider && config.model && catalog.some((m) => m.id === config.model)) {
        targetId = config.model;
      } else {
        targetId = catalog[0]?.id ?? "";
      }
    }
    const model = models.getModel(normId, targetId);
    if (!model) {
      const known = catalog.slice(0, 8).map((m) => m.id).join(", ");
      throw new Error(`model not found: ${normId}/${targetId} (known: ${known})`);
    }
    return { models, model, providerId: normId };
  }

  const customMeta = CUSTOM_MAP.get(normId);
  if (customMeta) {
    const entry = customStore.get(normId);
    if (!entry) {
      throw new Error(`custom provider not configured: ${normId}`);
    }
    const targetId = modelOverride?.trim() || entry.model;
    const models = createModels({ credentials: withCustomNoKeyFallback(credentials, normId) });
    models.setProvider(buildCustomPiProvider(customMeta, entry, targetId));
    const model = models.getModel(normId, targetId);
    if (!model) {
      throw new Error(`model not found: ${normId}/${targetId}`);
    }
    return { models, model, providerId: normId };
  }

  throw new Error(`unknown provider: ${providerId}`);
}

/** 列出全部 10 官方 + 2 自定义 Provider 的配置状态与模型目录 */
export async function listProvidersStatus(
  config: AgentConfig,
  credentials: CredentialStore,
  customStore: CustomProviderStore,
): Promise<ProviderStatusItem[]> {
  const out: ProviderStatusItem[] = [];

  for (const meta of OFFICIAL_PROVIDERS) {
    const models = createModels({ credentials });
    models.setProvider(meta.factory());
    const catalog = models.getModels(meta.id).map((m) => m.id);
    const auth = await models.checkAuth(meta.id);
    const defaultModel =
      meta.id === config.defaultProvider && catalog.includes(config.model) ? config.model : catalog[0];
    out.push({
      id: meta.id,
      name: meta.name,
      kind: "official",
      configured: Boolean(auth),
      authSource: auth?.source ?? null,
      models: catalog,
      defaultModel,
    });
  }

  for (const meta of CUSTOM_PROVIDERS) {
    const entry = customStore.get(meta.id);
    const cred = await credentials.read(meta.id);
    if (!entry) {
      out.push({
        id: meta.id,
        name: meta.name,
        kind: "custom",
        configured: false,
        authSource: null,
        models: [],
      });
    } else {
      out.push({
        id: meta.id,
        name: meta.name,
        kind: "custom",
        configured: true,
        authSource: cred ? "stored credential" : "none",
        models: [entry.model],
        baseUrl: entry.baseUrl,
        defaultModel: entry.model,
      });
    }
  }

  return out;
}

export type CompleteSimpleFn = (
  model: Model<any>,
  context: { messages: Array<{ role: "user"; content: string; timestamp: number }> },
  options: { maxTokens: number; signal: AbortSignal },
) => Promise<{ stopReason?: string; errorMessage?: string }>;

/**
 * 通过 pi-ai 发起最小连通性探测（maxTokens: 4, 20s 超时）。
 * pi-ai@1.4.0 在 auth/HTTP/超时失败时 resolve stopReason === "error" 而非 reject，必须显式判定。
 */
export async function probeProvider(
  config: AgentConfig,
  providerId: string,
  credentials: CredentialStore,
  customStore: CustomProviderStore,
  modelOverride?: string,
  completeFn?: CompleteSimpleFn,
): Promise<ProbeResult> {
  const started = Date.now();
  try {
    const { models, model } = buildModel(config, providerId, credentials, customStore, modelOverride);
    const invoke: CompleteSimpleFn = completeFn ?? ((m, ctx, opts) => models.completeSimple(m, ctx as any, opts));
    const msg = await invoke(
      model,
      { messages: [{ role: "user", content: "ping", timestamp: Date.now() }] },
      { maxTokens: 4, signal: AbortSignal.timeout(20_000) },
    );
    const latencyMs = Date.now() - started;
    if (msg?.stopReason === "error") {
      return { ok: false, error: msg.errorMessage || "probe failed", latencyMs };
    }
    return { ok: true, latencyMs };
  } catch (e: any) {
    const latencyMs = Date.now() - started;
    const errText = e?.cause?.code ? `${e.message} (${e.cause.code})` : String(e?.message ?? e);
    return { ok: false, error: errText, latencyMs };
  }
}
