/**
 * 交互式输入辅助
 *
 * 用行队列代替 readline/promises 的 rl.question：
 * 后者在 stdin 为管道（非 TTY）时会丢失缓冲的多行输入。
 */

import readline from "node:readline";

export interface Prompter {
  /** 打印问题并等待一行输入（EOF 时返回 ""） */
  ask(question: string): Promise<string>;
  close(): void;
}

export function createPrompter(): Prompter {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const queue: string[] = [];
  const waiters: Array<(line: string) => void> = [];
  let closed = false;

  rl.on("line", (line) => {
    const w = waiters.shift();
    if (w) w(line);
    else queue.push(line);
  });
  rl.on("close", () => {
    closed = true;
    while (waiters.length) waiters.shift()!("");
  });

  return {
    ask(question: string): Promise<string> {
      process.stdout.write(question);
      if (queue.length > 0) return Promise.resolve(queue.shift()!);
      if (closed) return Promise.resolve("");
      return new Promise((resolve) => waiters.push(resolve));
    },
    close() {
      rl.close();
    },
  };
}
