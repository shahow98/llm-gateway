/**
 * 交互式初始化向导（llm-gateway init）
 *
 * 引导用户：
 *   1. 选择语言（英文 / 中文）
 *   2. 配置端口
 *   3. 创建插件目录 + 复制示例插件（不启用）
 *   4. 选择要代理的 harness（pi / dsh / claude-code）
 *   5. 为每个 harness 选择协议（claude-code 固定 anthropic）
 *   6. 写入配置并应用代理
 */

import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import {
  CONFIG_VERSION,
  ensurePluginDirs,
  loadConfig,
  saveConfig,
  type ProxyConfig,
} from "./config.ts";
import { listHarnesses } from "./harnesses/index.ts";
import { promptDefaultModel } from "./harnesses/defaults.ts";
import { collectAllModels } from "./core/models.ts";
import { ensureProviderAuth } from "./core/auth.ts";
import type { Registry } from "./core/registry.ts";
import { setLang, t, type Lang } from "./i18n.ts";

export interface InitOptions {
  /** 非交互模式：使用默认值 */
  yes?: boolean;
}

async function ask(rl: readline.Interface, question: string, def: string): Promise<string> {
  const ans = (await rl.question(`${question} [${def}]: `)).trim();
  return ans || def;
}

async function askYesNo(rl: readline.Interface, question: string, def: boolean): Promise<boolean> {
  const ans = (await ask(rl, `${question} (y/n)`, def ? "y" : "n")).toLowerCase();
  return ans === "y" || ans === "yes";
}

export async function runInit(registry: Registry, opts: InitOptions = {}): Promise<ProxyConfig> {
  const cfg = loadConfig();
  const rl = readline.createInterface({ input, output });

  try {
    // 1. 语言选择（先于一切输出）
    console.log("\n=== llm-gateway setup / 初始化向导 ===\n");
    console.log("Language / 语言:");
    console.log("  1. English");
    console.log("  2. 中文");
    const langChoice = await ask(rl, "Select / 选择", cfg.language === "zh" ? "2" : "1");
    const lang: Lang = langChoice === "2" || langChoice.toLowerCase() === "zh" ? "zh" : "en";
    setLang(lang);
    cfg.language = lang;

    console.log(`\n=== ${t("init.title")} ===\n`);

    // 2. 端口
    const portStr = await ask(rl, t("init.port"), String(cfg.port));
    const port = Number(portStr);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new Error(t("init.invalidPort", { port: portStr }));
    }
    cfg.port = port;
    const baseUrl = `http://${cfg.host}:${cfg.port}`;

    // 3. 创建插件目录 + 复制示例
    const { dirs, examples } = ensurePluginDirs();
    if (dirs.length > 0) {
      console.log(`\n${t("init.dirsCreated")}`);
      for (const d of dirs) console.log(`  ${d}`);
    }
    if (examples.length > 0) {
      console.log(`\n${t("init.examplesCopied")}`);
      for (const e of examples) console.log(`  ${e}`);
      console.log(t("init.examplesHint"));
    }

    // 3.5 检查 provider 鉴权（有 provider 时引导登录）
    await ensureProviderAuth(registry, {
      interactive: true,
      confirm: (q) => askYesNo(rl, q, true),
      stdinPaste: false,
    });

    // 4. 选择 harness
    console.log(`\n${t("init.harnesses")}`);
    const harnesses = listHarnesses();
    for (let i = 0; i < harnesses.length; i++) {
      const h = harnesses[i];
      const det = h.detect();
      const status = det.installed
        ? h.isProxied()
          ? t("init.harnessStatus.proxied")
          : t("init.harnessStatus.installed")
        : t("init.harnessStatus.notInstalled");
      console.log(`  ${i + 1}. ${h.displayName}  [${status}]${det.note ? ` (${det.note})` : ""}`);
    }
    console.log(`  0. ${t("init.skip")}`);

    const choice = await ask(rl, `\n${t("init.pickHarnesses")}`, "0");
    const picked = new Set(
      choice
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= harnesses.length),
    );

    // 5. 逐个配置
    const models = await collectAllModels(registry, { includeAliases: false });
    if (models.length === 0) console.warn(t("models.none"));
    else console.log(t("models.fetched", { count: models.length }));
    for (let i = 0; i < harnesses.length; i++) {
      const h = harnesses[i];
      if (!picked.has(i + 1)) {
        if (cfg.harnesses[h.id]?.enabled) {
          const keep = await askYesNo(rl, t("init.keepProxy", { name: h.displayName }), false);
          if (!keep) {
            h.restore();
            cfg.harnesses[h.id] = { enabled: false };
          }
        }
        continue;
      }

      const det = h.detect();
      if (!det.installed) {
        console.log(`\n${t("init.notInstalledSkip", { name: h.displayName })}`);
        continue;
      }

      // 协议选择
      let protocol = h.protocols[0];
      if (h.protocols.length > 1) {
        console.log(`\n${t("init.protocolTitle", { name: h.displayName })}`);
        for (let j = 0; j < h.protocols.length; j++) {
          console.log(`  ${j + 1}. ${h.protocols[j]}`);
        }
        const p = await ask(rl, t("init.pickProtocol"), "1");
        const idx = Number(p) - 1;
        if (idx >= 0 && idx < h.protocols.length) protocol = h.protocols[idx];
      }

      // dsh profile 选择
      let profile: string | undefined;
      if (h.id === "dsh") {
        const note = det.note ?? "";
        const profiles = note.replace(/^profiles:\s*/, "").split(",").map((s) => s.trim()).filter(Boolean);
        if (profiles.length > 0) {
          console.log(`\n${t("init.dshProfiles", { profiles: profiles.join(", ") })}`);
          profile = await ask(rl, t("init.pickProfile"), profiles[0]);
        }
      }

      // Claude Code 需要 claude-* 别名（其网关模型发现只保留 id 含 claude 的模型）
      let harnessModels = models;
      if (h.id === "claude-code") {
        harnessModels = models.map((m) => {
          if (/claude/i.test(m.id)) return m;
          const alias = "claude-" + m.id.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
          cfg.aliases[alias] = m.id;
          return { ...m, id: alias };
        });
      }

      const existingHc = cfg.harnesses[h.id];
      const selection = await promptDefaultModel((q) => rl.question(q), h, harnessModels, {
        model: existingHc?.models?.default,
        thinking: existingHc?.defaultThinking,
      });
      const modelsMap = {
        ...(existingHc?.models ?? {}),
        ...(selection ? { default: selection.model } : {}),
      };
      const defaultThinking = selection?.thinking ?? existingHc?.defaultThinking;
      h.apply({
        baseUrl,
        protocol,
        models: harnessModels,
        profile,
        modelOverrides: modelsMap,
        defaultThinking,
      });
      cfg.harnesses[h.id] = {
        enabled: true,
        protocol,
        ...(profile ? { profile } : {}),
        ...(Object.keys(modelsMap).length > 0 ? { models: modelsMap } : {}),
        ...(defaultThinking ? { defaultThinking } : {}),
      };
      console.log(
        t("init.proxied", {
          name: h.displayName,
          protocol,
          profile: profile ? t("init.profileSuffix", { profile }) : "",
        }),
      );
    }

    cfg.configVersion = CONFIG_VERSION;
    saveConfig(cfg);
    console.log(`\n${t("init.saved")}`);
    console.log(t("init.startHint"));
    return cfg;
  } finally {
    rl.close();
  }
}
