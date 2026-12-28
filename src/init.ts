/**
 * 交互式初始化向导（llm-gateway init）
 *
 * 引导用户：
 *   1. 配置端口
 *   2. 选择要代理的 harness（pi / dsh / claude-code）
 *   3. 为每个 harness 选择协议（claude-code 固定 anthropic）
 *   4. 写入配置并应用代理
 */

import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { CONFIG_VERSION, loadConfig, saveConfig, type ProxyConfig } from "./config.ts";
import { listHarnesses } from "./harnesses/index.ts";
import { collectAllModels } from "./core/models.ts";
import type { Registry } from "./core/registry.ts";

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
    console.log("\n=== llm-gateway 初始化向导 ===\n");

    // 1. 端口
    const portStr = await ask(rl, "监听端口", String(cfg.port));
    const port = Number(portStr);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new Error(`无效端口: ${portStr}`);
    }
    cfg.port = port;
    const baseUrl = `http://${cfg.host}:${cfg.port}`;

    // 2. 选择 harness
    console.log("\n可代理的 harness：");
    const harnesses = listHarnesses();
    for (let i = 0; i < harnesses.length; i++) {
      const h = harnesses[i];
      const det = h.detect();
      const status = det.installed ? (h.isProxied() ? "已代理" : "已安装") : "未安装";
      console.log(`  ${i + 1}. ${h.displayName}  [${status}]${det.note ? ` (${det.note})` : ""}`);
    }
    console.log("  0. 跳过（不代理任何 harness）");

    const choice = await ask(rl, "\n选择要代理的 harness（逗号分隔编号，如 1,3）", "0");
    const picked = new Set(
      choice
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= harnesses.length),
    );

    // 3. 逐个配置
    const models = await collectAllModels(registry);
    for (let i = 0; i < harnesses.length; i++) {
      const h = harnesses[i];
      if (!picked.has(i + 1)) {
        // 未选中：若之前已代理，询问是否还原
        if (cfg.harnesses[h.id]?.enabled) {
          const keep = await askYesNo(rl, `保留 ${h.displayName} 的代理？`, false);
          if (!keep) {
            h.restore();
            cfg.harnesses[h.id] = { enabled: false };
          }
        }
        continue;
      }

      const det = h.detect();
      if (!det.installed) {
        console.log(`\n⚠ ${h.displayName} 未检测到安装，跳过。`);
        continue;
      }

      // 协议选择
      let protocol = h.protocols[0];
      if (h.protocols.length > 1) {
        console.log(`\n${h.displayName} 协议选择：`);
        for (let j = 0; j < h.protocols.length; j++) {
          console.log(`  ${j + 1}. ${h.protocols[j]}`);
        }
        const p = await ask(rl, "选择协议", "1");
        const idx = Number(p) - 1;
        if (idx >= 0 && idx < h.protocols.length) protocol = h.protocols[idx];
      }

      // dsh profile 选择
      let profile: string | undefined;
      if (h.id === "dsh") {
        const note = det.note ?? "";
        const profiles = note.replace(/^profiles:\s*/, "").split(",").map((s) => s.trim()).filter(Boolean);
        if (profiles.length > 0) {
          console.log(`\ndsh 可用 profile：${profiles.join(", ")}`);
          profile = await ask(rl, "选择 profile", profiles[0]);
        }
      }

      h.apply({ baseUrl, protocol, models, profile });
      cfg.harnesses[h.id] = { enabled: true, protocol, ...(profile ? { profile } : {}) };
      console.log(`✓ ${h.displayName} 已代理（协议: ${protocol}${profile ? `, profile: ${profile}` : ""}）`);
    }

    cfg.configVersion = CONFIG_VERSION;
    saveConfig(cfg);
    console.log(`\n✓ 配置已保存到 ~/.llm-gateway/config.json`);
    console.log(`  启动服务：llm-gateway serve\n`);
    return cfg;
  } finally {
    rl.close();
  }
}
