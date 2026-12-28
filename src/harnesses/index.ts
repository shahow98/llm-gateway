/**
 * Harness 适配器注册表
 */

import type { HarnessAdapter, HarnessId } from "./types.ts";
import { piHarness } from "./pi.ts";
import { dshHarness } from "./dsh.ts";
import { claudeCodeHarness } from "./claude-code.ts";

export const HARNESSES: HarnessAdapter[] = [piHarness, dshHarness, claudeCodeHarness];

export function getHarness(id: string): HarnessAdapter | undefined {
  return HARNESSES.find((h) => h.id === id);
}

export function listHarnesses(): HarnessAdapter[] {
  return HARNESSES;
}

export function isSupportedHarness(id: string): id is HarnessId {
  return HARNESSES.some((h) => h.id === id);
}

export type { HarnessAdapter, HarnessId, HarnessApplyOptions, HarnessDetectResult } from "./types.ts";
