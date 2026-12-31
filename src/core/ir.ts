/**
 * IR（统一中间表示）
 *
 * 三层设计：
 *   Layer 1 Core        — 所有协议共有的语义核心（messages/tools/maxTokens...）
 *   Layer 2 Capability  — 能力扩展（thinking/responseFormat/cacheControl...）
 *   Layer 3 Passthrough — extensions 逃生舱，协议特有字段原样透传
 *
 * 设计原则：新增字段只加不改；破坏性变更升 irVersion major。
 */

export const IR_VERSION = "1.0" as const;

// =============================================================================
// 请求
// =============================================================================

export interface IRRequest {
  irVersion: typeof IR_VERSION;
  model: string;
  system?: string;
  messages: IRMessage[];
  tools?: IRTool[];
  toolChoice?: IRToolChoice;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  stop?: string[];
  stream?: boolean;
  // ---- Layer 2: 能力扩展 ----
  thinking?: { enabled: boolean; effort?: string };
  responseFormat?: IRResponseFormat;
  // ---- Layer 3: 逃生舱 ----
  /** 协议特有字段，key = adapter id，原样透传 */
  extensions?: Record<string, unknown>;
}

export interface IRMessage {
  role: "user" | "assistant";
  content: IRContentBlock[];
}

export type IRContentBlock =
  | { type: "text"; text: string }
  | {
      type: "image";
      source:
        | { type: "base64"; mediaType: string; data: string }
        | { type: "url"; url: string };
    }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; toolUseId: string; content: IRContentBlock[]; isError?: boolean }
  | { type: "thinking"; thinking: string; signature?: string };

export interface IRTool {
  name: string;
  description?: string;
  inputSchema: unknown;
}

export type IRToolChoice =
  | "auto"
  | "none"
  | "required"
  | { type: "tool"; name: string };

export type IRResponseFormat =
  | { type: "text" }
  | { type: "json_object" }
  | { type: "json_schema"; name?: string; schema: unknown; strict?: boolean };

// =============================================================================
// 响应
// =============================================================================

export interface IRUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface IRResponse {
  id: string;
  model: string;
  content: IRContentBlock[];
  stopReason: IRStopReason;
  usage: IRUsage;
}

export type IRStopReason =
  | "end_turn"
  | "max_tokens"
  | "tool_use"
  | "stop_sequence"
  | "content_filter"
  | "error";

// =============================================================================
// 流式事件
// =============================================================================

export type IRDelta =
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; thinking: string }
  | { type: "input_json_delta"; partialJson: string };

export type IREvent =
  | { type: "message_start"; id: string; model: string; usage?: IRUsage }
  | { type: "content_block_start"; index: number; block: IRContentBlock }
  | { type: "content_block_delta"; index: number; delta: IRDelta }
  | { type: "content_block_stop"; index: number }
  | { type: "message_delta"; stopReason?: IRStopReason; usage?: IRUsage }
  | { type: "message_stop" }
  | { type: "error"; error: { type: string; message: string } };

// =============================================================================
// 模型信息（归一化）
// =============================================================================

export interface ModelInfo {
  id: string;
  displayName?: string;
  contextWindow: number;
  maxTokens: number;
  capabilities: {
    vision: boolean;
    tools: boolean;
    thinking: {
      switchable: boolean;
      efforts: string[];
      defaultEffort?: string | null;
      /**
       * 客户端 effort 级别 → 上游 effort 的映射（可选）。
       * 例如 GLM-5.3 上游只支持 low/high/max，但 xhigh 可映射到 high。
       * 值为 null 表示该级别不支持。
       */
      effortMap?: Record<string, string | null>;
    };
  };
  /** 原始字段透传 */
  raw?: unknown;
}

// =============================================================================
// 辅助函数
// =============================================================================

const THINKING_OFF_VALUES = new Set(["off", "none", "disabled"]);

/**
 * 解析 OpenAI 风格的 reasoning_effort。
 * off / none / disabled 表示关闭 thinking，返回 undefined；
 * 其余非空字符串视为启用并保留原始 effort 值。
 */
export function parseThinkingEffort(effort: unknown): IRRequest["thinking"] {
  if (typeof effort !== "string") return undefined;
  const trimmed = effort.trim();
  if (!trimmed || THINKING_OFF_VALUES.has(trimmed.toLowerCase())) return undefined;
  return { enabled: true, effort: trimmed };
}
