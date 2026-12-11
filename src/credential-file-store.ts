import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { AuthOperationOptions, Credential, CredentialInfo } from "@earendil-works/pi-ai";

/**
 * 文件版 CredentialStore（0600 JSON：{ [providerId]: Credential }）。
 * 写文件前自动确保父目录存在，按 providerId 串行化并发写入。
 */
export class FileCredentialStore {
  private cache: Map<string, Credential> | null = null;
  private chains = new Map<string, Promise<Credential | undefined>>();

  constructor(readonly path: string) {}

  private load(): Map<string, Credential> {
    if (this.cache) return this.cache;
    const map = new Map<string, Credential>();
    if (existsSync(this.path)) {
      try {
        const raw = JSON.parse(readFileSync(this.path, "utf8")) as Record<string, Credential>;
        for (const [k, v] of Object.entries(raw)) map.set(k, v);
      } catch {
        // 损坏文件视同空库，下次写入重建
      }
    }
    this.cache = map;
    return map;
  }

  private save(map: Map<string, Credential>) {
    mkdirSync(dirname(this.path), { recursive: true });
    const obj = Object.fromEntries(map);
    writeFileSync(this.path, JSON.stringify(obj, null, 2), { mode: 0o600 });
  }

  private enqueue(providerId: string, task: () => Promise<Credential | undefined>) {
    const prev = this.chains.get(providerId) ?? Promise.resolve();
    const next = prev.then(task, task);
    this.chains.set(providerId, next);
    return next;
  }

  read(providerId: string, _options?: AuthOperationOptions): Promise<Credential | undefined> {
    return Promise.resolve(this.load().get(providerId));
  }

  list(_options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
    return Promise.resolve(
      [...this.load().entries()].map(([providerId, credential]) => ({ providerId, type: credential.type })),
    );
  }

  modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    _options?: AuthOperationOptions,
  ): Promise<Credential | undefined> {
    return this.enqueue(providerId, async () => {
      const map = this.load();
      const next = await fn(map.get(providerId));
      if (next) map.set(providerId, next);
      else map.delete(providerId);
      this.save(map);
      return next;
    });
  }

  delete(providerId: string, _options?: AuthOperationOptions): Promise<void> {
    return this.enqueue(providerId, async () => {
      const map = this.load();
      map.delete(providerId);
      this.save(map);
      return undefined;
    }).then(() => undefined);
  }
}

export function credentialStorePath(): string {
  return process.env.BMC_AGENT_CREDENTIALS ?? "/var/lib/bmc-agent/credentials.json";
}
