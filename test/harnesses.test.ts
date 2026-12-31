import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import type { ModelInfo } from "../src/core/ir.ts";

const models: ModelInfo[] = [
  {
    id: "srdcloud/GLM-5.3-TokenPlan",
    displayName: "GLM-5.3",
    contextWindow: 256000,
    maxTokens: 16000,
    capabilities: {
      vision: false,
      tools: true,
      thinking: {
        switchable: false,
        efforts: ["low", "high"],
        effortMap: { off: null, minimal: "low", low: "low", medium: "low", high: "high", xhigh: "high", max: "max" },
      },
    },
  },
  {
    id: "srdcloud/DeepSeek-V4.1-Flash-1214-TokenPlan",
    displayName: "DeepSeek-V4.1-Flash-1214",
    contextWindow: 256000,
    maxTokens: 16000,
    capabilities: { vision: true, tools: true, thinking: { switchable: true, efforts: ["low", "high"] } },
  },
];

let tmpHome: string;
let origHome: string | undefined;

beforeEach(() => {
  origHome = process.env.HOME;
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "gw-harness-"));
  process.env.HOME = tmpHome;
  // os.homedir() on Windows uses USERPROFILE
  process.env.USERPROFILE = tmpHome;
});

afterEach(() => {
  if (origHome === undefined) delete process.env.HOME;
  else process.env.HOME = origHome;
  fs.rmSync(tmpHome, { recursive: true, force: true });
});

describe("harness default helpers", () => {
  it("derives supported thinking levels per harness", async () => {
    const { supportedThinkingLevels, resolveDefaultThinking, resolveDefaultModel } = await import(
      "../src/harnesses/defaults.ts"
    );
    // GLM: effortMap 中 off 为 null，dsh 不暴露 off
    expect(supportedThinkingLevels("pi", models[0])).toEqual([
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(supportedThinkingLevels("dsh", models[0])).toEqual([
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    // 没有 effortMap 时 pi 默认 off..high，dsh 回退到 efforts
    expect(supportedThinkingLevels("pi", models[1])).toEqual(["off", "minimal", "low", "medium", "high"]);
    expect(supportedThinkingLevels("dsh", models[1])).toEqual(["low", "high"]);
    expect(supportedThinkingLevels("claude-code", models[0])).toEqual([]);

    expect(resolveDefaultThinking("pi", models[0], "xhigh")).toBe("xhigh");
    expect(resolveDefaultThinking("pi", models[0], "off")).toBe("medium");
    expect(resolveDefaultThinking("dsh", models[1], "max")).toBe("high");
    expect(resolveDefaultThinking("claude-code", models[0], "high")).toBeUndefined();

    expect(resolveDefaultModel(models, "srdcloud/DeepSeek-V4.1-Flash-1214-TokenPlan")).toEqual({
      id: "srdcloud/DeepSeek-V4.1-Flash-1214-TokenPlan",
      missing: false,
    });
    expect(resolveDefaultModel(models, "srdcloud/gone")).toEqual({
      id: "srdcloud/GLM-5.3-TokenPlan",
      missing: true,
    });
  });

  it("promptDefaultModel picks model and thinking", async () => {
    const { promptDefaultModel } = await import("../src/harnesses/defaults.ts");
    const { piHarness } = await import("../src/harnesses/pi.ts");
    const answers = ["2", "3"];
    const selection = await promptDefaultModel(
      async () => answers.shift() ?? "",
      piHarness,
      models,
      { model: models[0].id, thinking: "low" },
    );
    expect(selection).toEqual({
      model: "srdcloud/DeepSeek-V4.1-Flash-1214-TokenPlan",
      thinking: "low",
    });
  });
});

describe("pi harness", () => {
  it("apply writes provider and restore reverts", async () => {
    const { piHarness } = await import("../src/harnesses/pi.ts");
    const dir = path.join(tmpHome, ".pi", "agent");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "models.json");
    fs.writeFileSync(file, JSON.stringify({ providers: { other: { baseUrl: "x" } } }, null, 2));

    expect(piHarness.detect().installed).toBe(true);
    expect(piHarness.isProxied()).toBe(false);

    piHarness.apply({ baseUrl: "http://127.0.0.1:3456", protocol: "openai-chat", models });
    expect(piHarness.isProxied()).toBe(true);

    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(data.providers["llm-gateway"].baseUrl).toBe("http://127.0.0.1:3456/pi/v1");
    expect(data.providers["llm-gateway"].api).toBe("openai-completions");
    expect(data.providers["llm-gateway"].models).toHaveLength(2);
    expect(data.providers["llm-gateway"].models[1].input).toEqual(["text", "image"]);
    expect(data.providers["llm-gateway"].models[0].contextWindow).toBe(256000);
    // effortMap 透传给 pi 的 thinkingLevelMap
    expect(data.providers["llm-gateway"].models[0].thinkingLevelMap).toEqual(models[0].capabilities.thinking.effortMap);
    expect(data.providers["llm-gateway"].models[1].thinkingLevelMap).toBeUndefined();
    // 原有 provider 保留
    expect(data.providers.other).toEqual({ baseUrl: "x" });

    // 默认模型 / thinking 写入 settings.json
    const settingsFile = path.join(dir, "settings.json");
    const settings = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
    expect(settings.defaultProvider).toBe("llm-gateway");
    expect(settings.defaultModel).toBe("srdcloud/GLM-5.3-TokenPlan");
    expect(settings.defaultThinkingLevel).toBe("medium");

    piHarness.restore();
    expect(piHarness.isProxied()).toBe(false);
    const after = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(after.providers["llm-gateway"]).toBeUndefined();
    expect(after.providers.other).toEqual({ baseUrl: "x" });
    const settingsAfter = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
    expect(settingsAfter.defaultProvider).toBeUndefined();
    expect(settingsAfter.defaultModel).toBeUndefined();
    expect(settingsAfter.defaultThinkingLevel).toBeUndefined();
  });

  it("honors default model / thinking and falls back when model missing", async () => {
    const { piHarness } = await import("../src/harnesses/pi.ts");
    const dir = path.join(tmpHome, ".pi", "agent");
    fs.mkdirSync(dir, { recursive: true });
    const settingsFile = path.join(dir, "settings.json");
    fs.writeFileSync(
      settingsFile,
      JSON.stringify({ defaultProvider: "other", defaultModel: "old", defaultThinkingLevel: "low", theme: "dark" }),
    );

    piHarness.apply({
      baseUrl: "http://127.0.0.1:3456",
      protocol: "openai-chat",
      models,
      modelOverrides: { default: "srdcloud/DeepSeek-V4.1-Flash-1214-TokenPlan" },
      defaultThinking: "high",
    });
    let settings = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
    expect(settings.defaultProvider).toBe("llm-gateway");
    expect(settings.defaultModel).toBe("srdcloud/DeepSeek-V4.1-Flash-1214-TokenPlan");
    expect(settings.defaultThinkingLevel).toBe("high");
    expect(settings.theme).toBe("dark");

    // 配置的模型不存在 → 回退到第一个模型，thinking 也回退到该模型支持的级别
    piHarness.apply({
      baseUrl: "http://127.0.0.1:3456",
      protocol: "openai-chat",
      models,
      modelOverrides: { default: "srdcloud/gone" },
      defaultThinking: "off",
    });
    settings = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
    expect(settings.defaultModel).toBe("srdcloud/GLM-5.3-TokenPlan");
    expect(settings.defaultThinkingLevel).toBe("medium");

    piHarness.restore();
    const restored = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
    expect(restored.defaultProvider).toBe("other");
    expect(restored.defaultModel).toBe("old");
    expect(restored.defaultThinkingLevel).toBe("low");
    expect(restored.theme).toBe("dark");
  });

  it("anthropic protocol uses baseUrl without /v1", async () => {
    const { piHarness } = await import("../src/harnesses/pi.ts");
    const dir = path.join(tmpHome, ".pi", "agent");
    fs.mkdirSync(dir, { recursive: true });
    piHarness.apply({ baseUrl: "http://127.0.0.1:3456", protocol: "anthropic-messages", models });
    const data = JSON.parse(fs.readFileSync(path.join(dir, "models.json"), "utf8"));
    expect(data.providers["llm-gateway"].baseUrl).toBe("http://127.0.0.1:3456/pi");
    expect(data.providers["llm-gateway"].api).toBe("anthropic-messages");
    piHarness.restore();
  });
});

describe("claude-code harness", () => {
  it("apply writes env and restore reverts", async () => {
    const { claudeCodeHarness } = await import("../src/harnesses/claude-code.ts");
    const dir = path.join(tmpHome, ".claude");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "settings.json");
    fs.writeFileSync(
      file,
      JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://api.deepseek.com/anthropic", OTHER: "1" } }, null, 2),
    );

    expect(claudeCodeHarness.detect().installed).toBe(true);
    expect(claudeCodeHarness.isProxied()).toBe(false);

    claudeCodeHarness.apply({ baseUrl: "http://127.0.0.1:3456", protocol: "anthropic-messages", models });
    expect(claudeCodeHarness.isProxied()).toBe(true);

    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(data.env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:3456/claude-code");
    expect(data.env.ANTHROPIC_AUTH_TOKEN).toBe("llm-gateway");
    expect(data.env.ANTHROPIC_MODEL).toBe("srdcloud/GLM-5.3-TokenPlan");
    expect(data.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe("srdcloud/DeepSeek-V4.1-Flash-1214-TokenPlan");
    expect(data.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBe("256000");
    expect(data.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY).toBe("1");
    expect(data.env.OTHER).toBe("1");

    claudeCodeHarness.restore();
    expect(claudeCodeHarness.isProxied()).toBe(false);
    const after = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(after.env.ANTHROPIC_BASE_URL).toBe("https://api.deepseek.com/anthropic");
    expect(after.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(after.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBeUndefined();
    expect(after.env.OTHER).toBe("1");
  });

  it("honors modelOverrides and falls back when model missing", async () => {
    const { claudeCodeHarness } = await import("../src/harnesses/claude-code.ts");
    const dir = path.join(tmpHome, ".claude");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "settings.json");
    fs.writeFileSync(file, JSON.stringify({ env: {} }, null, 2));

    claudeCodeHarness.apply({
      baseUrl: "http://127.0.0.1:3456",
      protocol: "anthropic-messages",
      models,
      modelOverrides: { haiku: "srdcloud/DeepSeek-V4.1-Flash-1214-TokenPlan" },
    });
    let data = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(data.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe("srdcloud/DeepSeek-V4.1-Flash-1214-TokenPlan");

    // 不存在的模型 → 回退自动分配
    claudeCodeHarness.apply({
      baseUrl: "http://127.0.0.1:3456",
      protocol: "anthropic-messages",
      models,
      modelOverrides: { haiku: "srdcloud/gone" },
    });
    data = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(data.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe("srdcloud/GLM-5.3-TokenPlan");
    claudeCodeHarness.restore();
  });

  it("removes invalid AUTO_COMPACT_WINDOW below 100k", async () => {
    const { claudeCodeHarness } = await import("../src/harnesses/claude-code.ts");
    const dir = path.join(tmpHome, ".claude");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "settings.json");
    fs.writeFileSync(file, JSON.stringify({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "92000" } }, null, 2));

    claudeCodeHarness.apply({ baseUrl: "http://127.0.0.1:3456", protocol: "anthropic-messages", models });
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(data.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBeUndefined();

    claudeCodeHarness.restore();
    const after = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(after.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("92000");
  });
});

describe("dsh harness", () => {
  it("apply writes cordis.patch.yml and restore reverts", async () => {
    const { dshHarness } = await import("../src/harnesses/dsh.ts");
    const dir = path.join(tmpHome, ".dsh", "profiles", "desktop");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "cordis.patch.yml");
    fs.writeFileSync(
      file,
      `- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers: {}
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: srdcloud-direct
    model: OldModel
`,
    );

    expect(dshHarness.detect().installed).toBe(true);
    expect(dshHarness.isProxied()).toBe(false);

    dshHarness.apply({ baseUrl: "http://127.0.0.1:3456", protocol: "openai-chat", models, profile: "desktop" });
    expect(dshHarness.isProxied()).toBe(true);

    const doc = YAML.parse(fs.readFileSync(file, "utf8"));
    const llm = doc.find((e: any) => e.id === "llm-pi-ai");
    expect(llm.config.providers["llm-gateway"].baseURL).toBe("http://127.0.0.1:3456/dsh/v1");
    expect(llm.config.providers["llm-gateway"].api).toBe("openai-completions");
    expect(llm.config.providers["llm-gateway"].headers).toEqual({ Authorization: "Bearer llm-gateway" });
    expect(llm.config.providers["llm-gateway"].models).toHaveLength(2);
    // 推理模型 maxTokens 下限 64000，避免 16000 被 reasoning 吃光
    expect(llm.config.providers["llm-gateway"].models[0].maxTokens).toBe(64000);
    expect(llm.config.providers["llm-gateway"].models[1].maxTokens).toBe(64000);
    // effortMap 中的别名级别（如 xhigh）也要暴露给 dsh，否则 dsh 会拒绝该 effort
    expect(llm.config.providers["llm-gateway"].models[0].reasoningEfforts).toEqual({
      minimal: "minimal",
      low: "low",
      medium: "medium",
      high: "high",
      xhigh: "xhigh",
      max: "max",
    });
    // 没有 effortMap 时回退到 efforts 列表
    expect(llm.config.providers["llm-gateway"].models[1].reasoningEfforts).toEqual({
      low: "low",
      high: "high",
    });
    const def = doc.find((e: any) => e.id === "agent-default-model");
    expect(def.config.provider).toBe("llm-gateway");
    expect(def.config.model).toBe("srdcloud/GLM-5.3-TokenPlan");
    expect(def.config.reasoningEffort).toBe("high");

    dshHarness.restore();
    expect(dshHarness.isProxied()).toBe(false);
    const after = YAML.parse(fs.readFileSync(file, "utf8"));
    const llm2 = after.find((e: any) => e.id === "llm-pi-ai");
    expect(llm2.config.providers["llm-gateway"]).toBeUndefined();
    const def2 = after.find((e: any) => e.id === "agent-default-model");
    expect(def2.config.provider).toBe("srdcloud-direct");
    expect(def2.config.model).toBe("OldModel");
    expect(def2.config.reasoningEffort).toBeUndefined();
  });

  it("honors default model / thinking and falls back when model missing", async () => {
    const { dshHarness } = await import("../src/harnesses/dsh.ts");
    const dir = path.join(tmpHome, ".dsh", "profiles", "desktop");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "cordis.patch.yml");
    fs.writeFileSync(
      file,
      `- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers: {}
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: srdcloud-direct
    model: OldModel
    reasoningEffort: max
`,
    );

    dshHarness.apply({
      baseUrl: "http://127.0.0.1:3456",
      protocol: "openai-chat",
      models,
      profile: "desktop",
      modelOverrides: { default: "srdcloud/DeepSeek-V4.1-Flash-1214-TokenPlan" },
      defaultThinking: "low",
    });
    let doc = YAML.parse(fs.readFileSync(file, "utf8"));
    let def = doc.find((e: any) => e.id === "agent-default-model");
    expect(def.config.model).toBe("srdcloud/DeepSeek-V4.1-Flash-1214-TokenPlan");
    expect(def.config.reasoningEffort).toBe("low");

    // 配置的模型不存在 → 回退到第一个模型；不支持的 thinking 回退到模型默认
    dshHarness.apply({
      baseUrl: "http://127.0.0.1:3456",
      protocol: "openai-chat",
      models,
      profile: "desktop",
      modelOverrides: { default: "srdcloud/gone" },
      defaultThinking: "off",
    });
    doc = YAML.parse(fs.readFileSync(file, "utf8"));
    def = doc.find((e: any) => e.id === "agent-default-model");
    expect(def.config.model).toBe("srdcloud/GLM-5.3-TokenPlan");
    expect(def.config.reasoningEffort).toBe("high");

    dshHarness.restore();
    const after = YAML.parse(fs.readFileSync(file, "utf8"));
    const def2 = after.find((e: any) => e.id === "agent-default-model");
    expect(def2.config.provider).toBe("srdcloud-direct");
    expect(def2.config.model).toBe("OldModel");
    expect(def2.config.reasoningEffort).toBe("max");
  });
});
