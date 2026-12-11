import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadConfig } from "../src/config.js";
import { FileCredentialStore } from "../src/credential-file-store.js";
import { CustomProviderStore } from "../src/custom-provider-store.js";
import {
  CUSTOM_PROVIDERS,
  OFFICIAL_PROVIDERS,
  buildModel,
  listProvidersStatus,
  probeProvider,
} from "../src/providers.js";

function withTempDir(fn: (dir: string) => Promise<void> | void) {
  const dir = mkdtempSync(join(tmpdir(), "bmc-agent-test-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

test("loadConfig maps legacy zhipu alias and ignores deprecated fields", () =>
  withTempDir((dir) => {
    const cfgPath = join(dir, "config.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        port: 3100,
        defaultProvider: "zhipu",
        model: "glm-5.3-flash",
        copilotModel: "gpt-legacy",
        zhipuProtocol: "anthropic",
      }),
    );
    const cfg = loadConfig(cfgPath);
    assert.equal(cfg.port, 3100);
    assert.equal(cfg.defaultProvider, "zai-coding-cn");
    assert.equal(cfg.model, "glm-5.3-flash");
    assert.equal("copilotModel" in cfg, false);
    assert.equal("zhipuProtocol" in cfg, false);
  }));

test("provider registry exposes exactly 10 official (no github-copilot) and 2 custom providers", () => {
  assert.equal(OFFICIAL_PROVIDERS.length, 10);
  assert.equal(CUSTOM_PROVIDERS.length, 2);
  assert.equal(
    OFFICIAL_PROVIDERS.some((p) => p.id === "github-copilot"),
    false,
  );
  assert.deepEqual(
    CUSTOM_PROVIDERS.map((p) => p.id),
    ["openai-compatible", "anthropic-compatible"],
  );
});

test("CustomProviderStore auto-creates parent dirs, enforces 0600, validates URL, and deletes", () =>
  withTempDir((dir) => {
    const storePath = join(dir, "nested", "dir", "custom-providers.json");
    const store = new CustomProviderStore(storePath);

    assert.throws(() => store.set("openai-compatible", { baseUrl: "ftp://bad.local", model: "qwen2.5" }));
    assert.throws(() => store.set("openai-compatible", { baseUrl: "http://127.0.0.1:11434/v1", model: "" }));

    const saved = store.set("openai-compatible", { baseUrl: "http://127.0.0.1:11434/v1/", model: "qwen2.5:14b" });
    assert.deepEqual(saved, { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:14b" });
    assert.equal(statSync(storePath).mode & 0o777, 0o600);

    const reloaded = new CustomProviderStore(storePath);
    assert.deepEqual(reloaded.get("openai-compatible"), saved);

    reloaded.delete("openai-compatible");
    assert.equal(reloaded.get("openai-compatible"), undefined);
  }));

test("buildModel handles default official, non-default official fallback, and custom providers", () =>
  withTempDir(async (dir) => {
    const cfg = {
      port: 3000,
      token: "",
      certFile: "",
      keyFile: "",
      defaultProvider: "zai-coding-cn",
      model: "glm-5.3-flash",
      corsOrigin: "*",
    };
    const creds = new FileCredentialStore(join(dir, "nested", "credentials.json"));
    const custom = new CustomProviderStore(join(dir, "nested", "custom-providers.json"));

    // Default official uses config.model
    const zai = buildModel(cfg, "zai-coding-cn", creds, custom);
    assert.equal(zai.model.id, "glm-5.3-flash");

    // Non-default official falls back to its own catalog first model (NOT glm-5.3-flash)
    const ds = buildModel(cfg, "deepseek", creds, custom);
    assert.equal(ds.providerId, "deepseek");
    assert.notEqual(ds.model.id, "glm-5.3-flash");

    // Custom openai-compatible without stored API key
    custom.set("openai-compatible", { baseUrl: "http://127.0.0.1:11434/v1", model: "llama3.1" });
    const oaiCustom = buildModel(cfg, "openai-compatible", creds, custom);
    assert.equal(oaiCustom.model.id, "llama3.1");
    assert.equal(oaiCustom.model.api, "openai-completions");

    // Custom anthropic-compatible with stored API key
    custom.set("anthropic-compatible", { baseUrl: "https://proxy.example.test/anthropic", model: "claude-custom" });
    await creds.modify("anthropic-compatible", async () => ({ type: "api_key", key: "demo-value" }));
    const antCustom = buildModel(cfg, "anthropic-compatible", creds, custom);
    assert.equal(antCustom.model.id, "claude-custom");
    assert.equal(antCustom.model.api, "anthropic-messages");

    // listProvidersStatus reflects custom models & authSource
    const statuses = await listProvidersStatus(cfg, creds, custom);
    assert.equal(statuses.length, 12);
    const oaiStatus = statuses.find((s) => s.id === "openai-compatible");
    const antStatus = statuses.find((s) => s.id === "anthropic-compatible");
    assert.deepEqual(oaiStatus?.models, ["llama3.1"]);
    assert.equal(oaiStatus?.authSource, "none");
    assert.equal(oaiStatus?.configured, true);
    assert.deepEqual(antStatus?.models, ["claude-custom"]);
    assert.equal(antStatus?.authSource, "stored credential");
    assert.equal(antStatus?.configured, true);
  }));

test("probeProvider detects pi-ai resolved stopReason=error and passes maxTokens", () =>
  withTempDir(async (dir) => {
    const cfg = {
      port: 3000,
      token: "",
      certFile: "",
      keyFile: "",
      defaultProvider: "zai-coding-cn",
      model: "glm-5.3-flash",
      corsOrigin: "*",
    };
    const creds = new FileCredentialStore(join(dir, "credentials.json"));
    const custom = new CustomProviderStore(join(dir, "custom-providers.json"));

    let seenMaxTokens = 0;
    const errRes = await probeProvider(cfg, "deepseek", creds, custom, undefined, async (_m, _ctx, opts) => {
      seenMaxTokens = opts.maxTokens;
      return { stopReason: "error", errorMessage: "401 invalid credentials" };
    });
    assert.equal(seenMaxTokens, 4);
    assert.equal(errRes.ok, false);
    assert.equal(errRes.error, "401 invalid credentials");

    const okRes = await probeProvider(cfg, "deepseek", creds, custom, undefined, async () => ({
      stopReason: "stop",
    }));
    assert.equal(okRes.ok, true);
  }));
