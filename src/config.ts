/**
 * 配置与路径解析
 *
 * 数据目录：~/.llm-gateway/
 *   ├── config.json        服务配置（端口、启用的插件、插件目录）
 *   ├── models.json        模型列表缓存
 *   ├── adapters/          外部协议 adapter 插件（*.js / *.mjs）
 *   └── providers/         外部 provider 插件（*.js / *.mjs）
 *
 * 核心不内置任何 provider：openai / anthropic / 本地模型等均通过插件引入。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface ProxyConfig {
  host: string;
  port: number;
  /** 启用的协议 adapter 插件 id（内置 + 外部） */
  adapters: {
    enabled: string[];
    dirs: string[];
  };
  /** 启用的 provider 插件 id（全部来自外部插件，核心不内置） */
  providers: {
    enabled: string[];
    dirs: string[];
  };
}

export const DEFAULT_CONFIG: ProxyConfig = {
  host: "127.0.0.1",
  port: 3456,
  adapters: {
    enabled: ["openai-chat", "openai-responses", "anthropic-messages"],
    dirs: [],
  },
  providers: {
    enabled: [],
    dirs: [],
  },
};

export function getDataDir(): string {
  const dir = path.join(os.homedir(), ".llm-gateway");
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    /* 后续读写会各自报错 */
  }
  return dir;
}

export function getConfigFile(): string {
  return path.join(getDataDir(), "config.json");
}
export function getModelsFile(): string {
  return path.join(getDataDir(), "models.json");
}
export function getAdaptersDir(): string {
  return path.join(getDataDir(), "adapters");
}
export function getProvidersDir(): string {
  return path.join(getDataDir(), "providers");
}

function expandHome(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

/** 读取配置（缺失字段用默认值补齐；环境变量可覆盖 host/port） */
export function loadConfig(): ProxyConfig {
  let raw: any = {};
  try {
    const file = getConfigFile();
    if (fs.existsSync(file)) {
      raw = JSON.parse(fs.readFileSync(file, "utf8"));
    }
  } catch {
    raw = {};
  }
  return {
    host: process.env.LLM_GATEWAY_HOST || raw.host || DEFAULT_CONFIG.host,
    port: Number(process.env.LLM_GATEWAY_PORT || raw.port || DEFAULT_CONFIG.port),
    adapters: {
      enabled: Array.isArray(raw.adapters?.enabled)
        ? raw.adapters.enabled
        : DEFAULT_CONFIG.adapters.enabled,
      dirs: Array.isArray(raw.adapters?.dirs) && raw.adapters.dirs.length > 0
        ? raw.adapters.dirs.map(expandHome)
        : [getAdaptersDir()],
    },
    providers: {
      enabled: Array.isArray(raw.providers?.enabled)
        ? raw.providers.enabled
        : DEFAULT_CONFIG.providers.enabled,
      dirs: Array.isArray(raw.providers?.dirs) && raw.providers.dirs.length > 0
        ? raw.providers.dirs.map(expandHome)
        : [getProvidersDir()],
    },
  };
}

export function saveConfig(cfg: ProxyConfig): void {
  fs.writeFileSync(getConfigFile(), JSON.stringify(cfg, null, 2), { mode: 0o600 });
}
