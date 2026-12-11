import { loadConfig } from "./config.js";
import { FileCredentialStore, credentialStorePath } from "./credential-file-store.js";
import { CustomProviderStore, customProviderStorePath } from "./custom-provider-store.js";
import { createAgentServer } from "./server.js";

function main() {
  const config = loadConfig();
  const credentials = new FileCredentialStore(credentialStorePath());
  const customStore = new CustomProviderStore(customProviderStorePath());

  // 启动阶段不强制 buildModel，允许服务先起再通过 WebUI 配置默认或自定义 Provider
  const server = createAgentServer({ config, credentials, customStore });
  const scheme = config.certFile && config.keyFile ? "https" : "http";

  server.listen(config.port, "0.0.0.0", () => {
    console.log(
      `[bmc-agent] listening on ${scheme}://0.0.0.0:${config.port} (defaultProvider=${config.defaultProvider}, model=${config.model})`,
    );
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main();
