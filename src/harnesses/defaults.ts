/**
 * Harness 默认模型 / thinking 级别的公共逻辑
 *
 * - 从模型能力推导各 harness 可选的 thinking 级别
 * - 解析用户配置的默认模型 / thinking（失效时回退）
 * - 交互式选择默认模型和 thinking
 */

import type { ModelInfo } from "../core/ir.ts";
import { t } from "../i18n.ts";
import type { HarnessAdapter, HarnessId } from "./types.ts";

/** 统一的 thinking 级别顺序（与 pi / dsh 一致） */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** dsh 的 reasoningEfforts 只暴露非 off 级别 */
export function dshSupportedEfforts(
  thinking: ModelInfo["capabilities"]["thinking"] | undefined,
): string[] {
  const map = thinking?.effortMap;
  if (map && typeof map === "object") {
    const levels = THINKING_LEVELS.filter(
      (level) => level !== "off" && typeof map[level] === "string" && map[level]!.length > 0,
    );
    if (levels.length > 0) return levels;
  }
  return thinking?.efforts ?? [];
}

/** pi 的 thinkingLevelMap 中值为字符串的级别（null 表示隐藏） */
export function piSupportedThinkingLevels(
  thinking: ModelInfo["capabilities"]["thinking"] | undefined,
): string[] {
  const map = thinking?.effortMap;
  if (map && typeof map === "object") {
    const levels = THINKING_LEVELS.filter(
      (level) => typeof map[level] === "string" && map[level]!.length > 0,
    );
    if (levels.length > 0) return levels;
  }
  // 没有 effortMap 时，pi 默认提供 off..high
  if (thinking?.switchable || (thinking?.efforts?.length ?? 0) > 0) {
    return ["off", "minimal", "low", "medium", "high"];
  }
  return [];
}

/** 某个 harness 对指定模型可选的 thinking 级别 */
export function supportedThinkingLevels(
  harnessId: HarnessId,
  model: ModelInfo | undefined,
): string[] {
  if (!model) return [];
  if (harnessId === "claude-code") return [];
  const thinking = model.capabilities?.thinking;
  if (harnessId === "dsh") return dshSupportedEfforts(thinking);
  return piSupportedThinkingLevels(thinking);
}

/** 解析默认模型：配置的模型存在则使用，否则回退到列表第一个 */
export function resolveDefaultModel(
  models: ModelInfo[],
  configured?: string,
): { id: string; missing: boolean } {
  const ids = models.map((m) => m.id);
  if (configured && ids.includes(configured)) return { id: configured, missing: false };
  return { id: ids[0] ?? "", missing: Boolean(configured) };
}

/** 解析默认 thinking：优先用户选择，其次模型默认，最后按 harness 习惯回退 */
export function resolveDefaultThinking(
  harnessId: HarnessId,
  model: ModelInfo | undefined,
  requested?: string,
): string | undefined {
  if (!model || harnessId === "claude-code") return undefined;
  const levels = supportedThinkingLevels(harnessId, model);
  if (levels.length === 0) return undefined;
  if (requested && levels.includes(requested)) return requested;
  const def = model.capabilities?.thinking?.defaultEffort;
  if (def && levels.includes(def)) return def;
  if (harnessId === "pi") {
    if (levels.includes("medium")) return "medium";
    if (levels.includes("high")) return "high";
  } else if (levels.includes("high")) {
    return "high";
  }
  return levels.find((level) => level !== "off") ?? levels[0];
}

export interface DefaultSelection {
  model: string;
  thinking?: string;
}

/**
 * 交互式选择默认模型和 thinking。
 * 回车保留当前值；当前值失效时回退到列表第一个 / 模型默认 thinking。
 */
export async function promptDefaultModel(
  ask: (question: string) => Promise<string>,
  harness: HarnessAdapter,
  models: ModelInfo[],
  current: { model?: string; thinking?: string } = {},
): Promise<DefaultSelection | undefined> {
  if (models.length === 0) return undefined;
  const ids = models.map((m) => m.id);
  const currentModel = current.model && ids.includes(current.model) ? current.model : ids[0];

  console.log(`\n${t("harness.defaultTitle", { name: harness.displayName })}`);
  for (let i = 0; i < ids.length; i++) {
    const mark = ids[i] === currentModel ? "●" : "○";
    console.log(`  ${i + 1}. ${mark} ${ids[i]}`);
  }
  const modelAns = (await ask(`${t("harness.defaultPickModel")} [${ids.indexOf(currentModel) + 1}]: `)).trim();
  let model = currentModel;
  if (modelAns) {
    const n = Number(modelAns);
    if (Number.isInteger(n) && n >= 1 && n <= ids.length) {
      model = ids[n - 1];
    } else if (ids.includes(modelAns)) {
      model = modelAns;
    } else {
      console.log(`  ⚠ ${t("harness.invalidChoice", { choice: modelAns })}`);
    }
  }

  const modelInfo = models.find((m) => m.id === model);
  const levels = supportedThinkingLevels(harness.id, modelInfo);
  let thinking: string | undefined;
  if (levels.length > 0) {
    const currentThinking = resolveDefaultThinking(harness.id, modelInfo, current.thinking);
    console.log(`\n${t("harness.defaultThinkingTitle", { model })}`);
    for (let i = 0; i < levels.length; i++) {
      const mark = levels[i] === currentThinking ? "●" : "○";
      console.log(`  ${i + 1}. ${mark} ${levels[i]}`);
    }
    const defaultIdx = currentThinking ? levels.indexOf(currentThinking) + 1 : 1;
    const thinkingAns = (await ask(`${t("harness.defaultPickThinking")} [${defaultIdx}]: `)).trim();
    thinking = currentThinking;
    if (thinkingAns) {
      const n = Number(thinkingAns);
      if (Number.isInteger(n) && n >= 1 && n <= levels.length) {
        thinking = levels[n - 1];
      } else if (levels.includes(thinkingAns)) {
        thinking = thinkingAns;
      } else {
        console.log(`  ⚠ ${t("harness.invalidChoice", { choice: thinkingAns })}`);
      }
    }
  }

  return { model, thinking };
}
