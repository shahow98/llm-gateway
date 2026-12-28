/**
 * Harness 状态持久化（备份原值，关闭时还原）
 */

import fs from "node:fs";
import { getHarnessStateFile } from "../config.ts";
import type { BackupEntry, HarnessState } from "./types.ts";

export function loadHarnessState(): HarnessState {
  try {
    const file = getHarnessStateFile();
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (raw && typeof raw === "object") return raw as HarnessState;
    }
  } catch {
    /* ignore */
  }
  return {};
}

export function saveHarnessState(state: HarnessState): void {
  fs.writeFileSync(getHarnessStateFile(), JSON.stringify(state, null, 2), { mode: 0o600 });
}

export function getBackups(harnessId: string): BackupEntry[] {
  return loadHarnessState()[harnessId] ?? [];
}

export function setBackups(harnessId: string, entries: BackupEntry[]): void {
  const state = loadHarnessState();
  if (entries.length === 0) delete state[harnessId];
  else state[harnessId] = entries;
  saveHarnessState(state);
}

export function clearBackups(harnessId: string): void {
  const state = loadHarnessState();
  delete state[harnessId];
  saveHarnessState(state);
}

/** 按路径读取对象字段 */
export function getAtPath(obj: any, path: (string | number)[]): { value: unknown; existed: boolean } {
  let cur = obj;
  for (const key of path) {
    if (cur === null || cur === undefined || typeof cur !== "object") {
      return { value: undefined, existed: false };
    }
    if (!(key in cur)) return { value: undefined, existed: false };
    cur = cur[key];
  }
  return { value: cur, existed: true };
}

/** 按路径写入对象字段（自动创建中间对象） */
export function setAtPath(obj: any, path: (string | number)[], value: unknown): void {
  let cur = obj;
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i];
    if (cur[key] === null || cur[key] === undefined || typeof cur[key] !== "object") {
      cur[key] = typeof path[i + 1] === "number" ? [] : {};
    }
    cur = cur[key];
  }
  cur[path[path.length - 1]] = value;
}

/** 按路径删除对象字段 */
export function deleteAtPath(obj: any, path: (string | number)[]): void {
  let cur = obj;
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i];
    if (cur === null || cur === undefined || typeof cur !== "object") return;
    cur = cur[key];
  }
  if (cur && typeof cur === "object") {
    delete cur[path[path.length - 1]];
  }
}
