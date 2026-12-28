/**
 * 插件注册表
 *
 * 两类插件：
 *   - ProtocolAdapter：入站协议 ↔ IR（内置 3 个：openai-chat / openai-responses / anthropic-messages）
 *   - Provider：上游大模型提供商（核心不内置，全部通过插件引入）
 *
 * 外部插件目录：
 *   ~/.llm-gateway/adapters/*.{js,mjs}
 *   ~/.llm-gateway/providers/*.{js,mjs}
 * 插件模块 export default 一个对象（或 export const adapter / provider）。
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { IREvent, IRRequest, IRResponse, ModelInfo } from "./ir.ts";

export interface AdapterContext {
  path: string;
  headers: Record<string, string>;
}

export interface ProtocolAdapter {
  id: string;
  match(path: string, method: string): boolean;
  parseRequest(body: unknown, ctx: AdapterContext): IRRequest;
  encodeResponse(resp: IRResponse, ctx: AdapterContext): unknown;
  encodeStreamEvent(event: IREvent, ctx: AdapterContext): string | null;
  streamHeaders?(): Record<string, string>;
}

export interface Provider {
  id: string;
  /** 模型列表 */
  listModels(): Promise<ModelInfo[]>;
  /** 发起对话，返回 IR 事件流（流式/非流式统一走事件流，非流式由 pipeline 聚合） */
  chat(req: IRRequest, opts: { signal?: AbortSignal }): AsyncIterable<IREvent>;
}

export class Registry {
  private adapters = new Map<string, ProtocolAdapter>();
  private providers = new Map<string, Provider>();
  private aliases = new Map<string, string>();

  registerAdapter(a: ProtocolAdapter): void {
    this.adapters.set(a.id, a);
  }
  registerProvider(p: Provider): void {
    this.providers.set(p.id, p);
  }
  /** 注册模型别名（alias → 真实模型 id） */
  setAliases(aliases: Record<string, string>): void {
    this.aliases.clear();
    for (const [k, v] of Object.entries(aliases)) this.aliases.set(k, v);
  }
  getAliases(): Record<string, string> {
    return Object.fromEntries(this.aliases);
  }

  getAdapter(id: string): ProtocolAdapter | undefined {
    return this.adapters.get(id);
  }
  getProvider(id: string): Provider | undefined {
    return this.providers.get(id);
  }
  listAdapters(): ProtocolAdapter[] {
    return [...this.adapters.values()];
  }
  listProviders(): Provider[] {
    return [...this.providers.values()];
  }

  matchAdapter(path: string, method: string): ProtocolAdapter | undefined {
    for (const a of this.adapters.values()) {
      if (a.match(path, method)) return a;
    }
    return undefined;
  }

  /** 解析模型归属：支持 "provider/model" 前缀，否则遍历已启用 provider 查找 */
  async resolveProvider(model: string): Promise<{ provider: Provider; modelId: string } | null> {
    // 别名解析（alias → 真实模型 id）
    const aliased = this.aliases.get(model);
    if (aliased) model = aliased;

    const slash = model.indexOf("/");
    if (slash > 0) {
      const pid = model.slice(0, slash);
      const p = this.providers.get(pid);
      if (p) return { provider: p, modelId: model.slice(slash + 1) };
    }
    for (const p of this.providers.values()) {
      try {
        const models = await p.listModels();
        if (models.some((m) => m.id === model)) return { provider: p, modelId: model };
      } catch {
        /* 单个 provider 失败不影响其他 */
      }
    }
    return null;
  }
}

/** 扫描目录加载外部插件（.js/.mjs），失败不阻塞启动 */
export async function loadPluginsFromDirs(
  registry: Registry,
  adapterDirs: string[],
  providerDirs: string[],
  enabledAdapters: string[],
  enabledProviders: string[],
): Promise<{ loaded: string[]; errors: string[] }> {
  const loaded: string[] = [];
  const errors: string[] = [];

  const scan = async (dir: string, kind: "adapter" | "provider") => {
    if (!fs.existsSync(dir)) return;
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (!name.endsWith(".js") && !name.endsWith(".mjs")) continue;
      const full = path.join(dir, name);
      try {
        const mod = await import(pathToFileURL(full).href);
        const obj = mod.default ?? mod.adapter ?? mod.provider;
        if (!obj || typeof obj.id !== "string") {
          errors.push(`${full}: 缺少 id`);
          continue;
        }
        if (kind === "adapter") {
          if (!enabledAdapters.includes(obj.id)) continue;
          registry.registerAdapter(obj as ProtocolAdapter);
        } else {
          if (!enabledProviders.includes(obj.id)) continue;
          registry.registerProvider(obj as Provider);
        }
        loaded.push(`${kind}:${obj.id}`);
      } catch (e) {
        errors.push(`${full}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  };

  for (const d of adapterDirs) await scan(d, "adapter");
  for (const d of providerDirs) await scan(d, "provider");
  return { loaded, errors };
}
