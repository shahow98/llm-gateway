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
import { harnessBaseUrl } from "./url.ts";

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
  "CLAUDE_CODE_MAX_CONTEXT_TOKENS",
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
  modelSlots: ["default", "opus", "sonnet", "haiku"],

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

    // 选模型：用户自定义映射优先（config.harnesses["claude-code"].models），
    // 未配置的槽位按模型列表顺序自动分配。
    // 若自定义的模型 id 已不存在（provider 模型变更），回退到自动分配并提示。
    const ids = opts.models.map((m) => m.id);
    const auto = (i: number) => ids[i] ?? ids[0] ?? "";
    const overrides = opts.modelOverrides ?? {};
    const resolve = (slot: string, i: number): string => {
      const custom = overrides[slot];
      if (custom) {
        if (ids.includes(custom)) return custom;
        console.warn(
          `[claude-code] configured model "${custom}" for ${slot} not found in current model list; falling back to auto (${auto(i)})`,
        );
      }
      return auto(i);
    };
    const defaultModel = resolve("default", 0);
    const opusModel = resolve("opus", 0);
    const sonnetModel = resolve("sonnet", 1);
    const haikuModel = resolve("haiku", 2);

    // 带 /claude-code 前缀，便于网关日志区分请求来源
    setAtPath(data, ["env", "ANTHROPIC_BASE_URL"], harnessBaseUrl(opts.baseUrl, "claude-code"));
    setAtPath(data, ["env", "ANTHROPIC_AUTH_TOKEN"], "llm-gateway");
    // 开启网关模型发现（/model 选择器才能列出 gateway 的模型）
    setAtPath(data, ["env", "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY"], "1");
    // 上下文窗口：Claude Code 不认识 gateway 的模型 id，默认按 200k 估算。
    // 用默认模型的真实 contextWindow 覆盖（来自 provider 元数据）。
    const defaultInfo = opts.models.find((m) => m.id === defaultModel) ?? opts.models[0];
    const defaultCtx = defaultInfo?.contextWindow;
    if (defaultCtx && defaultCtx > 0) {
      setAtPath(data, ["env", "CLAUDE_CODE_MAX_CONTEXT_TOKENS"], String(defaultCtx));
    }
    // 自动压缩窗口：低于 100k 是非法值（CC 会警告并忽略），直接移除让 CC 用 auto
    const compactRaw = data?.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
    if (compactRaw !== undefined) {
      const n = Number(String(compactRaw).replace(/k$/i, "000"));
      if (Number.isFinite(n) && n > 0 && n < 100000) {
        deleteAtPath(data, ["env", "CLAUDE_CODE_AUTO_COMPACT_WINDOW"]);
      }
    }
    setAtPath(data, ["env", "ANTHROPIC_MODEL"], defaultModel);
    setAtPath(data, ["env", "ANTHROPIC_DEFAULT_OPUS_MODEL"], opusModel);
    setAtPath(data, ["env", "ANTHROPIC_DEFAULT_SONNET_MODEL"], sonnetModel);
    setAtPath(data, ["env", "ANTHROPIC_DEFAULT_HAIKU_MODEL"], haikuModel);
    setAtPath(data, ["env", "ANTHROPIC_DEFAULT_OPUS_MODEL_NAME"], opusModel);
    setAtPath(data, ["env", "ANTHROPIC_DEFAULT_SONNET_MODEL_NAME"], sonnetModel);
    setAtPath(data, ["env", "ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME"], haikuModel);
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
