#!/usr/bin/env node
/**
 * CLI 入口
 *
 *   llm-gateway serve              前台启动服务
 *   llm-gateway start              后台启动服务
 *   llm-gateway stop               停止后台服务
 *   llm-gateway restart            重启后台服务
 *   llm-gateway status             查看后台服务状态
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
import path from "node:path";
import {
  CONFIG_VERSION,
  ensurePluginDirs,
  loadConfig,
  saveConfig,
  getDataDir,
  getConfigFile,
  getVersion,
  needsInit,
  type ProxyConfig,
} from "./config.ts";
import { Registry, discoverPluginsInDir, loadPluginsFromDirs } from "./core/registry.ts";
import { ensureProviderAuth } from "./core/auth.ts";
import { initLogging } from "./core/logger.ts";
import { registerBuiltinAdapters } from "./core/builtin.ts";
import { collectAllModels } from "./core/models.ts";
import type { ModelInfo } from "./core/ir.ts";
import { createApp } from "./server.ts";
import { runInit } from "./init.ts";
import { getHarness, isSupportedHarness, listHarnesses } from "./harnesses/index.ts";
import {
  promptDefaultModel,
  resolveDefaultThinking,
  supportedThinkingLevels,
  type DefaultSelection,
} from "./harnesses/defaults.ts";
import { setLang, t } from "./i18n.ts";
import {
  getStatus,
  getLogFile,
  removePidFile,
  startDaemon,
  stopDaemon,
  writePidInfo,
} from "./daemon.ts";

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
  registry.setAliases(cfg.aliases);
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

/** 扫描插件目录，返回可用插件 id（不依赖 enabled 列表） */
async function scanPluginIds(cfg: ProxyConfig): Promise<{ adapters: string[]; providers: string[] }> {
  const adapters: string[] = [];
  const providers: string[] = [];
  for (const dir of cfg.adapters.dirs) {
    const { plugins } = await discoverPluginsInDir(dir);
    for (const p of plugins) adapters.push(p.id);
  }
  for (const dir of cfg.providers.dirs) {
    const { plugins } = await discoverPluginsInDir(dir);
    for (const p of plugins) providers.push(p.id);
  }
  return { adapters, providers };
}

/** 扫描插件目录，返回带文件路径的详细信息 */
async function scanPluginDetails(
  cfg: ProxyConfig,
): Promise<Array<{ id: string; kind: "providers" | "adapters"; file: string; enabled: boolean }>> {
  const out: Array<{ id: string; kind: "providers" | "adapters"; file: string; enabled: boolean }> = [];
  const scan = async (dirs: string[], kind: "providers" | "adapters") => {
    for (const dir of dirs) {
      const { plugins } = await discoverPluginsInDir(dir);
      for (const p of plugins) {
        out.push({ id: p.id, kind, file: p.file, enabled: cfg[kind].enabled.includes(p.id) });
      }
    }
  };
  await scan(cfg.providers.dirs, "providers");
  await scan(cfg.adapters.dirs, "adapters");
  return out;
}

/** 交互式选择插件（返回选中的 id 列表） */
async function pickPlugins(
  items: Array<{ id: string; kind: "providers" | "adapters"; enabled: boolean }>,
  prompt: string,
): Promise<string[]> {
  const readline = await import("node:readline/promises");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const mark = it.enabled ? "●" : "○";
      console.log(`  ${i + 1}. ${mark} ${it.id}  (${it.kind})`);
    }
    const ans = (await rl.question(`${prompt} [1]: `)).trim();
    const nums = (ans || "1")
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= items.length);
    return nums.map((n) => items[n - 1].id);
  } finally {
    rl.close();
  }
}

/**
 * 为 Claude Code 生成 claude-* 别名。
 * Claude Code 的网关模型发现只保留 id 含 "claude"（大小写不敏感）的模型。
 */
function ensureClaudeAliases(cfg: ProxyConfig, models: ModelInfo[]): ModelInfo[] {
  const out: ModelInfo[] = [];
  const seen = new Set<string>();
  for (const m of models) {
    if (/claude/i.test(m.id)) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        out.push(m);
      }
      continue;
    }
    // 生成别名：claude-<provider>-<model>，去掉非法字符
    const alias = "claude-" + m.id.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
    cfg.aliases[alias] = m.id;
    if (!seen.has(alias)) {
      seen.add(alias);
      out.push({ ...m, id: alias });
    }
  }
  return out;
}

/** 交互式确认（默认 yes） */
async function confirmInteractive(question: string): Promise<boolean> {
  const { createPrompter } = await import("./prompt.ts");
  const rl = createPrompter();
  try {
    const ans = (await rl.ask(`${question} (y/n) [y]: `)).trim().toLowerCase();
    return ans === "" || ans === "y" || ans === "yes";
  } finally {
    rl.close();
  }
}

/** 刷新所有已开启 harness 的模型列表（provider 模型变动时调用） */
async function syncHarnesses(
  cfg: ProxyConfig,
  registry: Registry,
  opts: { promptUnsetDefault?: boolean } = {},
): Promise<void> {
  const baseUrl = `http://${cfg.host}:${cfg.port}`;
  const models = await collectAllModels(registry, { includeAliases: false });
  if (models.length === 0) {
    console.warn(t("models.none"));
    return;
  }
  console.log(t("models.fetched", { count: models.length }));
  let aliasesChanged = false;
  let cfgChanged = false;
  let prompter: { ask(q: string): Promise<string>; close(): void } | undefined;
  const ask = async (q: string): Promise<string> => {
    if (!prompter) {
      const { createPrompter } = await import("./prompt.ts");
      prompter = createPrompter();
    }
    return prompter.ask(q);
  };
  try {
    for (const h of listHarnesses()) {
      const hc = cfg.harnesses[h.id];
      if (!hc?.enabled) continue;
      if (!h.detect().installed) continue;
      let harnessModels = models;
      if (h.id === "claude-code") {
        const before = JSON.stringify(cfg.aliases);
        harnessModels = ensureClaudeAliases(cfg, models);
        if (JSON.stringify(cfg.aliases) !== before) aliasesChanged = true;
      }

      const ids = harnessModels.map((m) => m.id);
      const configuredDefault = hc.models?.default;
      const defaultMissing = Boolean(configuredDefault && !ids.includes(configuredDefault));
      const defaultUnset = !configuredDefault;
      const currentModel =
        configuredDefault && ids.includes(configuredDefault) ? configuredDefault : ids[0];
      const modelInfo = harnessModels.find((m) => m.id === currentModel);
      const levels = supportedThinkingLevels(h.id, modelInfo);
      const thinkingInvalid = Boolean(
        hc.defaultThinking && levels.length > 0 && !levels.includes(hc.defaultThinking),
      );
      const thinkingObsolete = Boolean(hc.defaultThinking && levels.length === 0);
      if (thinkingObsolete) {
        delete hc.defaultThinking;
        cfgChanged = true;
      }

      const needsPrompt =
        defaultMissing ||
        thinkingInvalid ||
        (opts.promptUnsetDefault && defaultUnset);
      if (needsPrompt && process.stdin.isTTY) {
        if (defaultMissing) {
          console.log(t("harness.defaultMissing", { name: h.displayName, model: configuredDefault ?? "" }));
        } else if (thinkingInvalid) {
          console.log(
            t("harness.defaultThinkingInvalid", {
              name: h.displayName,
              thinking: hc.defaultThinking ?? "",
              model: currentModel ?? "",
            }),
          );
        }
        const selection = await promptDefaultModel(ask, h, harnessModels, {
          model: currentModel,
          thinking: hc.defaultThinking,
        });
        if (selection) {
          hc.models = { ...(hc.models ?? {}), default: selection.model };
          if (selection.thinking) hc.defaultThinking = selection.thinking;
          else delete hc.defaultThinking;
          cfgChanged = true;
        }
      } else if (defaultMissing) {
        console.warn(
          t("harness.defaultMissingNonInteractive", {
            name: h.displayName,
            id: h.id,
            model: configuredDefault ?? "",
            fallback: ids[0] ?? "",
          }),
        );
      }

      h.apply({
        baseUrl,
        protocol: hc.protocol ?? h.protocols[0],
        models: harnessModels,
        profile: hc.profile,
        modelOverrides: hc.models,
        defaultThinking: hc.defaultThinking,
      });
      console.log(t("harness.synced", { name: h.displayName, count: harnessModels.length }));
    }
  } finally {
    prompter?.close();
  }
  if (aliasesChanged || cfgChanged) {
    saveConfig(cfg);
    registry.setAliases(cfg.aliases);
  }
}

/** 交互式选择 harness（返回 id） */
async function pickHarness(
  rl: { ask(q: string): Promise<string> },
  items: Array<{ id: string; displayName: string; status: string }>,
  prompt: string,
): Promise<string | undefined> {
  for (let i = 0; i < items.length; i++) {
    console.log(`  ${i + 1}. ${items[i].displayName}  [${items[i].status}]`);
  }
  const ans = (await rl.ask(`${prompt} [1]: `)).trim() || "1";
  const n = Number(ans);
  if (!Number.isInteger(n) || n < 1 || n > items.length) {
    console.log(t("harness.invalidChoice", { choice: ans }));
    return undefined;
  }
  return items[n - 1].id;
}

/** 交互式选择协议（返回协议 id） */
async function pickProtocol(
  rl: { ask(q: string): Promise<string> },
  name: string,
  protocols: string[],
): Promise<string> {
  if (protocols.length === 1) return protocols[0];
  console.log(`\n${t("init.protocolTitle", { name })}`);
  for (let i = 0; i < protocols.length; i++) console.log(`  ${i + 1}. ${protocols[i]}`);
  const ans = (await rl.ask(`${t("harness.pickProtocol", { name })} [1]: `)).trim() || "1";
  const idx = Number(ans) - 1;
  return idx >= 0 && idx < protocols.length ? protocols[idx] : protocols[0];
}

/** 交互式选择 dsh profile（返回 profile 名） */
async function pickProfile(
  rl: { ask(q: string): Promise<string> },
  name: string,
  note?: string,
): Promise<string | undefined> {
  const profiles = (note ?? "")
    .replace(/^profiles:\s*/, "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (profiles.length === 0) return undefined;
  if (profiles.length === 1) return profiles[0];
  console.log(`\n${t("init.dshProfiles", { profiles: profiles.join(", ") })}`);
  for (let i = 0; i < profiles.length; i++) console.log(`  ${i + 1}. ${profiles[i]}`);
  const ans = (await rl.ask(`${t("harness.pickProfile", { name })} [1]: `)).trim() || "1";
  const idx = Number(ans) - 1;
  return idx >= 0 && idx < profiles.length ? profiles[idx] : profiles[0];
}

/** 交互式选择 harness 的模型槽位（llm-gateway harness models [id]） */
async function pickHarnessModels(cfg: ProxyConfig, registry: Registry, idArg?: string): Promise<void> {
  const { createPrompter } = await import("./prompt.ts");
  const rl = createPrompter();
  try {
    // 1. 确定 harness
    let id = idArg;
    if (!id) {
      const enabled = listHarnesses().filter((h) => cfg.harnesses[h.id]?.enabled && h.modelSlots?.length);
      if (enabled.length === 0) {
        console.log(t("harness.modelsNoHarness"));
        return;
      }
      if (enabled.length === 1) {
        id = enabled[0].id;
      } else {
        for (let i = 0; i < enabled.length; i++) console.log(`  ${i + 1}. ${enabled[i].displayName}`);
        const ans = (await rl.ask(`${t("harness.modelsPickHarness")} [1]: `)).trim() || "1";
        const idx = Number(ans) - 1;
        id = enabled[idx]?.id ?? enabled[0].id;
      }
    }
    const h = getHarness(id);
    if (!h) {
      console.error(t("harness.unsupported", { id, supported: listHarnesses().map((x) => x.id).join(", ") }));
      process.exit(1);
    }
    if (!h.modelSlots?.length) {
      console.log(t("harness.modelsNotSupported", { name: h.displayName }));
      return;
    }

    // 2. 拉模型列表（claude-code 需要 claude-* 别名）
    let models = await collectAllModels(registry, { includeAliases: false });
    if (id === "claude-code") {
      models = ensureClaudeAliases(cfg, models);
      registry.setAliases(cfg.aliases);
    }
    const ids = models.map((m) => m.id);
    const hc = cfg.harnesses[id] ?? { enabled: false };
    const overrides = { ...(hc.models ?? {}) };

    // 3. 逐槽位选择
    console.log(`\n${t("harness.modelsTitle", { name: h.displayName })}`);
    for (const slot of h.modelSlots) {
      const current = overrides[slot] ?? "";
      console.log(`\n${t("harness.modelsSlot", { slot, model: current || t("harness.modelsAuto") })}`);
      for (let i = 0; i < ids.length; i++) {
        const mark = ids[i] === current ? "●" : "○";
        console.log(`  ${i + 1}. ${mark} ${ids[i]}`);
      }
      const ans = (await rl.ask(`${t("harness.modelsPick", { slot })}: `)).trim();
      if (!ans) continue; // 回车保留当前
      const n = Number(ans);
      if (Number.isInteger(n) && n >= 1 && n <= ids.length) {
        overrides[slot] = ids[n - 1];
      } else if (ids.includes(ans)) {
        overrides[slot] = ans; // 也允许直接输入模型 id
      } else {
        console.log(`  ⚠ invalid choice: ${ans}`);
      }
    }

    cfg.harnesses[id] = { ...hc, models: overrides };
    saveConfig(cfg);
    console.log(`\n${t("harness.modelsSaved", { name: h.displayName })}`);
  } finally {
    rl.close();
  }
}

/** 交互式选择 harness 的默认模型 / thinking（llm-gateway harness default [id]） */
async function pickHarnessDefault(
  cfg: ProxyConfig,
  registry: Registry,
  idArg?: string,
  flags: Record<string, string | boolean> = {},
): Promise<void> {
  const { createPrompter } = await import("./prompt.ts");
  const rl = createPrompter();
  try {
    // 1. 确定 harness
    let id = idArg;
    if (!id) {
      const enabled = listHarnesses().filter((h) => cfg.harnesses[h.id]?.enabled);
      if (enabled.length === 0) {
        console.log(t("harness.defaultNoHarness"));
        return;
      }
      if (enabled.length === 1) {
        id = enabled[0].id;
      } else {
        for (let i = 0; i < enabled.length; i++) console.log(`  ${i + 1}. ${enabled[i].displayName}`);
        const ans = (await rl.ask(`${t("harness.modelsPickHarness")} [1]: `)).trim() || "1";
        const idx = Number(ans) - 1;
        id = enabled[idx]?.id ?? enabled[0].id;
      }
    }
    const h = getHarness(id);
    if (!h) {
      console.error(t("harness.unsupported", { id, supported: listHarnesses().map((x) => x.id).join(", ") }));
      process.exit(1);
    }
    const hc = cfg.harnesses[id];
    if (!hc?.enabled) {
      console.log(t("harness.defaultNotEnabled", { name: h.displayName, id }));
      return;
    }
    if (!h.detect().installed) {
      console.error(t("harness.notInstalled", { name: h.displayName, path: h.detect().configPath ?? "" }));
      process.exit(1);
    }

    // 2. 拉模型列表（claude-code 需要 claude-* 别名）
    let models = await collectAllModels(registry, { includeAliases: false });
    if (id === "claude-code") {
      models = ensureClaudeAliases(cfg, models);
      registry.setAliases(cfg.aliases);
    }
    if (models.length === 0) {
      console.log(t("models.none"));
      return;
    }

    const currentModel = hc.models?.default;
    const currentThinking = hc.defaultThinking;
    const flagModel = typeof flags.model === "string" ? flags.model : undefined;
    const flagThinking = typeof flags.thinking === "string" ? flags.thinking : undefined;

    let selection: DefaultSelection | undefined;
    if (flagModel || flagThinking) {
      const ids = models.map((m) => m.id);
      const model =
        flagModel ?? (currentModel && ids.includes(currentModel) ? currentModel : ids[0]);
      if (!ids.includes(model)) {
        console.error(t("harness.defaultModelNotFound", { model }));
        process.exit(1);
      }
      const modelInfo = models.find((m) => m.id === model);
      const levels = supportedThinkingLevels(h.id, modelInfo);
      if (flagThinking && levels.length === 0) {
        console.error(t("harness.defaultNoThinking", { model }));
        process.exit(1);
      }
      if (flagThinking && !levels.includes(flagThinking)) {
        console.error(
          t("harness.defaultThinkingUnsupported", {
            thinking: flagThinking,
            model,
            available: levels.join(", "),
          }),
        );
        process.exit(1);
      }
      const thinking = flagThinking ?? resolveDefaultThinking(h.id, modelInfo, currentThinking);
      selection = { model, thinking };
    } else {
      selection = await promptDefaultModel((q) => rl.ask(q), h, models, {
        model: currentModel,
        thinking: currentThinking,
      });
    }
    if (!selection) return;

    const modelsMap = { ...(hc.models ?? {}), default: selection.model };
    const nextHc = { ...hc, models: modelsMap };
    if (selection.thinking) nextHc.defaultThinking = selection.thinking;
    else delete nextHc.defaultThinking;
    cfg.harnesses[id] = nextHc;
    saveConfig(cfg);

    h.apply({
      baseUrl: `http://${cfg.host}:${cfg.port}`,
      protocol: hc.protocol ?? h.protocols[0],
      models,
      profile: hc.profile,
      modelOverrides: modelsMap,
      defaultThinking: selection.thinking,
    });
    console.log(
      t("harness.defaultSaved", {
        name: h.displayName,
        model: selection.model,
        thinking: selection.thinking ? ` (${selection.thinking})` : "",
      }),
    );
  } finally {
    rl.close();
  }
}

async function main() {
  const { cmd, flags, rest } = parseArgs(process.argv.slice(2));
  if (cmd === "version" || cmd === "--version" || cmd === "-v") {
    console.log(`llm-gateway ${getVersion()}`);
    return;
  }
  // 先按配置设置语言（init 内部会重新选择）
  setLang(loadConfig().language);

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
          ? t("harness.status.notInstalled")
          : h.isProxied()
            ? t("harness.status.proxied")
            : t("harness.status.notProxied");
        const extra = hc?.enabled
          ? `  protocol=${hc.protocol ?? h.protocols[0]}${hc.profile ? ` profile=${hc.profile}` : ""}${hc.models?.default ? ` default=${hc.models.default}` : ""}${hc.defaultThinking ? ` thinking=${hc.defaultThinking}` : ""}`
          : "";
        console.log(`${h.id.padEnd(12)} ${h.displayName.padEnd(24)} [${status}]${extra}`);
        if (det.configPath) console.log(`${"".padEnd(12)} ${t("harness.config", { path: det.configPath })}`);
      }
      return;
    }

    if (sub === "enable") {
      let id = rest[1];
      let protocol = typeof flags.protocol === "string" ? flags.protocol : undefined;
      let profile = typeof flags.profile === "string" ? flags.profile : undefined;

      // 无 id 时交互式选择
      if (!id) {
        const { createPrompter } = await import("./prompt.ts");
        const rl = createPrompter();
        try {
          const installed = listHarnesses().filter((h) => h.detect().installed);
          if (installed.length === 0) {
            console.log(t("harness.noInstalled", { list: listHarnesses().map((h) => h.id).join(", ") }));
            return;
          }
          const items = installed.map((h) => {
            const hc = cfg.harnesses[h.id];
            const status = hc?.enabled
              ? t("harness.status.proxied")
              : h.isProxied()
                ? t("harness.status.proxied")
                : t("harness.status.notProxied");
            return { id: h.id, displayName: h.displayName, status };
          });
          console.log(`\n${t("harness.pickHarness")}:`);
          const picked = await pickHarness(rl, items, t("harness.pickHarness"));
          if (!picked) return;
          id = picked;
          const h = getHarness(picked)!;
          if (!protocol) protocol = await pickProtocol(rl, h.displayName, h.protocols);
          if (picked === "dsh" && !profile) profile = await pickProfile(rl, h.displayName, h.detect().note);
        } finally {
          rl.close();
        }
      }

      if (!isSupportedHarness(id)) {
        console.error(t("harness.unsupported", { id, supported: listHarnesses().map((h) => h.id).join(", ") }));
        console.error(t("harness.issueHint"));
        process.exit(1);
      }
      const h = getHarness(id)!;
      const det = h.detect();
      if (!det.installed) {
        console.error(t("harness.notInstalled", { name: h.displayName, path: det.configPath ?? "" }));
        process.exit(1);
      }
      protocol = protocol ?? h.protocols[0];
      if (!h.protocols.includes(protocol)) {
        console.error(
          t("harness.protocolUnsupported", {
            protocol,
            name: h.displayName,
            available: h.protocols.join(", "),
          }),
        );
        process.exit(1);
      }
      let models = await collectAllModels(registry, { includeAliases: false });
      if (id === "claude-code") {
        models = ensureClaudeAliases(cfg, models);
        registry.setAliases(cfg.aliases);
      }
      const existingHc = cfg.harnesses[id];
      let selection: DefaultSelection | undefined;
      if (process.stdin.isTTY && models.length > 0) {
        const { createPrompter } = await import("./prompt.ts");
        const rl = createPrompter();
        try {
          selection = await promptDefaultModel((q) => rl.ask(q), h, models, {
            model: existingHc?.models?.default,
            thinking: existingHc?.defaultThinking,
          });
        } finally {
          rl.close();
        }
      }
      const modelsMap = {
        ...(existingHc?.models ?? {}),
        ...(selection ? { default: selection.model } : {}),
      };
      const defaultThinking = selection?.thinking ?? existingHc?.defaultThinking;
      h.apply({
        baseUrl: `http://${cfg.host}:${cfg.port}`,
        protocol,
        models,
        profile,
        modelOverrides: modelsMap,
        defaultThinking,
      });
      cfg.harnesses[id] = {
        enabled: true,
        protocol,
        ...(profile ? { profile } : {}),
        ...(Object.keys(modelsMap).length > 0 ? { models: modelsMap } : {}),
        ...(defaultThinking ? { defaultThinking } : {}),
      };
      saveConfig(cfg);
      console.log(
        t("harness.enabled", {
          name: h.displayName,
          protocol,
          profile: profile ? t("init.profileSuffix", { profile }) : "",
        }),
      );
      return;
    }

    if (sub === "disable") {
      let id = rest[1];
      if (!id) {
        const { createPrompter } = await import("./prompt.ts");
        const rl = createPrompter();
        try {
          const enabled = listHarnesses().filter((h) => cfg.harnesses[h.id]?.enabled || h.isProxied());
          if (enabled.length === 0) {
            console.log(t("harness.noneEnabled"));
            return;
          }
          const items = enabled.map((h) => ({
            id: h.id,
            displayName: h.displayName,
            status: t("harness.status.proxied"),
          }));
          console.log(`\n${t("harness.pickDisable")}:`);
          const picked = await pickHarness(rl, items, t("harness.pickDisable"));
          if (!picked) return;
          id = picked;
        } finally {
          rl.close();
        }
      }
      if (!isSupportedHarness(id)) {
        console.error(t("harness.unsupported", { id, supported: listHarnesses().map((h) => h.id).join(", ") }));
        console.error(t("harness.issueHint"));
        process.exit(1);
      }
      const h = getHarness(id)!;
      h.restore();
      cfg.harnesses[id] = { ...(cfg.harnesses[id] ?? { enabled: false }), enabled: false };
      saveConfig(cfg);
      console.log(t("harness.disabled", { name: h.displayName }));
      return;
    }

    if (sub === "sync") {
      await syncHarnesses(cfg, registry, { promptUnsetDefault: true });
      return;
    }

    if (sub === "default") {
      await pickHarnessDefault(cfg, registry, rest[1], flags);
      return;
    }

    if (sub === "models") {
      await pickHarnessModels(cfg, registry, rest[1]);
      return;
    }

    console.error(t("harness.usage"));
    process.exit(1);
  }

  if (cmd === "config") {
    const cfg = loadConfig();
    if (rest[0] === "set" && rest[1] && rest[2] !== undefined) {
      const key = rest[1];
      const value = rest[2];
      if (key === "port") cfg.port = Number(value);
      else if (key === "host") cfg.host = value;
      else if (key === "language") cfg.language = value === "zh" ? "zh" : "en";
      else if (key === "providers.enabled") cfg.providers.enabled = value.split(",").filter(Boolean);
      else if (key === "adapters.enabled") cfg.adapters.enabled = value.split(",").filter(Boolean);
      else if (key === "providers.dirs") cfg.providers.dirs = value.split(",").filter(Boolean);
      else if (key === "adapters.dirs") cfg.adapters.dirs = value.split(",").filter(Boolean);
      else if (key === "logging.level") {
        if (value !== "debug" && value !== "info" && value !== "warn" && value !== "error") {
          console.error(t("config.invalidValue", { key, value, expected: "debug|info|warn|error" }));
          process.exit(1);
        }
        cfg.logging.level = value;
      } else if (key === "logging.retentionDays") {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 0) {
          console.error(
            t("config.invalidValue", { key, value, expected: "non-negative integer (0 = keep forever)" }),
          );
          process.exit(1);
        }
        cfg.logging.retentionDays = n;
      }
      else if (key.startsWith("harnesses.") && key.includes(".models.")) {
        // harnesses.<id>.models.<slot> = <model id>
        const [, hid, , slot] = key.split(".");
        if (!hid || !slot) {
          console.error(t("config.unknownKey", { key }));
          process.exit(1);
        }
        const hc = (cfg.harnesses[hid] ??= { enabled: false });
        hc.models = { ...(hc.models ?? {}), [slot]: value };
      } else if (key.startsWith("harnesses.") && key.endsWith(".defaultThinking")) {
        // harnesses.<id>.defaultThinking = <level>
        const [, hid] = key.split(".");
        if (!hid) {
          console.error(t("config.unknownKey", { key }));
          process.exit(1);
        }
        const hc = (cfg.harnesses[hid] ??= { enabled: false });
        hc.defaultThinking = value;
      } else {
        console.error(t("config.unknownKey", { key }));
        process.exit(1);
      }
      saveConfig(cfg);
      console.log(t("config.updated", { key, value }));
      return;
    }
    console.log(JSON.stringify(cfg, null, 2));
    console.log(`\n${t("config.file", { path: getConfigFile() })}`);
    return;
  }

  if (cmd === "plugins") {
    const sub = rest[0];
    const { cfg, registry, loaded, errors } = await buildRegistry();

    if (sub === "list" || !sub) {
      console.log("adapters:", registry.listAdapters().map((a) => a.id).join(", ") || "(none)");
      console.log("providers:", registry.listProviders().map((p) => p.id).join(", ") || "(none)");
      if (loaded.length) console.log(t("serve.loadedPlugins", { list: loaded.join(", ") }));
      if (errors.length) console.error(t("serve.pluginErrors", { errors: errors.join("\n  ") }));
      return;
    }

    if (sub === "enable" || sub === "disable") {
      const id = rest[1];
      // 无 id 时进入交互式选择
      if (!id) {
        const details = await scanPluginDetails(cfg);
        if (details.length === 0) {
          console.error(t("plugins.noneFound", { dirs: [...cfg.providers.dirs, ...cfg.adapters.dirs].join(", ") }));
          process.exit(1);
        }
        console.log(t("plugins.available"));
        const picked = await pickPlugins(details, t("plugins.pick"));
        if (picked.length === 0) {
          console.log(t("plugins.nothingPicked"));
          return;
        }
        for (const pid of picked) {
          const kind = details.find((d) => d.id === pid)!.kind;
          const list = cfg[kind].enabled;
          if (sub === "enable") {
            if (!list.includes(pid)) list.push(pid);
          } else {
            cfg[kind].enabled = list.filter((x) => x !== pid);
          }
          console.log(t(sub === "enable" ? "plugins.enabled" : "plugins.disabled", { id: pid, kind }));
        }
        saveConfig(cfg);
        if (sub === "enable" && picked.some((pid) => details.find((d) => d.id === pid)?.kind === "providers")) {
          const { registry: enabledRegistry } = await buildRegistry();
          await ensureProviderAuth(enabledRegistry, {
            interactive: Boolean(process.stdin.isTTY),
            confirm: confirmInteractive,
            stdinPaste: true,
          });
        }
        return;
      }
      // 扫描目录找到插件 id（不依赖 enabled 列表）
      const available = await scanPluginIds(cfg);
      const kind = available.providers.includes(id)
        ? "providers"
        : available.adapters.includes(id)
          ? "adapters"
          : null;
      if (!kind) {
        console.error(t("plugins.notFound", { id, dirs: [...cfg.providers.dirs, ...cfg.adapters.dirs].join(", ") }));
        process.exit(1);
      }
      const list = cfg[kind].enabled;
      if (sub === "enable") {
        if (!list.includes(id)) list.push(id);
        saveConfig(cfg);
        console.log(t("plugins.enabled", { id, kind }));
        if (kind === "providers") {
          const { registry: enabledRegistry } = await buildRegistry();
          await ensureProviderAuth(enabledRegistry, {
            interactive: Boolean(process.stdin.isTTY),
            confirm: confirmInteractive,
            stdinPaste: true,
          });
        }
      } else {
        cfg[kind].enabled = list.filter((x) => x !== id);
        saveConfig(cfg);
        console.log(t("plugins.disabled", { id, kind }));
      }
      return;
    }

    console.error(t("plugins.usage"));
    process.exit(1);
  }

  if (cmd === "login") {
    const { registry } = await buildRegistry();
    const id = rest[0];
    if (id) {
      const p = registry.getProvider(id);
      if (!p) {
        console.error(t("auth.providerNotFound", { id }));
        process.exit(1);
      }
      if (!p.auth?.login) {
        console.error(t("auth.noLoginFlow", { id }));
        process.exit(1);
      }
      await p.auth.login({ stdinPaste: true });
      return;
    }
    await ensureProviderAuth(registry, {
      interactive: true,
      confirm: confirmInteractive,
      stdinPaste: true,
    });
    return;
  }

  if (cmd === "models") {
    const { registry } = await buildRegistry();
    await ensureProviderAuth(registry, {
      interactive: Boolean(process.stdin.isTTY),
      confirm: confirmInteractive,
      stdinPaste: true,
    });
    for (const p of registry.listProviders()) {
      try {
        const models = await p.listModels();
        console.log(`\n[${p.id}]`);
        for (const m of models) console.log(`  ${m.id}  (ctx=${m.contextWindow}, max=${m.maxTokens})`);
      } catch (e) {
        console.error(
          t("models.fetchFailed", { id: p.id, error: e instanceof Error ? e.message : String(e) }),
        );
      }
    }
    return;
  }

  if (cmd === "start" || cmd === "restart") {
    const cfg = loadConfig();
    const host = typeof flags.host === "string" ? flags.host : cfg.host;
    const port = flags.port ? Number(flags.port) : cfg.port;
    if (cmd === "restart") {
      await stopDaemon();
    }
    // 首次启动 / 配置升级：先在前台跑完向导
    if (needsInit(cfg)) {
      const { registry } = await buildRegistry();
      console.log(`\n${t("serve.initPrompt")}`);
      await runInit(registry);
    } else {
      // 后台进程无法交互：在前台先完成 provider 鉴权
      const { registry } = await buildRegistry();
      await ensureProviderAuth(registry, {
        interactive: Boolean(process.stdin.isTTY),
        confirm: confirmInteractive,
        stdinPaste: true,
      });
    }
    const res = await startDaemon({ host, port });
    if (!res.ok) {
      console.error(t("daemon.startFailed", { error: res.error ?? "unknown" }));
      process.exit(1);
    }
    if (res.alreadyRunning) {
      console.log(t("daemon.alreadyRunning", { pid: res.pid ?? 0, host, port }));
    } else {
      console.log(t(cmd === "restart" ? "daemon.restarted" : "daemon.started", { pid: res.pid ?? 0, host, port }));
      console.log(t("daemon.statusLog", { path: getLogFile() }));
    }
    return;
  }

  if (cmd === "stop") {
    const res = await stopDaemon();
    if (!res.ok) {
      console.error(t("daemon.stopFailed", { error: res.error ?? "unknown" }));
      process.exit(1);
    }
    if (res.stopped) console.log(t("daemon.stopped", { pid: res.pid ?? 0 }));
    else console.log(t("daemon.notRunning"));
    return;
  }

  if (cmd === "status") {
    const st = await getStatus();
    if (!st.running) {
      console.log(t("daemon.statusStopped"));
      return;
    }
    console.log(t("daemon.statusRunning"));
    console.log(t("daemon.statusPid", { pid: st.pid ?? 0 }));
    console.log(t("daemon.statusUrl", { host: st.host ?? "", port: st.port ?? 0 }));
    if (st.startedAt) console.log(t("daemon.statusStartedAt", { time: st.startedAt }));
    if (st.health) {
      console.log(t("daemon.statusHealth", { status: st.health.status ?? "ok" }));
      console.log(t("daemon.statusAdapters", { list: (st.health.adapters ?? []).join(", ") || "(none)" }));
      console.log(t("daemon.statusProviders", { list: (st.health.providers ?? []).join(", ") || "(none)" }));
    } else {
      console.log(t("daemon.statusUnhealthy"));
    }
    console.log(t("daemon.statusLog", { path: st.logFile }));
    return;
  }

  if (cmd === "serve") {
    initLogging(loadConfig(), { file: true });
    const { cfg, registry, loaded, errors } = await buildRegistry();
    if (flags.port) cfg.port = Number(flags.port);
    if (flags.host) cfg.host = String(flags.host);
    if (errors.length) console.error(t("serve.pluginErrors", { errors: errors.join("\n  ") }));
    if (loaded.length) console.log(t("serve.loadedPlugins", { list: loaded.join(", ") }));

    // 首次启动 / 配置升级引导
    if (needsInit(cfg) && !flags["no-init"]) {
      console.log(`\n${t("serve.initPrompt")}`);
      await runInit(registry);
      const reloaded = loadConfig();
      Object.assign(cfg, reloaded);
      setLang(reloaded.language);
      initLogging(reloaded, { file: true });
    } else {
      // 确保插件目录存在（即使为空）
      ensurePluginDirs();
      // 检查 provider 鉴权（交互式提示登录）
      await ensureProviderAuth(registry, {
        interactive: Boolean(process.stdin.isTTY),
        confirm: confirmInteractive,
        stdinPaste: true,
      });
    }

    // 启动时拉取最新模型并同步已开启的 harness（模型可能已变动）
    await syncHarnesses(cfg, registry);

    const app = createApp(registry);
    serve({ fetch: app.fetch, hostname: cfg.host, port: cfg.port }, (info) => {
      // 记录 pid，便于 status/stop 管理（前台运行也可被 stop）
      writePidInfo({ pid: process.pid, host: cfg.host, port: info.port, startedAt: new Date().toISOString() });
      const cleanup = () => removePidFile();
      process.on("exit", cleanup);
      process.on("SIGINT", () => {
        cleanup();
        process.exit(0);
      });
      process.on("SIGTERM", () => {
        cleanup();
        process.exit(0);
      });
      console.log(t("serve.listening", { host: cfg.host, port: info.port }));
      console.log(t("serve.adapters", { list: registry.listAdapters().map((a) => a.id).join(", ") || "(none)" }));
      console.log(t("serve.providers", { list: registry.listProviders().map((p) => p.id).join(", ") || "(none)" }));
      console.log(t("serve.dataDir", { path: getDataDir() }));
    });
    return;
  }

  console.log(t("help.usage", { harnesses: listHarnesses().map((h) => h.id).join(", ") }));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
