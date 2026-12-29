/**
 * 聚合所有已启用 provider 的模型列表（id 带 provider/ 前缀）
 * 默认同时附加 config.json 中注册的模型别名（alias → 真实模型 id）。
 */

import type { ModelInfo } from "./ir.ts";
import type { Registry } from "./registry.ts";

export interface CollectModelsOptions {
  /** 是否附加 config.json 中的模型别名，默认 true */
  includeAliases?: boolean;
}

export async function collectAllModels(
  registry: Registry,
  opts: CollectModelsOptions = {},
): Promise<ModelInfo[]> {
  const all: ModelInfo[] = [];
  for (const p of registry.listProviders()) {
    try {
      const models = await p.listModels();
      for (const m of models) all.push({ ...m, id: `${p.id}/${m.id}` });
    } catch {
      /* 单个 provider 失败不影响整体 */
    }
  }
  if (opts.includeAliases === false) return all;
  // 附加别名（保留原模型元数据，仅替换 id）
  const aliases = registry.getAliases();
  const byId = new Map(all.map((m) => [m.id, m]));
  for (const [alias, target] of Object.entries(aliases)) {
    const base = byId.get(target);
    if (base) all.push({ ...base, id: alias });
  }
  return all;
}
