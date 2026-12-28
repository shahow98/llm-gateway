/**
 * 内置 adapter 注册
 */

import { openaiChatAdapter } from "../adapters/openai-chat.ts";
import { openaiResponsesAdapter } from "../adapters/openai-responses.ts";
import { anthropicMessagesAdapter } from "../adapters/anthropic-messages.ts";
import type { Registry } from "./registry.ts";

export function registerBuiltinAdapters(registry: Registry, enabled: string[]): void {
  const builtins = [openaiChatAdapter, openaiResponsesAdapter, anthropicMessagesAdapter];
  for (const a of builtins) {
    if (enabled.includes(a.id)) registry.registerAdapter(a);
  }
}
