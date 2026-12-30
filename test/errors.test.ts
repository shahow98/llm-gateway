import { describe, it, expect } from "vitest";
import {
  ProviderError,
  errorStatus,
  errorType,
  getErrorStatus,
  isClientAbort,
} from "../src/core/errors.ts";

describe("errors", () => {
  it("extracts status from ProviderError, plain errors and cause chain", () => {
    expect(getErrorStatus(new ProviderError("x", { status: 424 }))).toBe(424);

    const plain = new Error("x") as Error & { status?: number };
    plain.status = 502;
    expect(getErrorStatus(plain)).toBe(502);

    const wrapped = new Error("outer", { cause: plain });
    expect(getErrorStatus(wrapped)).toBe(502);

    expect(getErrorStatus(new Error("x"))).toBeUndefined();
  });

  it("maps status and type", () => {
    expect(errorStatus(new ProviderError("x", { status: 424 }))).toBe(424);
    expect(errorType(new ProviderError("x", { status: 424 }))).toBe("invalid_request_error");

    expect(errorStatus(new ProviderError("x", { status: 502 }))).toBe(502);
    expect(errorType(new ProviderError("x", { status: 502 }))).toBe("upstream_error");

    expect(errorStatus(new Error("x"))).toBe(500);
    expect(errorType(new Error("x"))).toBe("gateway_error");
  });

  it("detects client aborts by signal, name or hono abort reason", () => {
    const ac = new AbortController();
    expect(isClientAbort(new Error("x"), ac.signal)).toBe(false);
    ac.abort();
    expect(isClientAbort(new Error("x"), ac.signal)).toBe(true);

    expect(isClientAbort(new Error("Client connection prematurely closed."))).toBe(true);
    expect(isClientAbort(Object.assign(new Error("x"), { name: "AbortError" }))).toBe(true);
    expect(isClientAbort(new Error("upstream failed"))).toBe(false);
  });
});
