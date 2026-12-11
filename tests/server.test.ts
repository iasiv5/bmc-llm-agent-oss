import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { FileCredentialStore } from "../src/credential-file-store.js";
import { CustomProviderStore } from "../src/custom-provider-store.js";
import { createAgentServer } from "../src/server.js";

const AUTH_HEADER_TOKEN = "unit-test-bearer-val";

async function withServer(
  fn: (baseUrl: string, paths: { credPath: string; customPath: string; probeCalls: string[] }) => Promise<void>,
  extraDeps: { streamFn?: (model: any, context: any, options: any) => any } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "bmc-agent-srv-"));
  const credPath = join(dir, "sub", "credentials.json");
  const customPath = join(dir, "sub", "custom-providers.json");
  const credentials = new FileCredentialStore(credPath);
  const customStore = new CustomProviderStore(customPath);
  const probeCalls: string[] = [];

  const server = createAgentServer({
    config: {
      port: 0,
      token: AUTH_HEADER_TOKEN,
      certFile: "",
      keyFile: "",
      defaultProvider: "zai-coding-cn",
      model: "glm-5.3-flash",
      corsOrigin: "*",
    },
    credentials,
    customStore,
    verifyBmcSession: async (tok) => tok === "valid-session-cookie",
    probeFn: async (providerId) => {
      probeCalls.push(providerId);
      return { ok: true, latencyMs: 12 };
    },
    ...extraDeps,
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl, { credPath, customPath, probeCalls });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
}

test("CORS preflight allows DELETE and /healthz is unauthenticated", () =>
  withServer(async (baseUrl) => {
    const preflight = await fetch(`${baseUrl}/providers/deepseek`, { method: "OPTIONS" });
    assert.equal(preflight.status, 204);
    const allowMethods = preflight.headers.get("access-control-allow-methods") ?? "";
    assert.ok(allowMethods.includes("DELETE"), `expected DELETE in ${allowMethods}`);

    const health = await fetch(`${baseUrl}/healthz`);
    assert.equal(health.status, 200);
    const body = (await health.json()) as any;
    assert.equal(body.ok, true);
    assert.equal(body.provider, "zai-coding-cn");
  }));

test("authentication enforces 401 and accepts Bearer or SESSION cookie", () =>
  withServer(async (baseUrl) => {
    const unauth = await fetch(`${baseUrl}/providers`);
    assert.equal(unauth.status, 401);

    const byCookie = await fetch(`${baseUrl}/providers`, {
      headers: { cookie: "SESSION=valid-session-cookie" },
    });
    assert.equal(byCookie.status, 200);

    const byBearer = await fetch(`${baseUrl}/providers`, {
      headers: { authorization: `Bearer ${AUTH_HEADER_TOKEN}` },
    });
    assert.equal(byBearer.status, 200);
    const data = (await byBearer.json()) as any;
    assert.equal(data.providers.length, 12);
  }));

test("POST/DELETE /providers/:id handles official, custom, validation, and legacy 404 routes", () =>
  withServer(async (baseUrl, { credPath, probeCalls }) => {
    const headers = {
      authorization: `Bearer ${AUTH_HEADER_TOKEN}`,
      "content-type": "application/json",
    };

    // Unknown provider -> 404
    const unknown = await fetch(`${baseUrl}/providers/does-not-exist`, {
      method: "POST",
      headers,
      body: JSON.stringify({ apiKey: "val" }),
    });
    assert.equal(unknown.status, 404);

    // Official missing apiKey -> 400
    const badOfficial = await fetch(`${baseUrl}/providers/deepseek`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(badOfficial.status, 400);

    // Official save + probe + 0600 check
    const saveDs = await fetch(`${baseUrl}/providers/deepseek`, {
      method: "POST",
      headers,
      body: JSON.stringify({ apiKey: "demo-ds-val" }),
    });
    assert.equal(saveDs.status, 200);
    const saveDsBody = (await saveDs.json()) as any;
    assert.equal(saveDsBody.ok, true);
    assert.equal(saveDsBody.smoke.ok, true);
    assert.deepEqual(probeCalls, ["deepseek"]);
    assert.equal(statSync(credPath).mode & 0o777, 0o600);

    // Custom openai-compatible without apiKey & verify:false
    const saveCustom1 = await fetch(`${baseUrl}/providers/openai-compatible`, {
      method: "POST",
      headers,
      body: JSON.stringify({ baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5", verify: false }),
    });
    assert.equal(saveCustom1.status, 200);
    let list = ((await (await fetch(`${baseUrl}/providers`, { headers })).json()) as any).providers;
    let oai = list.find((p: any) => p.id === "openai-compatible");
    assert.equal(oai.configured, true);
    assert.equal(oai.authSource, "none");
    assert.deepEqual(oai.models, ["qwen2.5"]);

    // Add key to custom, then update model with apiKey omitted (must preserve key)
    await fetch(`${baseUrl}/providers/openai-compatible`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        baseUrl: "http://127.0.0.1:11434/v1",
        model: "qwen2.5",
        apiKey: "demo-custom-val",
        verify: false,
      }),
    });
    await fetch(`${baseUrl}/providers/openai-compatible`, {
      method: "POST",
      headers,
      body: JSON.stringify({ baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5-32b", verify: false }),
    });
    list = ((await (await fetch(`${baseUrl}/providers`, { headers })).json()) as any).providers;
    oai = list.find((p: any) => p.id === "openai-compatible");
    assert.equal(oai.authSource, "stored credential");
    assert.deepEqual(oai.models, ["qwen2.5-32b"]);

    // Clear key on custom via apiKey: ""
    await fetch(`${baseUrl}/providers/openai-compatible`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        baseUrl: "http://127.0.0.1:11434/v1",
        model: "qwen2.5-32b",
        apiKey: "",
        verify: false,
      }),
    });
    list = ((await (await fetch(`${baseUrl}/providers`, { headers })).json()) as any).providers;
    oai = list.find((p: any) => p.id === "openai-compatible");
    assert.equal(oai.authSource, "none");

    // DELETE custom provider
    const delCustom = await fetch(`${baseUrl}/providers/openai-compatible`, { method: "DELETE", headers });
    assert.equal(delCustom.status, 200);
    list = ((await (await fetch(`${baseUrl}/providers`, { headers })).json()) as any).providers;
    oai = list.find((p: any) => p.id === "openai-compatible");
    assert.equal(oai.configured, false);
    assert.deepEqual(oai.models, []);

    // Legacy removed routes must all return 404
    for (const [method, path] of [
      ["POST", "/provider/zhipu"],
      ["GET", "/provider/status"],
      ["GET", "/models"],
      ["POST", "/auth/copilot/start"],
      ["GET", "/auth/copilot/state"],
      ["POST", "/auth/copilot/logout"],
    ] as const) {
      const r = await fetch(`${baseUrl}${path}`, { method, headers });
      assert.equal(r.status, 404, `expected 404 for ${method} ${path}, got ${r.status}`);
    }
  }));

test("POST /chat surfaces LLM stopReason=error (e.g. 429 rate limit) as SSE error event", () =>
  withServer(
    async (baseUrl) => {
      const r = await fetch(`${baseUrl}/chat`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${AUTH_HEADER_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ message: "hi", provider: "zai-coding-cn" }),
      });
      assert.equal(r.status, 200);
      const sse = await r.text();
      assert.ok(sse.includes("event: error\n"), `expected SSE error event, got:\n${sse}`);
      assert.ok(sse.includes("429 1308 rate limit"), `expected rate limit message in SSE, got:\n${sse}`);
      assert.ok(sse.includes('event: done\ndata: {"ok":false}'), `expected done ok=false, got:\n${sse}`);
    },
    {
      streamFn: (model) => {
        const s = createAssistantMessageEventStream();
        queueMicrotask(() => {
          const errMsg: any = {
            role: "assistant",
            stopReason: "error",
            errorMessage: "429 1308 rate limit",
            content: [],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            timestamp: Date.now(),
          };
          s.push({ type: "error", reason: "error", error: errMsg });
          s.end();
        });
        return s;
      },
    },
  ));
