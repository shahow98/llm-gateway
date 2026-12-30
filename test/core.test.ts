import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Registry, discoverPluginsInDir, loadPluginsFromDirs } from "../src/core/registry.ts";
import { collectResponse } from "../src/core/pipeline.ts";
import { collectAllModels } from "../src/core/models.ts";
import type { IREvent, IRRequest, ModelInfo } from "../src/core/ir.ts";
import type { Provider } from "../src/core/registry.ts";

const echoProvider: Provider = {
  id: "echo",
  async listModels(): Promise<ModelInfo[]> {
    return [
      {
        id: "echo-1",
        contextWindow: 1000,
        maxTokens: 100,
        capabilities: { vision: false, tools: true, thinking: { switchable: false, efforts: [] } },
      },
    ];
  },
  async *chat(req: IRRequest): AsyncIterable<IREvent> {
    const text = req.messages[0]?.content[0]?.type === "text" ? req.messages[0].content[0].text : "";
    yield { type: "message_start", id: "e1", model: req.model };
    yield { type: "content_block_start", index: 0, block: { type: "text", text: "" } };
    yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: `echo:${text}` } };
    yield { type: "content_block_stop", index: 0 };
    yield { type: "message_delta", stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 2 } };
    yield { type: "message_stop" };
  },
};

describe("registry", () => {
  it("resolves provider by prefix", async () => {
    const r = new Registry();
    r.registerProvider(echoProvider);
    const res = await r.resolveProvider("echo/echo-1");
    expect(res?.provider.id).toBe("echo");
    expect(res?.modelId).toBe("echo-1");
  });

  it("resolves provider by model scan", async () => {
    const r = new Registry();
    r.registerProvider(echoProvider);
    const res = await r.resolveProvider("echo-1");
    expect(res?.provider.id).toBe("echo");
  });

  it("returns null for unknown model", async () => {
    const r = new Registry();
    r.registerProvider(echoProvider);
    expect(await r.resolveProvider("nope")).toBeNull();
  });
});

describe("collectAllModels", () => {
  it("includes aliases by default and can exclude them", async () => {
    const r = new Registry();
    r.registerProvider(echoProvider);
    r.setAliases({ "claude-echo-echo-1": "echo/echo-1" });

    const withAliases = await collectAllModels(r);
    expect(withAliases.map((m) => m.id)).toEqual(["echo/echo-1", "claude-echo-echo-1"]);

    const withoutAliases = await collectAllModels(r, { includeAliases: false });
    expect(withoutAliases.map((m) => m.id)).toEqual(["echo/echo-1"]);
  });
});

describe("collectResponse", () => {
  it("aggregates events into IRResponse", async () => {
    const events = echoProvider.chat(
      {
        irVersion: "1.0",
        model: "echo-1",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      },
      {},
    );
    const resp = await collectResponse(events, "echo-1");
    expect(resp.id).toBe("e1");
    expect(resp.content[0]).toEqual({ type: "text", text: "echo:hi" });
    expect(resp.stopReason).toBe("end_turn");
    expect(resp.usage.outputTokens).toBe(2);
  });
});

describe("plugin discovery", () => {
  const pluginSource = (id: string) =>
    `export default { id: ${JSON.stringify(id)}, async listModels() { return []; }, async *chat() {} };\n`;

  function makeTempDir(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), "llm-gateway-plugins-"));
  }

  it("discovers flat files and folder plugins with explicit entries", async () => {
    const root = makeTempDir();
    try {
      fs.writeFileSync(path.join(root, "flat.mjs"), pluginSource("flat"));

      // <folder>/<folder>.mjs 入口；同目录辅助脚本不应被导入
      const srd = path.join(root, "srdcloud");
      fs.mkdirSync(srd);
      fs.writeFileSync(path.join(srd, "srdcloud.mjs"), pluginSource("srdcloud"));
      fs.writeFileSync(
        path.join(srd, "srdcloud-login.mjs"),
        `throw new Error("helper must not be imported");\n`,
      );

      // index.mjs 入口
      const idx = path.join(root, "with-index");
      fs.mkdirSync(idx);
      fs.writeFileSync(path.join(idx, "index.mjs"), pluginSource("with-index"));

      // package.json main 入口
      const pkg = path.join(root, "with-pkg");
      fs.mkdirSync(pkg);
      fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ main: "lib/entry.mjs" }));
      fs.mkdirSync(path.join(pkg, "lib"));
      fs.writeFileSync(path.join(pkg, "lib", "entry.mjs"), pluginSource("with-pkg"));

      const { plugins, errors } = await discoverPluginsInDir(root);
      expect(errors).toEqual([]);
      expect(plugins.map((p) => p.id).sort()).toEqual(["flat", "srdcloud", "with-index", "with-pkg"]);
      expect(plugins.find((p) => p.id === "srdcloud")?.file).toBe(path.join(srd, "srdcloud.mjs"));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("falls back to scanning folder files and skips helpers without id", async () => {
    const root = makeTempDir();
    try {
      const dir = path.join(root, "custom");
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, "helper.mjs"), `export const helper = 1;\n`);
      fs.writeFileSync(path.join(dir, "provider.mjs"), pluginSource("custom"));

      const { plugins, errors } = await discoverPluginsInDir(root);
      expect(errors).toEqual([]);
      expect(plugins.map((p) => p.id)).toEqual(["custom"]);
      expect(plugins[0].file).toBe(path.join(dir, "provider.mjs"));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("reports an error for a folder with no plugin entry", async () => {
    const root = makeTempDir();
    try {
      const dir = path.join(root, "empty");
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, "helper.mjs"), `export const helper = 1;\n`);

      const { plugins, errors } = await discoverPluginsInDir(root);
      expect(plugins).toEqual([]);
      expect(errors.length).toBe(1);
      expect(errors[0]).toContain("未找到插件入口");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("ignores hidden files and folders such as .git", async () => {
    const root = makeTempDir();
    try {
      const dir = path.join(root, "srdcloud");
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, "srdcloud.mjs"), pluginSource("srdcloud"));
      fs.mkdirSync(path.join(dir, ".git"));
      fs.writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
      fs.writeFileSync(path.join(root, ".hidden.mjs"), `throw new Error("must not import");\n`);

      const { plugins, errors } = await discoverPluginsInDir(root);
      expect(errors).toEqual([]);
      expect(plugins.map((p) => p.id)).toEqual(["srdcloud"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("loadPluginsFromDirs registers enabled folder plugins", async () => {
    const root = makeTempDir();
    try {
      const dir = path.join(root, "srdcloud");
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, "srdcloud.mjs"), pluginSource("srdcloud"));
      fs.writeFileSync(path.join(dir, "srdcloud-login.mjs"), `export const noop = true;\n`);

      const registry = new Registry();
      const { loaded, errors } = await loadPluginsFromDirs(registry, [], [root], [], ["srdcloud"]);
      expect(errors).toEqual([]);
      expect(loaded).toEqual(["provider:srdcloud"]);
      expect(registry.getProvider("srdcloud")?.id).toBe("srdcloud");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("ensureProviderAuth", () => {
  function makeProvider(id: string, auth?: Provider["auth"]): Provider {
    return {
      id,
      async listModels() {
        return [];
      },
      async *chat() {},
      ...(auth ? { auth } : {}),
    };
  }

  it("skips providers that are already authenticated", async () => {
    const r = new Registry();
    let loginCalls = 0;
    let confirmCalls = 0;
    r.registerProvider(
      makeProvider("ok", {
        status: () => ({ authenticated: true }),
        login: async () => {
          loginCalls++;
        },
      }),
    );
    const { ensureProviderAuth } = await import("../src/core/auth.ts");
    const res = await ensureProviderAuth(r, {
      interactive: true,
      confirm: async () => {
        confirmCalls++;
        return true;
      },
    });
    expect(res).toEqual([{ id: "ok", authenticated: true }]);
    expect(loginCalls).toBe(0);
    expect(confirmCalls).toBe(0);
  });

  it("prompts and logs in when unauthenticated", async () => {
    const r = new Registry();
    let authenticated = false;
    let loginCalls = 0;
    let loginOpts: unknown;
    r.registerProvider(
      makeProvider("needs-login", {
        status: () => ({ authenticated, message: "no credentials" }),
        login: async (opts) => {
          loginCalls++;
          loginOpts = opts;
          authenticated = true;
        },
      }),
    );
    const { ensureProviderAuth } = await import("../src/core/auth.ts");
    const res = await ensureProviderAuth(r, {
      interactive: true,
      confirm: async () => true,
      stdinPaste: false,
    });
    expect(loginCalls).toBe(1);
    expect(loginOpts).toEqual({ stdinPaste: false });
    expect(res).toEqual([{ id: "needs-login", authenticated: true, loggedIn: true }]);
  });

  it("does not log in when user declines or non-interactive", async () => {
    const r = new Registry();
    let loginCalls = 0;
    r.registerProvider(
      makeProvider("needs-login", {
        status: () => ({ authenticated: false }),
        login: async () => {
          loginCalls++;
        },
      }),
    );
    const { ensureProviderAuth } = await import("../src/core/auth.ts");
    const declined = await ensureProviderAuth(r, {
      interactive: true,
      confirm: async () => false,
    });
    expect(declined).toEqual([{ id: "needs-login", authenticated: false }]);
    const nonInteractive = await ensureProviderAuth(r, { interactive: false });
    expect(nonInteractive).toEqual([{ id: "needs-login", authenticated: false }]);
    expect(loginCalls).toBe(0);
  });

  it("ignores providers without auth hook", async () => {
    const r = new Registry();
    r.registerProvider(makeProvider("plain"));
    const { ensureProviderAuth } = await import("../src/core/auth.ts");
    const res = await ensureProviderAuth(r, { interactive: true, confirm: async () => true });
    expect(res).toEqual([]);
  });
});
