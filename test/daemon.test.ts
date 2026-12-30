import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let tmpHome: string;
let origHome: string | undefined;
let origProfile: string | undefined;

beforeEach(() => {
  origHome = process.env.HOME;
  origProfile = process.env.USERPROFILE;
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "gw-daemon-"));
  process.env.HOME = tmpHome;
  process.env.USERPROFILE = tmpHome;
});

afterEach(() => {
  if (origHome === undefined) delete process.env.HOME;
  else process.env.HOME = origHome;
  if (origProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = origProfile;
  fs.rmSync(tmpHome, { recursive: true, force: true });
});

describe("daemon pid file", () => {
  it("write/read/remove pid info", async () => {
    const { readPidInfo, writePidInfo, removePidFile, getPidFile } = await import("../src/daemon.ts");
    expect(readPidInfo()).toBeNull();
    writePidInfo({ pid: 12345, host: "127.0.0.1", port: 3456, startedAt: "2026-01-01T00:00:00.000Z" });
    expect(fs.existsSync(getPidFile())).toBe(true);
    const info = readPidInfo();
    expect(info?.pid).toBe(12345);
    expect(info?.port).toBe(3456);
    removePidFile();
    expect(readPidInfo()).toBeNull();
  });

  it("isAlive detects current process and dead pid", async () => {
    const { isAlive } = await import("../src/daemon.ts");
    expect(isAlive(process.pid)).toBe(true);
    expect(isAlive(999999)).toBe(false);
  });

  it("getStatus reports not running without pid file", async () => {
    const { getStatus } = await import("../src/daemon.ts");
    const st = await getStatus();
    expect(st.running).toBe(false);
    expect(st.logFile).toContain("gateway-");
    expect(st.logFile).toContain(".log");
  });

  it("stopDaemon is a no-op when not running", async () => {
    const { stopDaemon } = await import("../src/daemon.ts");
    const res = await stopDaemon();
    expect(res.ok).toBe(true);
    expect(res.stopped).toBe(false);
  });
});
