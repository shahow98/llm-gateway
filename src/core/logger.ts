/**
 * 日志与错误转储
 *
 * 日志文件：~/.llm-gateway/logs/gateway-YYYY-MM-DD.log（按天切分）
 * 错误转储：~/.llm-gateway/logs/errors/error-<timestamp>-<rand>.json
 *
 * 配置项（config.json）：
 *   logging.level          debug | info | warn | error（默认 info）
 *   logging.retentionDays  日志保留天数，0 表示永久保留（默认 7）
 */

import fs from "node:fs";
import path from "node:path";
import { format } from "node:util";
import { getLogsDir, type LogLevel, type ProxyConfig } from "../config.ts";

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

interface LoggerState {
  level: LogLevel;
  retentionDays: number;
  fileEnabled: boolean;
  consoleEnabled: boolean;
  dir: string;
}

const state: LoggerState = {
  level: "info",
  retentionDays: 7,
  fileEnabled: false,
  consoleEnabled: true,
  dir: "",
};

let cleanupTimer: NodeJS.Timeout | null = null;
let consolePatched = false;

function dateStamp(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** 当前日志目录（未配置时使用默认数据目录） */
export function getLogDir(): string {
  return state.dir || getLogsDir();
}

/** 当天日志文件路径 */
export function getDailyLogFile(date = new Date()): string {
  return path.join(getLogDir(), `gateway-${dateStamp(date)}.log`);
}

export function configureLogger(opts: Partial<LoggerState>): void {
  if (opts.level) state.level = opts.level;
  if (typeof opts.retentionDays === "number") state.retentionDays = opts.retentionDays;
  if (typeof opts.fileEnabled === "boolean") state.fileEnabled = opts.fileEnabled;
  if (typeof opts.consoleEnabled === "boolean") state.consoleEnabled = opts.consoleEnabled;
  if (typeof opts.dir === "string") state.dir = opts.dir;
}

/** 测试用：恢复默认状态 */
export function resetLogger(): void {
  state.level = "info";
  state.retentionDays = 7;
  state.fileEnabled = false;
  state.consoleEnabled = true;
  state.dir = "";
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
  }
}

function appendLine(line: string): void {
  if (!state.fileEnabled) return;
  try {
    const dir = getLogDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(getDailyLogFile(), line + "\n");
  } catch {
    /* 日志写入失败不阻塞主流程 */
  }
}

export function log(level: LogLevel, message: string): void {
  if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[state.level]) return;
  const line = `[${new Date().toISOString()}] [${level.toUpperCase()}] ${message}`;
  if (state.consoleEnabled) {
    const stream = level === "warn" || level === "error" ? process.stderr : process.stdout;
    try {
      stream.write(line + "\n");
    } catch {
      /* ignore */
    }
  }
  appendLine(line);
}

export const logger = {
  debug: (message: string) => log("debug", message),
  info: (message: string) => log("info", message),
  warn: (message: string) => log("warn", message),
  error: (message: string) => log("error", message),
};

function formatArgs(args: unknown[]): string {
  return format(...args);
}

/** 把 console.* 桥接到 logger（daemon 模式下避免 stdout 与文件重复写入） */
export function installConsoleBridge(): void {
  if (consolePatched) return;
  consolePatched = true;
  console.log = (...args: unknown[]) => logger.info(formatArgs(args));
  console.info = (...args: unknown[]) => logger.info(formatArgs(args));
  console.debug = (...args: unknown[]) => logger.debug(formatArgs(args));
  console.warn = (...args: unknown[]) => logger.warn(formatArgs(args));
  console.error = (...args: unknown[]) => logger.error(formatArgs(args));
}

/** 按保留天数清理旧日志与错误转储 */
export function cleanupOldLogs(
  retentionDays = state.retentionDays,
  dir = getLogDir(),
): string[] {
  const removed: string[] = [];
  if (!retentionDays || retentionDays <= 0) return removed;
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  const sweep = (d: string, match: (name: string) => boolean) => {
    try {
      if (!fs.existsSync(d)) return;
      for (const name of fs.readdirSync(d)) {
        if (!match(name)) continue;
        const file = path.join(d, name);
        try {
          const st = fs.statSync(file);
          if (st.isFile() && st.mtimeMs < cutoff) {
            fs.unlinkSync(file);
            removed.push(file);
          }
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  };
  sweep(dir, (n) => /^gateway-\d{4}-\d{2}-\d{2}\.log$/.test(n));
  sweep(path.join(dir, "errors"), (n) => n.startsWith("error-") && n.endsWith(".json"));
  return removed;
}

/** 初始化日志（serve 启动时调用） */
export function initLogging(cfg: ProxyConfig, opts: { file?: boolean } = {}): void {
  configureLogger({
    level: cfg.logging.level,
    retentionDays: cfg.logging.retentionDays,
    fileEnabled: opts.file ?? false,
    consoleEnabled: process.env.LLM_GATEWAY_DAEMON !== "1",
    dir: getLogsDir(),
  });
  if (state.fileEnabled) {
    installConsoleBridge();
    cleanupOldLogs();
    if (!cleanupTimer) {
      cleanupTimer = setInterval(() => cleanupOldLogs(), 6 * 60 * 60 * 1000);
      cleanupTimer.unref?.();
    }
  }
}

export interface ErrorDumpInput {
  method: string;
  path: string;
  /** 请求来源 harness（路径带 /{harness} 前缀时记录） */
  harness?: string;
  model?: string;
  provider?: string;
  modelId?: string;
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  error: unknown;
  partialResponse?: string;
}

const SENSITIVE_HEADER = /authorization|api[-_]?key|cookie|token|secret/i;

function redactHeaders(headers?: Record<string, string>): Record<string, string> | undefined {
  if (!headers) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = SENSITIVE_HEADER.test(k) ? "[REDACTED]" : v;
  }
  return out;
}

function serializeError(err: unknown): unknown {
  if (err instanceof Error) {
    return {
      name: err.name,
      message: err.message,
      stack: err.stack,
      ...(err.cause !== undefined ? { cause: serializeError(err.cause) } : {}),
    };
  }
  if (typeof err === "object" && err !== null) {
    try {
      return JSON.parse(JSON.stringify(err));
    } catch {
      return { message: String(err) };
    }
  }
  return { message: String(err) };
}

/**
 * 记录一次失败请求的完整调用信息（请求体、头、错误堆栈等）。
 * 返回转储文件路径；未启用文件日志或写入失败时返回 null。
 */
export function writeErrorDump(input: ErrorDumpInput): string | null {
  if (!state.fileEnabled) return null;
  try {
    const dir = path.join(getLogDir(), "errors");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const now = new Date();
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    const rand = Math.random().toString(36).slice(2, 8);
    const file = path.join(dir, `error-${stamp}-${rand}.json`);
    const payload = {
      timestamp: now.toISOString(),
      method: input.method,
      path: input.path,
      ...(input.harness ? { harness: input.harness } : {}),
      model: input.model,
      provider: input.provider,
      modelId: input.modelId,
      status: input.status,
      headers: redactHeaders(input.headers),
      body: input.body,
      error: serializeError(input.error),
      ...(input.partialResponse !== undefined ? { partialResponse: input.partialResponse } : {}),
    };
    fs.writeFileSync(file, JSON.stringify(payload, null, 2), { mode: 0o600 });
    return file;
  } catch {
    return null;
  }
}
