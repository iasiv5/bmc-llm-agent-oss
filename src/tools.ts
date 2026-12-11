import { exec } from "node:child_process";
import { promises as fs } from "node:fs";
import { Type } from "@earendil-works/pi-ai";

/**
 * BMC 端侧工具契约：run() 返回纯文本结果给模型。
 */
export interface BmcTool {
  name: string;
  description: string;
  schema: object;
  run(args: Record<string, unknown>): Promise<string>;
}

const COMMAND_TIMEOUT_MS = 30_000;
const OUTPUT_TRUNCATE = 8 * 1024;
const READ_MAX_BYTES = 64 * 1024;

function execCommand(command: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    exec(command, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const parts: string[] = [];
      if (stdout) parts.push(String(stdout));
      if (stderr) parts.push(`[stderr] ${String(stderr)}`);
      let out = parts.join("\n").trim();
      if (out.length > OUTPUT_TRUNCATE) {
        out = out.slice(0, OUTPUT_TRUNCATE) + `\n...[truncated ${out.length}B total]`;
      }
      if (err) {
        const code = (err as NodeJS.ErrnoException & { killed?: boolean }).killed ? "TIMEOUT" : `exit=${err.code}`;
        resolve(`${out}${out ? "\n" : ""}[error ${code}] ${err.message.split("\n")[0]}`);
      } else {
        resolve(out || "(no output)");
      }
    });
  });
}

const runCommand: BmcTool = {
  name: "run_command",
  description: "在 BMC 上执行 shell 命令（30 秒超时，输出超 8KB 截断）。返回 stdout/stderr 与退出信息。",
  schema: Type.Object({
    command: Type.String({ description: "要执行的 shell 命令，如 'systemctl status bmcweb' 或 'journalctl -n 50'" }),
  }),
  run: (args) => execCommand(String(args.command), COMMAND_TIMEOUT_MS),
};

const readFile: BmcTool = {
  name: "read_file",
  description: "读取 BMC 上的文本文件，最大 64KB，超出截断。",
  schema: Type.Object({
    path: Type.String({ description: "绝对路径，如 /var/log/messages" }),
  }),
  run: async (args) => {
    const fh = await fs.open(String(args.path), "r");
    try {
      const buf = Buffer.alloc(READ_MAX_BYTES);
      const { bytesRead } = await fh.read(buf, 0, READ_MAX_BYTES, 0);
      if (bytesRead === 0) return "(empty file)";
      let out = buf.toString("utf8", 0, bytesRead);
      if (bytesRead === READ_MAX_BYTES) out += `\n...[truncated at ${READ_MAX_BYTES}B]`;
      return out;
    } finally {
      await fh.close();
    }
  },
};

const writeFile: BmcTool = {
  name: "write_file",
  description: "把文本内容写入 BMC 上的文件（覆盖式），返回写入字节数。仅建议用于 /tmp 与 /var。",
  schema: Type.Object({
    path: Type.String({ description: "绝对路径" }),
    content: Type.String({ description: "要写入的完整文本内容" }),
  }),
  run: async (args) => {
    const content = String(args.content ?? "");
    await fs.writeFile(String(args.path), content, "utf8");
    return `written ${Buffer.byteLength(content, "utf8")} bytes to ${args.path}`;
  },
};

const readJournal: BmcTool = {
  name: "read_journal",
  description: "读取 systemd journal 最近日志，可按 unit 过滤，返回纯文本。",
  schema: Type.Object({
    lines: Type.Optional(Type.Number({ description: "行数，默认 100" })),
    unit: Type.Optional(Type.String({ description: "systemd unit 名，如 bmcweb 或 phosphor-fan-control" })),
  }),
  run: async (args) => {
    const lines = Number(args.lines ?? 100);
    const unit = args.unit ? `-u ${String(args.unit)}` : "";
    return execCommand(`journalctl -n ${lines} --no-pager ${unit}`, COMMAND_TIMEOUT_MS);
  },
};

export const bmcTools: BmcTool[] = [runCommand, readFile, writeFile, readJournal];

/** pi-agent-core AgentTool 适配 */
export function toAgentTool(t: BmcTool): any {
  return {
    name: t.name,
    label: t.name,
    description: t.description,
    parameters: t.schema,
    execute: async (_toolCallId: string, params: Record<string, unknown>) => {
      const text = await t.run(params ?? {});
      return { content: [{ type: "text" as const, text }], details: undefined };
    },
  };
}
