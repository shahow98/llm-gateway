/**
 * 后台运行（daemon）管理
 *
 * 文件：
 *   ~/.llm-gateway/gateway.pid   运行信息 { pid, host, port, startedAt }
 *   ~/.llm-gateway/gateway.log   后台进程 stdout/stderr
 *
 * 命令：
 *   start    后台启动（detached，日志写 gateway.log）
 *   stop     停止后台进程
 *   restart  重启
 *   status   查看运行状态（pid / 端口 / 健康检查 / 已加载插件）
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getDataDir } from "./config.ts";
import { getDailyLogFile } from "./core/logger.ts";

export interface PidInfo {
  pid: number;
  host: string;
  port: number;
  startedAt: string;
}

export function getPidFile(): string {
  return path.join(getDataDir(), "gateway.pid");
}

export function getLogFile(): string {
  return getDailyLogFile();
}

export function readPidInfo(): PidInfo | null {
  try {
    const file = getPidFile();
    if (!fs.existsSync(file)) return null;
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (typeof raw?.pid !== "number") return null;
    return raw as PidInfo;
  } catch {
    return null;
  }
}

export function writePidInfo(info: PidInfo): void {
  fs.writeFileSync(getPidFile(), JSON.stringify(info, null, 2), { mode: 0o600 });
}

export function removePidFile(): void {
  try {
    fs.unlinkSync(getPidFile());
  } catch {
    /* ignore */
  }
}

/** 进程是否存活 */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    // EPERM 表示进程存在但无权限
    return e?.code === "EPERM";
  }
}

/** 健康检查：GET /health */
export async function checkHealth(host: string, port: number, timeoutMs = 1500): Promise<any | null> {
  const url = `http://${host}:${port}/health`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** 当前 CLI 入口脚本路径（用于 spawn 子进程） */
function cliEntry(): string {
  const entry = process.argv[1];
  if (!entry) throw new Error("Cannot determine CLI entry path");
  return path.resolve(entry);
}

export interface StartOptions {
  host: string;
  port: number;
  /** 额外传给 serve 的参数 */
  extraArgs?: string[];
}

export interface StartResult {
  ok: boolean;
  pid?: number;
  alreadyRunning?: boolean;
  error?: string;
}

/** 后台启动服务；等待健康检查通过后返回 */
export async function startDaemon(opts: StartOptions): Promise<StartResult> {
  const existing = readPidInfo();
  if (existing && isAlive(existing.pid)) {
    const health = await checkHealth(existing.host, existing.port);
    if (health) {
      return { ok: true, pid: existing.pid, alreadyRunning: true };
    }
    // pid 存活但健康检查失败：可能正在启动或已僵死，继续尝试新启动会端口冲突
    return { ok: false, error: `Process ${existing.pid} is alive but not responding on ${existing.host}:${existing.port}` };
  }
  // 清理陈旧 pid 文件
  if (existing) removePidFile();

  const logFile = getLogFile();
  fs.mkdirSync(path.dirname(logFile), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(logFile, "a");
  const args = [cliEntry(), "serve", "--no-init", "--host", opts.host, "--port", String(opts.port), ...(opts.extraArgs ?? [])];
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: ["ignore", fd, fd],
    windowsHide: true,
    env: { ...process.env, LLM_GATEWAY_DAEMON: "1" },
  });
  child.unref();
  fs.closeSync(fd);

  const pid = child.pid;
  if (!pid) return { ok: false, error: "Failed to spawn background process" };

  // 轮询健康检查（最多 ~10s）
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) {
      return { ok: false, error: `Background process exited early. See log: ${logFile}` };
    }
    const health = await checkHealth(opts.host, opts.port, 800);
    if (health) {
      writePidInfo({ pid, host: opts.host, port: opts.port, startedAt: new Date().toISOString() });
      return { ok: true, pid };
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  // 超时：杀掉子进程
  try {
    process.kill(pid);
  } catch {
    /* ignore */
  }
  return { ok: false, error: `Timed out waiting for server to start. See log: ${logFile}` };
}

export interface StopResult {
  ok: boolean;
  stopped?: boolean;
  pid?: number;
  error?: string;
}

/** 停止后台服务 */
export async function stopDaemon(): Promise<StopResult> {
  const info = readPidInfo();
  if (!info) return { ok: true, stopped: false };
  if (!isAlive(info.pid)) {
    removePidFile();
    return { ok: true, stopped: false, pid: info.pid };
  }
  try {
    process.kill(info.pid, "SIGTERM");
  } catch (e: any) {
    if (e?.code !== "ESRCH") {
      return { ok: false, error: e?.message ?? String(e) };
    }
  }
  // 等待退出（最多 5s）
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (!isAlive(info.pid)) {
      removePidFile();
      return { ok: true, stopped: true, pid: info.pid };
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  // 强制杀
  try {
    process.kill(info.pid, "SIGKILL");
  } catch {
    /* ignore */
  }
  await new Promise((r) => setTimeout(r, 300));
  removePidFile();
  return { ok: true, stopped: true, pid: info.pid };
}

export interface StatusResult {
  running: boolean;
  pid?: number;
  host?: string;
  port?: number;
  startedAt?: string;
  health?: any;
  logFile: string;
}

/** 查询运行状态 */
export async function getStatus(): Promise<StatusResult> {
  const info = readPidInfo();
  const logFile = getLogFile();
  if (!info) return { running: false, logFile };
  if (!isAlive(info.pid)) {
    removePidFile();
    return { running: false, logFile };
  }
  const health = await checkHealth(info.host, info.port);
  return {
    running: true,
    pid: info.pid,
    host: info.host,
    port: info.port,
    startedAt: info.startedAt,
    health: health ?? undefined,
    logFile,
  };
}
