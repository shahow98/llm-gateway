/**
 * Harness 适配器接口
 *
 * 每个 harness 一个适配器：检测安装、判断代理状态、写入代理配置、还原原配置。
 * 写入前必须把被改字段的原值记录到 harness-state.json，关闭时精确还原。
 */

import type { ModelInfo } from "../core/ir.ts";

export type HarnessId = "pi" | "dsh" | "claude-code";

export interface HarnessDetectResult {
  installed: boolean;
  /** 主配置文件路径（用于展示） */
  configPath?: string;
  /** 额外说明（如 dsh 的可用 profile 列表） */
  note?: string;
}

export interface HarnessApplyOptions {
  /** gateway 的 base URL，如 http://127.0.0.1:3456 */
  baseUrl: string;
  /** 协议：openai-completions / openai-responses / anthropic-messages */
  protocol: string;
  /** 聚合后的模型列表（id 已带 provider/ 前缀） */
  models: ModelInfo[];
  /** dsh 的 profile 名 */
  profile?: string;
  /** 用户自定义模型映射（槽位 → 模型 id）；未配置的槽位自动分配 */
  modelOverrides?: Record<string, string>;
  /** 默认 thinking 级别（pi / dsh） */
  defaultThinking?: string;
}

export interface HarnessAdapter {
  id: HarnessId;
  displayName: string;
  /** 该 harness 支持的协议列表（第一个为默认） */
  protocols: string[];
  /** 可配置的模型槽位名（如 claude-code 的 default/opus/sonnet/haiku） */
  modelSlots?: string[];
  detect(): HarnessDetectResult;
  /** 是否已处于代理状态 */
  isProxied(): boolean;
  /** 写入代理配置（内部先备份原值） */
  apply(opts: HarnessApplyOptions): void;
  /** 从备份还原 */
  restore(): void;
}

/** 备份记录：某个文件里被改字段的原值 */
export interface BackupEntry {
  /** 文件绝对路径 */
  file: string;
  /** 字段路径（JSON pointer 风格数组，如 ["providers","llm-gateway"]） */
  path: (string | number)[];
  /** 原值；undefined 表示原本不存在该字段 */
  original: unknown;
  /** 原本是否存在该字段 */
  existed: boolean;
}

export interface HarnessState {
  /** harness id → 备份条目列表 */
  [harnessId: string]: BackupEntry[];
}
