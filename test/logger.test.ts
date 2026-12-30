import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  cleanupOldLogs,
  configureLogger,
  getDailyLogFile,
  logger,
  resetLogger,
  writeErrorDump,
} from "../src/core/logger.ts";
import { getVersion, loadConfig } from "../src/config.ts";

const tmpDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-logger-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  resetLogger();
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("logger", () => {
  it("writes daily log file and filters by level", () => {
    const dir = makeTempDir();
    configureLogger({ dir, fileEnabled: true, consoleEnabled: false, level: "info" });
    logger.debug("hidden-debug");
    logger.info("visible-info");
    logger.warn("visible-warn");
    const file = getDailyLogFile();
    expect(fs.existsSync(file)).toBe(true);
    const content = fs.readFileSync(file, "utf8");
    expect(content).toContain("visible-info");
    expect(content).toContain("visible-warn");
    expect(content).not.toContain("hidden-debug");

    configureLogger({ level: "debug" });
    logger.debug("now-visible-debug");
    expect(fs.readFileSync(file, "utf8")).toContain("now-visible-debug");
  });

  it("cleans up logs and error dumps older than retentionDays", () => {
    const dir = makeTempDir();
    const errorsDir = path.join(dir, "errors");
    fs.mkdirSync(errorsDir, { recursive: true });
    const oldLog = path.join(dir, "gateway-2020-01-01.log");
    const newLog = path.join(dir, "gateway-2099-01-01.log");
    const oldDump = path.join(errorsDir, "error-old.json");
    const newDump = path.join(errorsDir, "error-new.json");
    for (const f of [oldLog, newLog, oldDump, newDump]) fs.writeFileSync(f, "x");
    const oldTime = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    fs.utimesSync(oldLog, oldTime, oldTime);
    fs.utimesSync(oldDump, oldTime, oldTime);

    const removed = cleanupOldLogs(7, dir);
    expect(removed.sort()).toEqual([oldDump, oldLog].sort());
    expect(fs.existsSync(newLog)).toBe(true);
    expect(fs.existsSync(newDump)).toBe(true);
  });

  it("retentionDays 0 keeps logs forever", () => {
    const dir = makeTempDir();
    const oldLog = path.join(dir, "gateway-2020-01-01.log");
    fs.writeFileSync(oldLog, "x");
    const oldTime = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000);
    fs.utimesSync(oldLog, oldTime, oldTime);
    expect(cleanupOldLogs(0, dir)).toEqual([]);
    expect(fs.existsSync(oldLog)).toBe(true);
  });

  it("writeErrorDump records full request body and redacts sensitive headers", () => {
    const dir = makeTempDir();
    configureLogger({ dir, fileEnabled: true, consoleEnabled: false });
    const file = writeErrorDump({
      method: "POST",
      path: "/v1/chat/completions",
      model: "srdcloud/GLM-5.3",
      provider: "srdcloud",
      modelId: "GLM-5.3",
      status: 500,
      headers: {
        authorization: "Bearer secret-token",
        "x-api-key": "secret-key",
        "content-type": "application/json",
      },
      body: { model: "srdcloud/GLM-5.3", messages: [{ role: "user", content: "hello" }] },
      error: new Error("upstream failed"),
      partialResponse: "data: partial",
    });
    expect(file).toBeTruthy();
    const dump = JSON.parse(fs.readFileSync(file!, "utf8"));
    expect(dump.method).toBe("POST");
    expect(dump.path).toBe("/v1/chat/completions");
    expect(dump.provider).toBe("srdcloud");
    expect(dump.body.messages[0].content).toBe("hello");
    expect(dump.headers.authorization).toBe("[REDACTED]");
    expect(dump.headers["x-api-key"]).toBe("[REDACTED]");
    expect(dump.headers["content-type"]).toBe("application/json");
    expect(dump.error.message).toBe("upstream failed");
    expect(dump.error.stack).toContain("upstream failed");
    expect(dump.partialResponse).toBe("data: partial");
  });

  it("writeErrorDump is a no-op when file logging is disabled", () => {
    resetLogger();
    expect(
      writeErrorDump({ method: "POST", path: "/v1/chat/completions", body: {}, error: new Error("x") }),
    ).toBeNull();
  });
});

describe("config logging", () => {
  it("uses defaults when logging config is missing", () => {
    const home = makeTempDir();
    const origHome = process.env.HOME;
    const origProfile = process.env.USERPROFILE;
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    try {
      const cfg = loadConfig();
      expect(cfg.logging).toEqual({ level: "info", retentionDays: 7 });
    } finally {
      if (origHome === undefined) delete process.env.HOME;
      else process.env.HOME = origHome;
      if (origProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = origProfile;
    }
  });

  it("reads logging config and falls back on invalid values", () => {
    const home = makeTempDir();
    const origHome = process.env.HOME;
    const origProfile = process.env.USERPROFILE;
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    try {
      const dir = path.join(home, ".llm-gateway");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, "config.json"),
        JSON.stringify({ logging: { level: "debug", retentionDays: 30 } }),
      );
      expect(loadConfig().logging).toEqual({ level: "debug", retentionDays: 30 });

      fs.writeFileSync(
        path.join(dir, "config.json"),
        JSON.stringify({ logging: { level: "verbose", retentionDays: -1 } }),
      );
      expect(loadConfig().logging).toEqual({ level: "info", retentionDays: 7 });
    } finally {
      if (origHome === undefined) delete process.env.HOME;
      else process.env.HOME = origHome;
      if (origProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = origProfile;
    }
  });

  it("getVersion returns package version", () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8"));
    expect(getVersion()).toBe(pkg.version);
  });
});
