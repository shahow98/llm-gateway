/**
 * dsh (DeepSeek Harness) 适配器
 *
 * 配置文件：~/.dsh/profiles/<profile>/cordis.patch.yml
 * 写入：
 *   - id: llm-pi-ai 的 config.providers["llm-gateway"] = { api, baseURL, apiKeyEnv, models }
 *   - id: agent-default-model 的 config.provider / config.model
 *
 * 多 profile 支持：desktop / web / headless / stock-research ...
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import type { ModelInfo } from "../core/ir.ts";
import type { BackupEntry, HarnessAdapter, HarnessApplyOptions, HarnessDetectResult } from "./types.ts";
import { clearBackups, deleteAtPath, getAtPath, getBackups, setAtPath, setBackups } from "./state.ts";
import { dshSupportedEfforts, resolveDefaultModel, resolveDefaultThinking } from "./defaults.ts";
import { harnessBaseUrl } from "./url.ts";

const PROVIDER_KEY = "llm-gateway";
const DEFAULT_PROFILE = "desktop";

/** gateway 协议 id → pi-ai api 名 */
const PROTOCOL_MAP: Record<string, string> = {
  "openai-chat": "openai-completions",
  "openai-responses": "openai-responses",
  "anthropic-messages": "anthropic-messages",
};

function profilesDir(): string {
  return path.join(os.homedir(), ".dsh", "profiles");
}

function listProfiles(): string[] {
  const dir = profilesDir();
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== "node_modules")
    .map((d) => d.name)
    .filter((name) => fs.existsSync(path.join(dir, name, "cordis.patch.yml")));
}

function patchFile(profile: string): string {
  return path.join(profilesDir(), profile, "cordis.patch.yml");
}

function readPatch(file: string): { doc: YAML.Document; raw: string } {
  const raw = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "[]\n";
  const doc = YAML.parseDocument(raw);
  if (!doc.contents || !YAML.isSeq(doc.contents)) {
    doc.contents = doc.createNode([]) as any;
  }
  return { doc, raw };
}

function findEntryIndex(doc: YAML.Document, id: string): number {
  const seq = doc.contents as YAML.YAMLSeq;
  return seq.items.findIndex((it: any) => YAML.isMap(it) && it.get("id") === id);
}

/**
 * 客户端可选的 reasoning effort 级别。
 * 优先使用 provider 提供的 effortMap（如 xhigh → high），
 * 这样 dsh 校验时能接受网关实际支持的别名级别；否则回退到 efforts 列表。
 */
function supportedEfforts(thinking: ModelInfo["capabilities"]["thinking"] | undefined): string[] {
  return dshSupportedEfforts(thinking);
}

function effectiveMaxTokens(m: ModelInfo): number {
  const configured = m.maxTokens ?? 16384;
  const thinking = m.capabilities?.thinking;
  const isReasoning = Boolean(thinking?.switchable) || supportedEfforts(thinking).length > 0;
  if (!isReasoning) return configured;
  // 推理模型的 reasoning token 和可见输出共享 max_tokens；给一个 64000 的
  // 下限（不超过上下文窗口），避免 16000 被 reasoning 吃光后 finish_reason=length。
  const window = Number(m.contextWindow);
  const ceiling = Number.isFinite(window) && window > 0 ? window : 64000;
  return Math.max(configured, Math.min(64000, ceiling));
}

function toDshModel(m: ModelInfo): Record<string, unknown> {
  const thinking = m.capabilities?.thinking;
  const out: Record<string, unknown> = {
    id: m.id,
    name: m.displayName ?? m.id,
    contextWindow: m.contextWindow ?? 128000,
    maxTokens: effectiveMaxTokens(m),
    input: m.capabilities?.vision ? ["text", "image"] : ["text"],
  };
  const levels = supportedEfforts(thinking);
  if (thinking?.switchable || levels.length > 0) {
    const efforts: Record<string, string> = {};
    for (const e of levels) efforts[e] = e;
    if (Object.keys(efforts).length > 0) out.reasoningEfforts = efforts;
  }
  return out;
}

export const dshHarness: HarnessAdapter = {
  id: "dsh",
  displayName: "dsh (DeepSeek Harness)",
  protocols: ["openai-chat", "openai-responses", "anthropic-messages"],

  detect(): HarnessDetectResult {
    const dir = path.join(os.homedir(), ".dsh");
    const installed = fs.existsSync(dir);
    const profiles = listProfiles();
    return {
      installed,
      configPath: profiles.length > 0 ? patchFile(profiles[0]) : undefined,
      note: profiles.length > 0 ? `profiles: ${profiles.join(", ")}` : undefined,
    };
  },

  isProxied(): boolean {
    try {
      for (const profile of listProfiles()) {
        const { doc } = readPatch(patchFile(profile));
        const idx = findEntryIndex(doc, "llm-pi-ai");
        if (idx < 0) continue;
        const providers = doc.getIn([idx, "config", "providers"]) as any;
        const plain = providers && typeof providers.toJSON === "function" ? providers.toJSON() : providers;
        if (plain && typeof plain === "object" && PROVIDER_KEY in plain) return true;
      }
    } catch {
      /* ignore */
    }
    return false;
  },

  apply(opts: HarnessApplyOptions): void {
    const profile = opts.profile || DEFAULT_PROFILE;
    const file = patchFile(profile);
    const { doc } = readPatch(file);
    const api = PROTOCOL_MAP[opts.protocol] ?? "openai-completions";
    // 带 /dsh 前缀，便于网关日志区分请求来源
    const root = harnessBaseUrl(opts.baseUrl, "dsh");
    const baseURL = api === "anthropic-messages" ? root : `${root}/v1`;

    // 备份原值（按字段补齐，避免覆盖真正的原始配置）
    const existing = getBackups("dsh");
    const backedUp = new Set(existing.map((b) => `${b.file}|${b.path.join(".")}`));
    const missing: BackupEntry[] = [];
    const addBackup = (f: string, p: (string | number)[], value: unknown, existed: boolean) => {
      if (backedUp.has(`${f}|${p.join(".")}`)) return;
      missing.push({ file: f, path: p, original: value, existed });
    };
    const backupLlmIdx = findEntryIndex(doc, "llm-pi-ai");
    const llmProviders = backupLlmIdx >= 0 ? doc.getIn([backupLlmIdx, "config", "providers"]) : undefined;
    const { value: provVal, existed: provExisted } = getAtPath(
      { providers: llmProviders },
      ["providers", PROVIDER_KEY],
    );
    addBackup(file, ["llm-pi-ai", "config", "providers", PROVIDER_KEY], provVal, provExisted);
    const backupDefIdx = findEntryIndex(doc, "agent-default-model");
    const defProvider = backupDefIdx >= 0 ? doc.getIn([backupDefIdx, "config", "provider"]) : undefined;
    const defModel = backupDefIdx >= 0 ? doc.getIn([backupDefIdx, "config", "model"]) : undefined;
    const defEffort = backupDefIdx >= 0 ? doc.getIn([backupDefIdx, "config", "reasoningEffort"]) : undefined;
    addBackup(file, ["agent-default-model", "config", "provider"], defProvider, defProvider !== undefined);
    addBackup(file, ["agent-default-model", "config", "model"], defModel, defModel !== undefined);
    addBackup(
      file,
      ["agent-default-model", "config", "reasoningEffort"],
      defEffort,
      defEffort !== undefined,
    );
    if (missing.length > 0) setBackups("dsh", [...existing, ...missing]);

    // 写入 llm-pi-ai 的 providers
    let llmIdx = findEntryIndex(doc, "llm-pi-ai");
    if (llmIdx < 0) {
      (doc.contents as YAML.YAMLSeq).add(
        doc.createNode({ id: "llm-pi-ai", name: "@deepseek-ai/dsh-llm-pi-ai", config: { providers: {} } }),
      );
      llmIdx = findEntryIndex(doc, "llm-pi-ai");
    }
    const profileNode = {
      displayName: "llm-gateway",
      api,
      baseURL,
      // dsh 的 pi-ai 层要求路由有 API key 或 Authorization 头；
      // llm-gateway 不校验密钥，这里用固定 Bearer 头满足客户端校验。
      headers: { Authorization: "Bearer llm-gateway" },
      models: opts.models.map(toDshModel),
    };
    doc.setIn([llmIdx, "config", "providers", PROVIDER_KEY], doc.createNode(profileNode));

    // 写入默认模型 / thinking
    let defIdx = findEntryIndex(doc, "agent-default-model");
    if (defIdx < 0) {
      (doc.contents as YAML.YAMLSeq).add(
        doc.createNode({ id: "agent-default-model", name: "@deepseek-ai/dsh-agent-default-model", config: {} }),
      );
      defIdx = findEntryIndex(doc, "agent-default-model");
    }
    const configured = opts.modelOverrides?.default;
    const { id: defaultModel, missing: defaultMissing } = resolveDefaultModel(opts.models, configured);
    if (defaultMissing) {
      console.warn(
        `[dsh] configured default model "${configured}" not found in current model list; falling back to ${defaultModel}`,
      );
    }
    const modelInfo = opts.models.find((m) => m.id === defaultModel);
    const currentEffort = doc.getIn([defIdx, "config", "reasoningEffort"]);
    const requestedThinking =
      opts.defaultThinking ?? (typeof currentEffort === "string" ? currentEffort : undefined);
    const thinking = resolveDefaultThinking("dsh", modelInfo, requestedThinking);
    doc.setIn([defIdx, "config", "provider"], PROVIDER_KEY);
    doc.setIn([defIdx, "config", "model"], defaultModel);
    if (thinking) {
      doc.setIn([defIdx, "config", "reasoningEffort"], thinking);
    } else {
      const cfgNode = doc.getIn([defIdx, "config"]) as any;
      if (cfgNode && typeof cfgNode.delete === "function") cfgNode.delete("reasoningEffort");
    }

    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, doc.toString(), "utf8");
  },

  restore(): void {
    const backups = getBackups("dsh");
    if (backups.length === 0) return;
    // 按文件分组还原
    const byFile = new Map<string, BackupEntry[]>();
    for (const b of backups) {
      const arr = byFile.get(b.file) ?? [];
      arr.push(b);
      byFile.set(b.file, arr);
    }
    for (const [file, entries] of byFile) {
      const { doc } = readPatch(file);
      for (const b of entries) {
        const [entryId, ...rest] = b.path as string[];
        const idx = findEntryIndex(doc, entryId);
        if (idx < 0) continue;
        if (b.existed) {
          doc.setIn([idx, ...rest], doc.createNode(b.original));
        } else {
          // 删除字段（YAMLMap 需用 delete 方法）
          const parentPath = [idx, ...rest.slice(0, -1)];
          const parent = doc.getIn(parentPath) as any;
          const lastKey = rest[rest.length - 1];
          if (parent && typeof parent.delete === "function") {
            parent.delete(lastKey);
          } else if (parent && typeof parent === "object") {
            delete parent[lastKey];
          }
        }
      }
      fs.writeFileSync(file, doc.toString(), "utf8");
    }
    clearBackups("dsh");
  },
};
