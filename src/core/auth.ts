/**
 * Provider 鉴权引导
 *
 * 启动 / init / models / plugins enable 时检查已启用 provider 的登录状态：
 *   - 已登录：跳过
 *   - 未登录且 provider 提供 auth.login：交互模式下询问用户并执行登录
 *   - 未登录且非交互 / 用户拒绝：打印提示，不阻塞启动
 */

import type { Registry } from "./registry.ts";
import { t } from "../i18n.ts";

export interface EnsureProviderAuthOptions {
  /** 是否允许交互式询问并执行登录 */
  interactive: boolean;
  /** 询问用户是否登录；返回 true 表示执行 */
  confirm?: (question: string) => Promise<boolean>;
  /** 登录时是否允许从 stdin 粘贴回调 URL/授权码（init 向导占用 stdin 时传 false） */
  stdinPaste?: boolean;
}

export interface ProviderAuthResult {
  id: string;
  authenticated: boolean;
  loggedIn?: boolean;
}

export async function ensureProviderAuth(
  registry: Registry,
  opts: EnsureProviderAuthOptions,
): Promise<ProviderAuthResult[]> {
  const results: ProviderAuthResult[] = [];

  for (const p of registry.listProviders()) {
    if (!p.auth) continue;

    let status;
    try {
      status = await p.auth.status();
    } catch (e) {
      status = { authenticated: false, message: e instanceof Error ? e.message : String(e) };
    }
    if (status.authenticated) {
      results.push({ id: p.id, authenticated: true });
      continue;
    }

    const reason = status.message ? ` (${status.message})` : "";
    if (!p.auth.login) {
      console.warn(t("auth.notAuthenticatedNoLogin", { id: p.id, reason }));
      results.push({ id: p.id, authenticated: false });
      continue;
    }
    if (!opts.interactive || !opts.confirm) {
      console.warn(t("auth.notAuthenticated", { id: p.id, reason }));
      results.push({ id: p.id, authenticated: false });
      continue;
    }

    const ok = await opts.confirm(t("auth.loginPrompt", { id: p.id, reason }));
    if (!ok) {
      console.warn(t("auth.loginSkipped", { id: p.id }));
      results.push({ id: p.id, authenticated: false });
      continue;
    }

    try {
      await p.auth.login({ stdinPaste: opts.stdinPaste });
      const after = await p.auth.status();
      if (after.authenticated) {
        console.log(t("auth.loginSuccess", { id: p.id }));
        results.push({ id: p.id, authenticated: true, loggedIn: true });
      } else {
        console.error(
          t("auth.loginFailed", { id: p.id, error: after.message ?? "still not authenticated" }),
        );
        results.push({ id: p.id, authenticated: false });
      }
    } catch (e) {
      console.error(
        t("auth.loginFailed", { id: p.id, error: e instanceof Error ? e.message : String(e) }),
      );
      results.push({ id: p.id, authenticated: false });
    }
  }

  return results;
}
