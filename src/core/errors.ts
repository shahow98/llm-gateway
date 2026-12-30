/**
 * 错误分类与状态码提取
 *
 * provider 插件可以通过以下任一方式让 gateway 返回正确的 HTTP 状态码：
 *   - 抛出 ProviderError（推荐）
 *   - 在普通 Error 上附加 `status` / `statusCode` 字段
 *
 * 未携带状态码的错误按 500 处理；客户端主动断开连接的错误会被识别为
 * client abort，不写错误转储。
 */

export interface ProviderErrorOptions {
  /** 上游 HTTP 状态码（4xx 会原样返回给客户端，5xx 作为上游错误返回） */
  status?: number;
  /** 错误类型，默认按状态码推断 */
  type?: string;
  /** 是否可重试（供 provider 内部或后续重试逻辑使用） */
  retryable?: boolean;
  cause?: unknown;
}

export class ProviderError extends Error {
  status?: number;
  type: string;
  retryable: boolean;

  constructor(message: string, opts: ProviderErrorOptions = {}) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "ProviderError";
    this.status = opts.status;
    this.type = opts.type ?? defaultErrorType(opts.status);
    this.retryable = opts.retryable ?? false;
  }
}

function defaultErrorType(status?: number): string {
  if (status !== undefined && status >= 400 && status < 500) return "invalid_request_error";
  if (status !== undefined && status >= 500) return "upstream_error";
  return "gateway_error";
}

/** 从错误（及其 cause 链）中提取 4xx/5xx 状态码 */
export function getErrorStatus(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const e = err as Record<string, unknown>;
  for (const key of ["status", "statusCode"]) {
    const value = e[key];
    if (typeof value === "number" && value >= 400 && value < 600) return value;
  }
  if (e.cause !== undefined) return getErrorStatus(e.cause);
  return undefined;
}

/** 返回给客户端的 HTTP 状态码：优先使用上游状态码，否则 500 */
export function errorStatus(err: unknown): number {
  return getErrorStatus(err) ?? 500;
}

/** 返回给客户端的错误类型 */
export function errorType(err: unknown): string {
  const status = getErrorStatus(err);
  if (status !== undefined && status >= 400 && status < 500) return "invalid_request_error";
  if (err instanceof ProviderError) return err.type;
  if (status !== undefined && status >= 500) return "upstream_error";
  return "gateway_error";
}

/**
 * 判断错误是否由下游客户端断开连接导致。
 * @hono/node-server 在客户端断开时会把 abort reason 设为
 * "Client connection prematurely closed."，并通过 request signal 传播。
 */
export function isClientAbort(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (err instanceof Error) {
    if (err.name === "AbortError") return true;
    if (err.message.toLowerCase().includes("client connection prematurely closed")) return true;
  }
  return false;
}
