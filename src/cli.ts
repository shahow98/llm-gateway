#!/usr/bin/env node
/**
 * CLI 入口
 *
 *   llm-gateway serve              前台启动服务
 *   llm-gateway init               交互式初始化向导
 *   llm-gateway harness list       列出 harness 及代理状态
 *   llm-gateway harness enable <id> [--protocol P] [--profile X]
 *   llm-gateway harness disable <id>
 *   llm-gateway harness sync       重新拉模型并刷新所有已开启的 harness
 *   llm-gateway config [get|set]   查看/修改配置
 *   llm-gateway plugins            列出已加载插件
 *   llm-gateway models             列出模型
 */

import { serve } from "@hono/node-server";
import {
  CONFIG_VERSION,
  loadConfig,
  saveConfig,
  getDataDir,
  getConfigFile,
  needsInit,
  type ProxyConfig,
} from "./config.ts";
import { Registry, loadPluginsFromDirs } from "./core/registry.ts";
import { registerBuiltinAdapters } from "./core/builtin.ts";
import { collectAllModels } from "./core/models.ts";
import { createApp } from "./server.ts";
import { runInit } from "./init.ts";
import { getHarness, isSupportedHarness, listHarnesses } from "./harnesses/index.ts";

function parseArgs(argv: string[]): { cmd: string; flags: Record<string, string | boolean>; rest: string[] } {
  const cmd = argv[0] ?? "serve";
  const flags: Record<string, string | boolean> = {};
  const rest: string[] = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      rest.push(a);
    }
  }
  return { cmd, flags, rest };
}

async function buildRegistry() {
  const cfg = loadConfig();
  const registry = new Registry();
  registerBuiltinAdapters(registry, cfg.adapters.enabled);
  const { loaded, errors } = await loadPluginsFromDirs(
    registry,
    cfg.adapters.dirs,
    cfg.providers.dirs,
    cfg.adapters.enabled,
    cfg.providers.enabled,
  );
  return { cfg, registry, loaded, errors };
}

/** 刷新所有已开启 harness 的模型列表（provider 模型变动时调用） */
async function syncHarnesses(cfg: ProxyConfig, registry: Registry): Promise<void> {
  const baseUrl = `http://${cfg.host}:${cfg.port}`;
  const models = await collectAllModels(registry);
  for (const h of listHarnesses()) {
    const hc = cfg.harnesses[h.id];
    if (!hc?.enabled) continue;
    if (!h.detect().installed) continue;
    h.apply({
      baseUrl,
      protocol: hc.protocol ?? h.protocols[0],
      models,
      profile: hc.profile,
    });
    console.log(`✓ 已刷新 ${h.displayName}（${models.length} 个模型）`);
  }
}

async function main() {
  const { cmd, flags, rest } = parseArgs(process.argv.slice(2));

  if (cmd === "init") {
    const { registry } = await buildRegistry();
    await runInit(registry);
    return;
  }

  if (cmd === "harness") {
    const sub = rest[0] ?? "list";
    const { cfg, registry } = await buildRegistry();

    if (sub === "list") {
      for (const h of listHarnesses()) {
        const det = h.detect();
        const hc = cfg.harnesses[h.id];
        const status = !det.installed
          ? "未安装"
          : h.isProxied()
            ? "已代理"
            : "未代理";
        const extra = hc?.enabled
          ? `  protocol=${hc.protocol ?? h.protocols[0]}${hc.profile ? ` profile=${hc.profile}` : ""}`
          : "";
        console.log(`${h.id.padEnd(12)} ${h.displayName.padEnd(24)} [${status}]${extra}`);
        if (det.configPath) console.log(`${"".padEnd(12)} 配置: ${det.configPath}`);
      }
      return;
    }

    if (sub === "enable") {
      const id = rest[1];
      if (!id) {
        console.error("用法: llm-gateway harness enable <pi|dsh|claude-code> [--protocol P] [--profile X]");
        process.exit(1);
      }
      if (!isSupportedHarness(id)) {
        console.error(`暂不支持 harness "${id}"。当前支持: ${listHarnesses().map((h) => h.id).join(", ")}`);
        console.error("如需支持，请到 https://github.com/shahow98/llm-gateway/issues 提 issue。");
        process.exit(1);
      }
      const h = getHarness(id)!;
      const det = h.detect();
      if (!det.installed) {
        console.error(`${h.displayName} 未检测到安装（${det.configPath ?? "配置目录不存在"}）`);
        process.exit(1);
      }
      const protocol = typeof flags.protocol === "string" ? flags.protocol : h.protocols[0];
      if (!h.protocols.includes(protocol)) {
        console.error(`协议 "${protocol}" 不被 ${h.displayName} 支持。可选: ${h.protocols.join(", ")}`);
        process.exit(1);
      }
      const profile = typeof flags.profile === "string" ? flags.profile : undefined;
      const models = await collectAllModels(registry);
      h.apply({ baseUrl: `http://${cfg.host}:${cfg.port}`, protocol, models, profile });
      cfg.harnesses[id] = { enabled: true, protocol, ...(profile ? { profile } : {}) };
      saveConfig(cfg);
      console.log(`✓ ${h.displayName} 已代理（协议: ${protocol}${profile ? `, profile: ${profile}` : ""}）`);
      return;
    }

    if (sub === "disable") {
      const id = rest[1];
      if (!id) {
        console.error("用法: llm-gateway harness disable <pi|dsh|claude-code>");
        process.exit(1);
      }
      if (!isSupportedHarness(id)) {
        console.error(`暂不支持 harness "${id}"。当前支持: ${listHarnesses().map((h) => h.id).join(", ")}`);
        process.exit(1);
      }
      const h = getHarness(id)!;
      h.restore();
      cfg.harnesses[id] = { ...(cfg.harnesses[id] ?? { enabled: false }), enabled: false };
      saveConfig(cfg);
      console.log(`✓ ${h.displayName} 已还原为未代理状态`);
      return;
    }

    if (sub === "sync") {
      await syncHarnesses(cfg, registry);
      return;
    }

    console.error("用法: llm-gateway harness <list|enable|disable|sync>");
    process.exit(1);
  }

  if (cmd === "config") {
    const cfg = loadConfig();
    if (rest[0] === "set" && rest[1] && rest[2] !== undefined) {
      const key = rest[1];
      const value = rest[2];
      if (key === "port") cfg.port = Number(value);
      else if (key === "host") cfg.host = value;
      else if (key === "providers.enabled") cfg.providers.enabled = value.split(",").filter(Boolean);
      else if (key === "adapters.enabled") cfg.adapters.enabled = value.split(",").filter(Boolean);
      else if (key === "providers.dirs") cfg.providers.dirs = value.split(",").filter(Boolean);
      else if (key === "adapters.dirs") cfg.adapters.dirs = value.split(",").filter(Boolean);
      else {
        console.error(`未知配置项: ${key}`);
        process.exit(1);
      }
      saveConfig(cfg);
      console.log(`已更新 ${key} = ${value}`);
      return;
    }
    console.log(JSON.stringify(cfg, null, 2));
    console.log(`\n配置文件: ${getConfigFile()}`);
    return;
  }

  if (cmd === "plugins") {
    const { registry, loaded, errors } = await buildRegistry();
    console.log("adapters:", registry.listAdapters().map((a) => a.id).join(", ") || "(none)");
    console.log("providers:", registry.listProviders().map((p) => p.id).join(", ") || "(none)");
    if (loaded.length) console.log("loaded plugins:", loaded.join(", "));
    if (errors.length) console.error("plugin errors:\n  " + errors.join("\n  "));
    return;
  }

  if (cmd === "models") {
    const { registry } = await buildRegistry();
    for (const p of registry.listProviders()) {
      try {
        const models = await p.listModels();
        console.log(`\n[${p.id}]`);
        for (const m of models) console.log(`  ${m.id}  (ctx=${m.contextWindow}, max=${m.maxTokens})`);
      } catch (e) {
        console.error(`[${p.id}] 获取模型失败: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return;
  }

  if (cmd === "serve") {
    const { cfg, registry, loaded, errors } = await buildRegistry();
    if (flags.port) cfg.port = Number(flags.port);
    if (flags.host) cfg.host = String(flags.host);
    if (errors.length) console.error("plugin errors:\n  " + errors.join("\n  "));
    if (loaded.length) console.log("loaded plugins:", loaded.join(", "));

    // 首次启动 / 配置升级引导
    if (needsInit(cfg) && !flags["no-init"]) {
      console.log("\n检测到首次启动或配置版本升级，进入初始化向导...");
      await runInit(registry);
      // 重新加载配置（向导可能改了端口）
      const reloaded = loadConfig();
      cfg.port = reloaded.port;
      cfg.host = reloaded.host;
    }

    // 启动时同步已开启的 harness（模型可能已变动）
    await syncHarnesses(cfg, registry);

    const app = createApp(registry);
    serve({ fetch: app.fetch, hostname: cfg.host, port: cfg.port }, (info) => {
      console.log(`llm-gateway listening on http://${cfg.host}:${info.port}`);
      console.log(`  adapters: ${registry.listAdapters().map((a) => a.id).join(", ") || "(none)"}`);
      console.log(`  providers: ${registry.listProviders().map((p) => p.id).join(", ") || "(none)"}`);
      console.log(`  data dir: ${getDataDir()}`);
    });
    return;
  }

  console.log(`llm-gateway — plugin-based local LLM gateway

用法:
  llm-gateway serve [--port N] [--host H] [--no-init]  启动服务
  llm-gateway init                                     交互式初始化向导
  llm-gateway harness list                             列出 harness 及状态
  llm-gateway harness enable <id> [--protocol P] [--profile X]
  llm-gateway harness disable <id>                     关闭代理并还原配置
  llm-gateway harness sync                             刷新已开启 harness 的模型
  llm-gateway config [get|set k v]                     查看/修改配置
  llm-gateway plugins                                  列出已加载插件
  llm-gateway models                                   列出模型

支持的 harness: ${listHarnesses().map((h) => h.id).join(", ")}
其他 harness 请到 https://github.com/shahow98/llm-gateway/issues 提 issue。
`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
