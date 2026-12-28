/**
 * Claude Code harness 适配器
 *
 * 配置文件：~/.claude/settings.json（env 字段）
 * 写入：
 *   ANTHROPIC_BASE_URL   = http://127.0.0.1:3456   （CC 自己拼 /v1/messages）
 *   ANTHROPIC_AUTH_TOKEN = llm-gateway
 *   ANTHROPIC_MODEL / ANTHROPIC_DEFAULT_OPUS_MODEL / SONNET / HAIKU
 *
 * Claude Code 只支持 Anthropic Messages 协议，无协议选择。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BackupEntry, HarnessAdapter, HarnessApplyOptions, HarnessDetectResult } from "./types.ts";
import { clearBackups, deleteAtPath, getAtPath, getBackups, setAtPath, setBackups } from "./state.ts";

const ENV_KEYS = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL_NAME",
  "ANTHROPIC_DEFAULT_SONNET_MODEL_NAME",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME",
  "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY",
  "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
];

function settingsFile(): string {
  return path.join(os.homedir(), ".claude", "settings.json");
}

function readJson(file: string): any {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, "utf8");
  if (!text.trim()) return {};
  return JSON.parse(text);
}

function writeJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
}

export const claudeCodeHarness: HarnessAdapter = {
  id: "claude-code",
  displayName: "Claude Code",
  protocols: ["anthropic-messages"],

  detect(): HarnessDetectResult {
    const dir = path.join(os.homedir(), ".claude");
    const installed = fs.existsSync(dir);
    return { installed, configPath: settingsFile() };
  },

  isProxied(): boolean {
    try {
      const data = readJson(settingsFile());
      return data?.env?.ANTHROPIC_BASE_URL?.includes("127.0.0.1") ||
        data?.env?.ANTHROPIC_BASE_URL?.includes("localhost") ||
        data?.env?.ANTHROPIC_AUTH_TOKEN === "llm-gateway";
    } catch {
      return false;
    }
  },

  apply(opts: HarnessApplyOptions): void {
    const file = settingsFile();
    const data = readJson(file);

    // 备份原值（首次全量；后续只补新增的 key，不覆盖已有备份）
    const existing = getBackups("claude-code");
    const backedUp = new Set(existing.map((b) => b.path.join(".")));
    const missing: BackupEntry[] = [];
    for (const key of ENV_KEYS) {
      const p = ["env", key];
      if (backedUp.has(p.join("."))) continue;
      const { value, existed } = getAtPath(data, p);
      missing.push({ file, path: p, original: value, existed });
    }
    if (missing.length > 0) setBackups("claude-code", [...existing, ...missing]);

    // 选模型：优先第一个模型作为默认，其余按 opus/sonnet/haiku 分配
    const ids = opts.models.map((m) => m.id);
    const pick = (i: number) => ids[i] ?? ids[0] ?? "";

    setAtPath(data, ["env", "ANTHROPIC_BASE_URL"], opts.baseUrl);
    setAtPath(data, ["env", "ANTHROPIC_AUTH_TOKEN"], "llm-gateway");
    // 开启网关模型发现（/model 选择器才能列出 gateway 的模型）
    setAtPath(data, ["env", "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY"], "1");
    // 自动压缩窗口低于 100k 会触发 Claude Code 警告，修正为 100000
    const compactRaw = data?.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
    if (compactRaw !== undefined) {
      const n = Number(String(compactRaw).replace(/k$/i, "000"));
      if (Number.isFinite(n) && n > 0 && n < 100000) {
        setAtPath(data, ["env", "CLAUDE_CODE_AUTO_COMPACT_WINDOW"], "100000");
      }
    }
    setAtPath(data, ["env", "ANTHROPIC_MODEL"], pick(0));
    setAtPath(data, ["env", "ANTHROPIC_DEFAULT_OPUS_MODEL"], pick(0));
    setAtPath(data, ["env", "ANTHROPIC_DEFAULT_SONNET_MODEL"], pick(1));
    setAtPath(data, ["env", "ANTHROPIC_DEFAULT_HAIKU_MODEL"], pick(2));
    setAtPath(data, ["env", "ANTHROPIC_DEFAULT_OPUS_MODEL_NAME"], pick(0));
    setAtPath(data, ["env", "ANTHROPIC_DEFAULT_SONNET_MODEL_NAME"], pick(1));
    setAtPath(data, ["env", "ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME"], pick(2));
    writeJson(file, data);
  },

  restore(): void {
    const file = settingsFile();
    const backups = getBackups("claude-code");
    if (backups.length === 0) return;
    let data: any = {};
    try {
      data = readJson(file);
    } catch {
      data = {};
    }
    for (const b of backups) {
      if (b.existed) setAtPath(data, b.path, b.original);
      else deleteAtPath(data, b.path);
    }
    writeJson(file, data);
    clearBackups("claude-code");
  },
};
