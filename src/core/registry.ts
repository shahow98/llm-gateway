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

export interface ProviderAuthStatus {
  authenticated: boolean;
  /** 未登录时的原因/提示 */
  message?: string;
}

export interface ProviderAuth {
  /** 检查凭证是否可用（本地检查即可，不要发起网络请求） */
  status(): Promise<ProviderAuthStatus> | ProviderAuthStatus;
  /** 执行登录流程（交互式，如打开浏览器）；未实现则只能手动处理 */
  login?(opts?: { stdinPaste?: boolean }): Promise<void>;
}

export interface Provider {
  id: string;
  /** 模型列表 */
  listModels(): Promise<ModelInfo[]>;
  /** 发起对话，返回 IR 事件流（流式/非流式统一走事件流，非流式由 pipeline 聚合） */
  chat(req: IRRequest, opts: { signal?: AbortSignal }): AsyncIterable<IREvent>;
  /** 可选：提供商鉴权（登录状态检查 + 登录流程） */
  auth?: ProviderAuth;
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

export interface DiscoveredPlugin {
  file: string;
  id: string;
  obj: ProtocolAdapter | Provider;
}

function isPluginFile(name: string): boolean {
  return name.endsWith(".js") || name.endsWith(".mjs");
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 解析文件夹插件的显式入口，优先级：
 *   1. package.json 的 main / module / exports（字符串形式）
 *   2. <文件夹名>.mjs / <文件夹名>.js（如 srdcloud/srdcloud.mjs）
 *   3. index.mjs / index.js
 */
function resolveFolderEntry(folder: string): string | null {
  const pkgFile = path.join(folder, "package.json");
  if (isFile(pkgFile)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
      const rel =
        typeof pkg.main === "string"
          ? pkg.main
          : typeof pkg.module === "string"
            ? pkg.module
            : typeof pkg.exports === "string"
              ? pkg.exports
              : null;
      if (rel) {
        const full = path.resolve(folder, rel);
        if (isFile(full)) return full;
      }
    } catch {
      /* package.json 解析失败则继续尝试其他入口 */
    }
  }
  const base = path.basename(folder);
  for (const name of [`${base}.mjs`, `${base}.js`, "index.mjs", "index.js"]) {
    const full = path.join(folder, name);
    if (isFile(full)) return full;
  }
  return null;
}

async function importPlugin(
  file: string,
): Promise<{ obj?: ProtocolAdapter | Provider; error?: string }> {
  try {
    const mod = await import(pathToFileURL(file).href);
    const obj = mod.default ?? mod.adapter ?? mod.provider;
    if (!obj || typeof obj.id !== "string") return { error: `${file}: 缺少 id` };
    return { obj: obj as ProtocolAdapter | Provider };
  } catch (e) {
    return { error: `${file}: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/**
 * 扫描一个插件根目录，支持两种布局：
 *   - 单文件：<dir>/foo.mjs
 *   - 文件夹：<dir>/foo/（入口解析见 resolveFolderEntry；无显式入口时
 *     扫描文件夹顶层 .js/.mjs，取第一个导出带 id 的插件，辅助脚本静默跳过）
 */
export async function discoverPluginsInDir(
  dir: string,
): Promise<{ plugins: DiscoveredPlugin[]; errors: string[] }> {
  const plugins: DiscoveredPlugin[] = [];
  const errors: string[] = [];
  if (!isDir(dir)) return { plugins, errors };

  let entries: string[];
  try {
    entries = fs.readdirSync(dir).sort();
  } catch {
    return { plugins, errors };
  }

  for (const name of entries) {
    // 跳过隐藏文件/目录（如插件文件夹内的 .git）
    if (name.startsWith(".")) continue;
    const full = path.join(dir, name);

    if (isFile(full)) {
      if (!isPluginFile(name)) continue;
      const { obj, error } = await importPlugin(full);
      if (error) errors.push(error);
      else plugins.push({ file: full, id: obj!.id, obj: obj! });
      continue;
    }

    if (!isDir(full)) continue;

    const explicit = resolveFolderEntry(full);
    if (explicit) {
      const { obj, error } = await importPlugin(explicit);
      if (error) errors.push(error);
      else plugins.push({ file: explicit, id: obj!.id, obj: obj! });
      continue;
    }

    // 无显式入口：逐个尝试顶层文件，取第一个有效插件
    let found = false;
    const folderErrors: string[] = [];
    let files: string[] = [];
    try {
      files = fs.readdirSync(full).sort();
    } catch {
      /* ignore */
    }
    for (const fname of files) {
      if (!isPluginFile(fname)) continue;
      const ffull = path.join(full, fname);
      if (!isFile(ffull)) continue;
      const { obj, error } = await importPlugin(ffull);
      if (obj) {
        plugins.push({ file: ffull, id: obj.id, obj });
        found = true;
        break;
      }
      // 辅助脚本（无 id）静默跳过；导入报错先记下，若最终没找到插件再上报
      if (error && !error.endsWith(": 缺少 id")) folderErrors.push(error);
    }
    if (!found) {
      errors.push(
        `${full}: 未找到插件入口（需要 index.mjs/index.js、package.json main，或导出带 id 的 .mjs/.js）`,
      );
      errors.push(...folderErrors);
    }
  }

  return { plugins, errors };
}

/** 扫描目录加载外部插件（.js/.mjs 或文件夹），失败不阻塞启动 */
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
    const { plugins, errors: errs } = await discoverPluginsInDir(dir);
    errors.push(...errs);
    for (const p of plugins) {
      if (kind === "adapter") {
        if (!enabledAdapters.includes(p.id)) continue;
        registry.registerAdapter(p.obj as ProtocolAdapter);
      } else {
        if (!enabledProviders.includes(p.id)) continue;
        registry.registerProvider(p.obj as Provider);
      }
      loaded.push(`${kind}:${p.id}`);
    }
  };

  for (const d of adapterDirs) await scan(d, "adapter");
  for (const d of providerDirs) await scan(d, "provider");
  return { loaded, errors };
}
