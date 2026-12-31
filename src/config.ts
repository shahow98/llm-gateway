/**
 * 配置与路径解析
 *
 * 数据目录：~/.llm-gateway/
 *   ├── config.json          服务配置（端口、启用的插件、harness 代理）
 *   ├── harness-state.json   harness 代理状态 + 原配置备份（关闭时还原）
 *   ├── models.json          模型列表缓存
 *   ├── adapters/            外部协议 adapter 插件（*.js / *.mjs）
 *   └── providers/           外部 provider 插件（*.js / *.mjs）
 *
 * 核心不内置任何 provider：openai / anthropic / 本地模型等均通过插件引入。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** 当前配置结构版本；升级涉及配置变更时递增，触发 init 引导 */
export const CONFIG_VERSION = 2;

export interface HarnessConfig {
  enabled: boolean;
  /** 协议（pi/dsh 可选；claude-code 固定 anthropic-messages） */
  protocol?: string;
  /** dsh 的 profile 名（desktop/web/headless...） */
  profile?: string;
  /**
   * 模型映射（可选，用户自定义）。
   * claude-code: { default, opus, sonnet, haiku } → 写入 ANTHROPIC_MODEL / ANTHROPIC_DEFAULT_*_MODEL
   * pi / dsh: { default } → 默认模型
   * 未配置的槽位按模型列表顺序自动分配。
   */
  models?: Record<string, string>;
  /** 默认 thinking 级别（pi / dsh） */
  defaultThinking?: string;
}

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LoggingConfig {
  /** 日志等级：debug | info | warn | error */
  level: LogLevel;
  /** 日志保留天数；0 表示永久保留 */
  retentionDays: number;
}

export interface ProxyConfig {
  configVersion: number;
  host: string;
  port: number;
  /** CLI 语言：en（默认）| zh */
  language: "en" | "zh";
  /** 日志配置 */
  logging: LoggingConfig;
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
  /** harness 代理开关（key = harness id） */
  harnesses: Record<string, HarnessConfig>;
  /** 模型别名：alias id → 真实模型 id（如 claude-glm-5-3 → srdcloud/GLM-5.3-TokenPlan） */
  aliases: Record<string, string>;
}

export const DEFAULT_CONFIG: ProxyConfig = {
  configVersion: CONFIG_VERSION,
  host: "127.0.0.1",
  port: 3456,
  language: "en",
  logging: {
    level: "info",
    retentionDays: 7,
  },
  adapters: {
    enabled: ["openai-chat", "openai-responses", "anthropic-messages"],
    dirs: [],
  },
  providers: {
    enabled: [],
    dirs: [],
  },
  harnesses: {},
  aliases: {},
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
export function getHarnessStateFile(): string {
  return path.join(getDataDir(), "harness-state.json");
}
export function getAdaptersDir(): string {
  return path.join(getDataDir(), "adapters");
}
export function getProvidersDir(): string {
  return path.join(getDataDir(), "providers");
}
export function getLogsDir(): string {
  return path.join(getDataDir(), "logs");
}
export function getErrorDumpsDir(): string {
  return path.join(getLogsDir(), "errors");
}

/** 当前 gateway 版本号（读取 package.json） */
export function getVersion(): string {
  try {
    const pkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    return typeof pkg.version === "string" ? pkg.version : "unknown";
  } catch {
    return "unknown";
  }
}

export function expandHome(p: string): string {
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
  const harnesses: Record<string, HarnessConfig> = {};
  if (raw.harnesses && typeof raw.harnesses === "object") {
    for (const [id, v] of Object.entries<any>(raw.harnesses)) {
      if (!v || typeof v !== "object") continue;
      harnesses[id] = {
        enabled: Boolean(v.enabled),
        ...(typeof v.protocol === "string" ? { protocol: v.protocol } : {}),
        ...(typeof v.profile === "string" ? { profile: v.profile } : {}),
        ...(typeof v.defaultThinking === "string" ? { defaultThinking: v.defaultThinking } : {}),
        ...(v.models && typeof v.models === "object"
          ? {
              models: Object.fromEntries(
                Object.entries<any>(v.models).filter(([, x]) => typeof x === "string"),
              ),
            }
          : {}),
      };
    }
  }
  const rawLevel = raw.logging?.level;
  const level: LogLevel =
    rawLevel === "debug" || rawLevel === "info" || rawLevel === "warn" || rawLevel === "error"
      ? rawLevel
      : DEFAULT_CONFIG.logging.level;
  const rawRetention = Number(raw.logging?.retentionDays);
  const retentionDays =
    Number.isFinite(rawRetention) && rawRetention >= 0
      ? Math.floor(rawRetention)
      : DEFAULT_CONFIG.logging.retentionDays;
  return {
    configVersion: Number(raw.configVersion) || 1,
    host: process.env.LLM_GATEWAY_HOST || raw.host || DEFAULT_CONFIG.host,
    port: Number(process.env.LLM_GATEWAY_PORT || raw.port || DEFAULT_CONFIG.port),
    language: raw.language === "zh" ? "zh" : "en",
    logging: { level, retentionDays },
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
    harnesses,
    aliases:
      raw.aliases && typeof raw.aliases === "object"
        ? Object.fromEntries(
            Object.entries<any>(raw.aliases).filter(([, v]) => typeof v === "string"),
          )
        : {},
  };
}

export function saveConfig(cfg: ProxyConfig): void {
  fs.writeFileSync(getConfigFile(), JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

/** 是否需要运行 init 引导（首次启动或配置版本升级） */
export function needsInit(cfg: ProxyConfig): boolean {
  return !fs.existsSync(getConfigFile()) || cfg.configVersion < CONFIG_VERSION;
}

/**
 * 确保插件目录存在（即使为空），并复制示例插件（不启用）。
 * 返回新建的目录和复制的示例文件列表。
 */
export function ensurePluginDirs(): { dirs: string[]; examples: string[] } {
  const dirs: string[] = [];
  const examples: string[] = [];
  for (const dir of [getAdaptersDir(), getProvidersDir()]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      dirs.push(dir);
    }
  }
  // 示例插件：从包内 examples/ 复制（若目标不存在）
  const pkgRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
  const pairs: Array<[string, string]> = [
    [path.join(pkgRoot, "examples", "providers", "echo.mjs"), path.join(getProvidersDir(), "echo.mjs")],
    [path.join(pkgRoot, "examples", "adapters", "simple.mjs"), path.join(getAdaptersDir(), "simple.mjs")],
  ];
  for (const [src, dst] of pairs) {
    try {
      if (fs.existsSync(src) && !fs.existsSync(dst)) {
        fs.copyFileSync(src, dst);
        examples.push(dst);
      }
    } catch {
      /* 复制失败不阻塞 */
    }
  }
  return { dirs, examples };
}
