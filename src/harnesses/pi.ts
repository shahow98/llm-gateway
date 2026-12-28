/**
 * pi harness 适配器
 *
 * 配置文件：~/.pi/agent/models.json
 * 写入：providers["llm-gateway"] = { baseUrl, api, apiKey, models: [...] }
 *
 * pi 的 api 取值：openai-completions / openai-responses / anthropic-messages
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ModelInfo } from "../core/ir.ts";
import type { BackupEntry, HarnessAdapter, HarnessApplyOptions, HarnessDetectResult } from "./types.ts";
import { clearBackups, deleteAtPath, getAtPath, getBackups, setAtPath, setBackups } from "./state.ts";

const PROVIDER_KEY = "llm-gateway";

/** gateway 协议 id → pi api 名 */
const PROTOCOL_MAP: Record<string, string> = {
  "openai-chat": "openai-completions",
  "openai-responses": "openai-responses",
  "anthropic-messages": "anthropic-messages",
};

function modelsFile(): string {
  return path.join(os.homedir(), ".pi", "agent", "models.json");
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

function toPiModel(m: ModelInfo): Record<string, unknown> {
  const thinking = m.capabilities?.thinking;
  return {
    id: m.id,
    name: m.displayName ?? m.id,
    reasoning: Boolean(thinking?.switchable || (thinking?.efforts?.length ?? 0) > 0),
    input: m.capabilities?.vision ? ["text", "image"] : ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: m.contextWindow ?? 128000,
    maxTokens: m.maxTokens ?? 16384,
  };
}

export const piHarness: HarnessAdapter = {
  id: "pi",
  displayName: "pi",
  protocols: ["openai-chat", "openai-responses", "anthropic-messages"],

  detect(): HarnessDetectResult {
    const dir = path.join(os.homedir(), ".pi", "agent");
    const installed = fs.existsSync(dir);
    return { installed, configPath: modelsFile() };
  },

  isProxied(): boolean {
    try {
      const data = readJson(modelsFile());
      return Boolean(data?.providers?.[PROVIDER_KEY]);
    } catch {
      return false;
    }
  },

  apply(opts: HarnessApplyOptions): void {
    const file = modelsFile();
    const data = readJson(file);
    const api = PROTOCOL_MAP[opts.protocol] ?? "openai-completions";

    // 备份原值（仅首次，避免覆盖真正的原始配置）
    const existing = getBackups("pi");
    if (existing.length === 0) {
      const { value, existed } = getAtPath(data, ["providers", PROVIDER_KEY]);
      const entries: BackupEntry[] = [
        { file, path: ["providers", PROVIDER_KEY], original: value, existed },
      ];
      setBackups("pi", entries);
    }

    // baseUrl 按协议区分：OpenAI 系 SDK 需要 /v1 后缀，Anthropic SDK 自己拼 /v1/messages
    const baseUrl = api === "anthropic-messages" ? opts.baseUrl : `${opts.baseUrl}/v1`;

    setAtPath(data, ["providers", PROVIDER_KEY], {
      baseUrl,
      api,
      apiKey: "llm-gateway",
      models: opts.models.map(toPiModel),
    });
    writeJson(file, data);
  },

  restore(): void {
    const file = modelsFile();
    const backups = getBackups("pi");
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
    clearBackups("pi");
  },
};
