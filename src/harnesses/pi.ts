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
import { resolveDefaultModel, resolveDefaultThinking } from "./defaults.ts";
import { harnessBaseUrl } from "./url.ts";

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

function settingsFile(): string {
  return path.join(os.homedir(), ".pi", "agent", "settings.json");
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
  const effortMap = thinking?.effortMap;
  const hasThinking = Boolean(
    thinking?.switchable ||
      (thinking?.efforts?.length ?? 0) > 0 ||
      (effortMap && Object.keys(effortMap).length > 0),
  );
  const out: Record<string, unknown> = {
    id: m.id,
    name: m.displayName ?? m.id,
    reasoning: hasThinking,
    input: m.capabilities?.vision ? ["text", "image"] : ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: m.contextWindow ?? 128000,
    maxTokens: m.maxTokens ?? 16384,
  };
  if (effortMap && Object.keys(effortMap).length > 0) {
    out.thinkingLevelMap = effortMap;
  }
  return out;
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

    // 备份原值（按字段补齐，避免覆盖真正的原始配置）
    const existing = getBackups("pi");
    const backedUp = new Set(existing.map((b) => `${b.file}|${b.path.join(".")}`));
    const missing: BackupEntry[] = [];
    const addBackup = (f: string, p: (string | number)[], value: unknown, existed: boolean) => {
      if (backedUp.has(`${f}|${p.join(".")}`)) return;
      missing.push({ file: f, path: p, original: value, existed });
    };

    const providerPath = ["providers", PROVIDER_KEY];
    const { value: providerValue, existed: providerExisted } = getAtPath(data, providerPath);
    addBackup(file, providerPath, providerValue, providerExisted);

    const settingsPath = settingsFile();
    const settings = readJson(settingsPath);
    for (const key of ["defaultProvider", "defaultModel", "defaultThinkingLevel"]) {
      const { value, existed } = getAtPath(settings, [key]);
      addBackup(settingsPath, [key], value, existed);
    }
    if (missing.length > 0) setBackups("pi", [...existing, ...missing]);

    // baseUrl 按协议区分：OpenAI 系 SDK 需要 /v1 后缀，Anthropic SDK 自己拼 /v1/messages
    // 带 /pi 前缀，便于网关日志区分请求来源
    const root = harnessBaseUrl(opts.baseUrl, "pi");
    const baseUrl = api === "anthropic-messages" ? root : `${root}/v1`;

    setAtPath(data, ["providers", PROVIDER_KEY], {
      baseUrl,
      api,
      apiKey: "llm-gateway",
      models: opts.models.map(toPiModel),
    });
    writeJson(file, data);

    // 默认模型 / thinking 写入 settings.json
    const configured = opts.modelOverrides?.default;
    const { id: defaultModel, missing: defaultMissing } = resolveDefaultModel(opts.models, configured);
    if (defaultMissing) {
      console.warn(
        `[pi] configured default model "${configured}" not found in current model list; falling back to ${defaultModel}`,
      );
    }
    if (!defaultModel) return;
    const modelInfo = opts.models.find((m) => m.id === defaultModel);
    const currentThinking =
      typeof settings.defaultThinkingLevel === "string" ? settings.defaultThinkingLevel : undefined;
    const thinking = resolveDefaultThinking("pi", modelInfo, opts.defaultThinking ?? currentThinking);
    setAtPath(settings, ["defaultProvider"], PROVIDER_KEY);
    setAtPath(settings, ["defaultModel"], defaultModel);
    if (thinking) setAtPath(settings, ["defaultThinkingLevel"], thinking);
    else deleteAtPath(settings, ["defaultThinkingLevel"]);
    writeJson(settingsPath, settings);
  },

  restore(): void {
    const backups = getBackups("pi");
    if (backups.length === 0) return;
    const byFile = new Map<string, BackupEntry[]>();
    for (const b of backups) {
      const arr = byFile.get(b.file) ?? [];
      arr.push(b);
      byFile.set(b.file, arr);
    }
    for (const [file, entries] of byFile) {
      let data: any = {};
      try {
        data = readJson(file);
      } catch {
        data = {};
      }
      for (const b of entries) {
        if (b.existed) setAtPath(data, b.path, b.original);
        else deleteAtPath(data, b.path);
      }
      writeJson(file, data);
    }
    clearBackups("pi");
  },
};
