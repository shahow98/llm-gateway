#!/usr/bin/env node
/**
 * CLI 入口
 *
 *   llm-gateway serve              前台启动服务
 *   llm-gateway serve --port 3456  指定端口
 *   llm-gateway config [get|set]   查看/修改配置
 *   llm-gateway plugins            列出已加载插件
 *   llm-gateway models             列出模型
 */

import { serve } from "@hono/node-server";
import { loadConfig, saveConfig, getDataDir, getConfigFile } from "./config.ts";
import { Registry, loadPluginsFromDirs } from "./core/registry.ts";
import { registerBuiltinAdapters } from "./core/builtin.ts";
import { createApp } from "./server.ts";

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

async function main() {
  const { cmd, flags, rest } = parseArgs(process.argv.slice(2));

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
  llm-gateway serve [--port N] [--host H]   启动服务
  llm-gateway config [get|set k v]          查看/修改配置
  llm-gateway plugins                       列出已加载插件
  llm-gateway models                        列出模型
`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
