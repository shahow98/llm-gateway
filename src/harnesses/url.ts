/**
 * Harness 请求路径前缀
 *
 * 每个 harness 使用独立的 base URL 前缀（如 http://127.0.0.1:3456/pi），
 * 网关据此在日志和错误转储中区分请求来源。
 */

import type { HarnessId } from "./types.ts";

/** 在网关根地址后追加 harness 前缀，如 http://127.0.0.1:3456 + pi → http://127.0.0.1:3456/pi */
export function harnessBaseUrl(baseUrl: string, id: HarnessId): string {
  return `${baseUrl.replace(/\/+$/, "")}/${id}`;
}
