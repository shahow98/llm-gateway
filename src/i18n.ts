/**
 * CLI 国际化（默认英文，init 时可选中文）
 *
 * 语言保存在 config.json 的 language 字段（"en" | "zh"）。
 */

export type Lang = "en" | "zh";

const MESSAGES: Record<Lang, Record<string, string>> = {
  en: {
    "init.title": "llm-gateway setup wizard",
    "init.port": "Listen port",
    "init.invalidPort": "Invalid port: {port}",
    "init.harnesses": "Harnesses available for proxying:",
    "init.harnessStatus.proxied": "proxied",
    "init.harnessStatus.installed": "installed",
    "init.harnessStatus.notInstalled": "not installed",
    "init.skip": "Skip (do not proxy any harness)",
    "init.pickHarnesses": "Select harnesses to proxy (comma-separated numbers, e.g. 1,3)",
    "init.keepProxy": "Keep {name} proxied?",
    "init.notInstalledSkip": "⚠ {name} is not installed, skipping.",
    "init.protocolTitle": "{name} protocol:",
    "init.pickProtocol": "Select protocol",
    "init.dshProfiles": "dsh profiles available: {profiles}",
    "init.pickProfile": "Select profile",
    "init.proxied": "✓ {name} proxied (protocol: {protocol}{profile})",
    "init.profileSuffix": ", profile: {profile}",
    "init.saved": "✓ Configuration saved to ~/.llm-gateway/config.json",
    "init.startHint": "  Start the server: llm-gateway serve",
    "init.language": "Language",
    "init.languageHint": "1. English  2. 中文",
    "init.dirsCreated": "✓ Created plugin directories:",
    "init.examplesCopied": "✓ Copied example plugins (not enabled by default):",
    "init.examplesHint": "  Edit config.json providers.enabled / adapters.enabled to enable them.",

    "harness.listHeader": "Harness status:",
    "harness.config": "config: {path}",
    "harness.status.notInstalled": "not installed",
    "harness.status.proxied": "proxied",
    "harness.status.notProxied": "not proxied",
    "harness.unsupported": "Unsupported harness \"{id}\". Supported: {supported}",
    "harness.issueHint": "To request support, open an issue: https://github.com/shahow98/llm-gateway/issues",
    "harness.notInstalled": "{name} is not installed ({path})",
    "harness.protocolUnsupported": "Protocol \"{protocol}\" is not supported by {name}. Available: {available}",
    "harness.enabled": "✓ {name} proxied (protocol: {protocol}{profile})",
    "harness.disabled": "✓ {name} restored to non-proxied state",
    "harness.synced": "✓ Refreshed {name} ({count} models)",
    "harness.usageEnable": "Usage: llm-gateway harness enable [pi|dsh|claude-code] [--protocol P] [--profile X]",
    "harness.usageDisable": "Usage: llm-gateway harness disable [pi|dsh|claude-code]",
    "harness.usage": "Usage: llm-gateway harness <list|enable|disable|sync|default|models>",
    "harness.pickHarness": "Select harness to enable",
    "harness.pickProtocol": "Select protocol for {name}",
    "harness.pickProfile": "Select profile for {name}",
    "harness.noInstalled": "No installed harness found. Install one of: {list}",
    "harness.pickDisable": "Select harness to disable",
    "harness.noneEnabled": "No harness is currently enabled",
    "harness.invalidChoice": "Invalid choice: {choice}",
    "harness.modelsTitle": "Model slots for {name}:",
    "harness.modelsSlot": "  {slot}: {model}",
    "harness.modelsPick": "Select model for {slot} (number, Enter to keep)",
    "harness.modelsSaved": "✓ Saved model mapping for {name}. Run `llm-gateway harness sync` to apply.",
    "harness.modelsNoHarness": "No harness enabled. Enable one first: llm-gateway harness enable <id>",
    "harness.modelsPickHarness": "Select harness",
    "harness.modelsNotSupported": "{name} has no configurable model slots",
    "harness.modelsAuto": "(auto)",
    "harness.defaultTitle": "Default model for {name}:",
    "harness.defaultPickModel": "Select default model (number or id, Enter to keep)",
    "harness.defaultThinkingTitle": "Thinking level for {model}:",
    "harness.defaultPickThinking": "Select thinking level (number or level, Enter to keep)",
    "harness.defaultSaved": "✓ Default model for {name}: {model}{thinking}",
    "harness.defaultNoHarness": "No harness enabled. Enable one first: llm-gateway harness enable <id>",
    "harness.defaultNotEnabled": "{name} is not enabled. Enable it first: llm-gateway harness enable {id}",
    "harness.defaultModelNotFound": "Model \"{model}\" not found in current model list",
    "harness.defaultThinkingUnsupported": "Model \"{model}\" does not support thinking level \"{thinking}\". Available: {available}",
    "harness.defaultNoThinking": "Model \"{model}\" does not support thinking levels",
    "harness.defaultMissing": "Default model \"{model}\" for {name} is no longer available. Please choose a new default.",
    "harness.defaultThinkingInvalid": "Thinking level \"{thinking}\" is not supported by {model} for {name}. Please choose again.",
    "harness.defaultMissingNonInteractive": "⚠ Default model \"{model}\" for {name} is no longer available; falling back to {fallback}. Run `llm-gateway harness default {id}` to choose a new default.",

    "config.updated": "Updated {key} = {value}",
    "config.unknownKey": "Unknown config key: {key}",
    "config.invalidValue": "Invalid value for {key}: {value} (expected: {expected})",
    "config.file": "Config file: {path}",

    "models.fetchFailed": "[{id}] Failed to fetch models: {error}",
    "models.fetched": "✓ Fetched {count} models",
    "models.none": "⚠ No models available. Check provider configuration / authentication.",

    "auth.loginPrompt": "Provider \"{id}\" is not logged in{reason}. Log in now?",
    "auth.loginSuccess": "✓ Provider \"{id}\" logged in",
    "auth.loginFailed": "✗ Provider \"{id}\" login failed: {error}",
    "auth.loginSkipped": "⚠ Skipped login for provider \"{id}\"",
    "auth.notAuthenticated": "⚠ Provider \"{id}\" is not logged in{reason}. Run `llm-gateway login {id}` to log in.",
    "auth.notAuthenticatedNoLogin": "⚠ Provider \"{id}\" is not logged in{reason} and does not provide a login flow.",
    "auth.providerNotFound": "Provider \"{id}\" not found or not enabled",
    "auth.noLoginFlow": "Provider \"{id}\" does not provide a login flow",

    "plugins.usage": "Usage: llm-gateway plugins [list|enable [id]|disable [id]]",
    "plugins.usageEnable": "Usage: llm-gateway plugins enable <id>",
    "plugins.notFound": "Plugin \"{id}\" not found in: {dirs}",
    "plugins.enabled": "✓ Enabled {kind}: {id}",
    "plugins.disabled": "✓ Disabled {kind}: {id}",
    "plugins.available": "Available plugins:",
    "plugins.pick": "Select plugins (comma-separated numbers)",
    "plugins.noneFound": "No plugins found in: {dirs}",
    "plugins.nothingPicked": "Nothing selected.",

    "serve.listening": "llm-gateway listening on http://{host}:{port}",
    "serve.adapters": "  adapters: {list}",
    "serve.providers": "  providers: {list}",
    "serve.dataDir": "  data dir: {path}",
    "serve.pluginErrors": "plugin errors:\n  {errors}",
    "serve.loadedPlugins": "loaded plugins: {list}",
    "serve.initPrompt": "First run or config version upgrade detected, starting setup wizard...",

    "daemon.started": "✓ llm-gateway started in background (pid {pid}) on http://{host}:{port}",
    "daemon.alreadyRunning": "llm-gateway is already running (pid {pid}) on http://{host}:{port}",
    "daemon.startFailed": "✗ Failed to start: {error}",
    "daemon.stopped": "✓ llm-gateway stopped (pid {pid})",
    "daemon.notRunning": "llm-gateway is not running",
    "daemon.stopFailed": "✗ Failed to stop: {error}",
    "daemon.statusRunning": "● running",
    "daemon.statusStopped": "○ stopped",
    "daemon.statusPid": "  pid: {pid}",
    "daemon.statusUrl": "  url: http://{host}:{port}",
    "daemon.statusStartedAt": "  started: {time}",
    "daemon.statusHealth": "  health: {status}",
    "daemon.statusAdapters": "  adapters: {list}",
    "daemon.statusProviders": "  providers: {list}",
    "daemon.statusUnhealthy": "  health: not responding",
    "daemon.statusLog": "  log: {path}",
    "daemon.restarted": "✓ llm-gateway restarted (pid {pid}) on http://{host}:{port}",
    "daemon.usage": "Usage: llm-gateway <start|stop|restart|status> [--port N] [--host H]",

    "help.usage": `llm-gateway — plugin-based local LLM gateway

Usage:
  llm-gateway serve [--port N] [--host H] [--no-init]  Start the server (foreground)
  llm-gateway start [--port N] [--host H]              Start in background
  llm-gateway stop                                     Stop background server
  llm-gateway restart [--port N] [--host H]            Restart background server
  llm-gateway status                                   Show background server status
  llm-gateway init                                     Interactive setup wizard
  llm-gateway harness list                             List harnesses and status
  llm-gateway harness enable <id> [--protocol P] [--profile X]
  llm-gateway harness disable <id>                     Disable proxy and restore config
  llm-gateway harness sync                             Refresh models for enabled harnesses
  llm-gateway harness default [id] [--model M] [--thinking L]
                                                       Pick default model / thinking level
  llm-gateway harness models [id]                      Pick model slots interactively
  llm-gateway config [get|set k v]                     View/modify config
  llm-gateway plugins [list|enable [id]|disable [id]]  List/enable/disable plugins (interactive if no id)
  llm-gateway login [provider]                         Log in to a provider (interactive if no id)
  llm-gateway models                                   List models
  llm-gateway version                                  Show version

Supported harnesses: {harnesses}
For other harnesses, open an issue: https://github.com/shahow98/llm-gateway/issues`,
  },

  zh: {
    "init.title": "llm-gateway 初始化向导",
    "init.port": "监听端口",
    "init.invalidPort": "无效端口: {port}",
    "init.harnesses": "可代理的 harness：",
    "init.harnessStatus.proxied": "已代理",
    "init.harnessStatus.installed": "已安装",
    "init.harnessStatus.notInstalled": "未安装",
    "init.skip": "跳过（不代理任何 harness）",
    "init.pickHarnesses": "选择要代理的 harness（逗号分隔编号，如 1,3）",
    "init.keepProxy": "保留 {name} 的代理？",
    "init.notInstalledSkip": "⚠ {name} 未检测到安装，跳过。",
    "init.protocolTitle": "{name} 协议选择：",
    "init.pickProtocol": "选择协议",
    "init.dshProfiles": "dsh 可用 profile：{profiles}",
    "init.pickProfile": "选择 profile",
    "init.proxied": "✓ {name} 已代理（协议: {protocol}{profile}）",
    "init.profileSuffix": ", profile: {profile}",
    "init.saved": "✓ 配置已保存到 ~/.llm-gateway/config.json",
    "init.startHint": "  启动服务：llm-gateway serve",
    "init.language": "语言",
    "init.languageHint": "1. English  2. 中文",
    "init.dirsCreated": "✓ 已创建插件目录：",
    "init.examplesCopied": "✓ 已复制示例插件（默认不启用）：",
    "init.examplesHint": "  编辑 config.json 的 providers.enabled / adapters.enabled 可启用。",

    "harness.listHeader": "Harness 状态：",
    "harness.config": "配置: {path}",
    "harness.status.notInstalled": "未安装",
    "harness.status.proxied": "已代理",
    "harness.status.notProxied": "未代理",
    "harness.unsupported": "暂不支持 harness \"{id}\"。当前支持: {supported}",
    "harness.issueHint": "如需支持，请到 https://github.com/shahow98/llm-gateway/issues 提 issue。",
    "harness.notInstalled": "{name} 未检测到安装（{path}）",
    "harness.protocolUnsupported": "协议 \"{protocol}\" 不被 {name} 支持。可选: {available}",
    "harness.enabled": "✓ {name} 已代理（协议: {protocol}{profile}）",
    "harness.disabled": "✓ {name} 已还原为未代理状态",
    "harness.synced": "✓ 已刷新 {name}（{count} 个模型）",
    "harness.usageEnable": "用法: llm-gateway harness enable [pi|dsh|claude-code] [--protocol P] [--profile X]",
    "harness.usageDisable": "用法: llm-gateway harness disable [pi|dsh|claude-code]",
    "harness.usage": "用法: llm-gateway harness <list|enable|disable|sync|default|models>",
    "harness.pickHarness": "选择要启用的 harness",
    "harness.pickProtocol": "为 {name} 选择协议",
    "harness.pickProfile": "为 {name} 选择 profile",
    "harness.noInstalled": "未检测到已安装的 harness。可安装：{list}",
    "harness.pickDisable": "选择要关闭的 harness",
    "harness.noneEnabled": "当前没有已启用的 harness",
    "harness.invalidChoice": "无效选择: {choice}",
    "harness.modelsTitle": "{name} 模型槽位：",
    "harness.modelsSlot": "  {slot}: {model}",
    "harness.modelsPick": "为 {slot} 选择模型（编号，回车保留当前）",
    "harness.modelsSaved": "✓ 已保存 {name} 的模型映射。运行 `llm-gateway harness sync` 生效。",
    "harness.modelsNoHarness": "没有已启用的 harness。先启用：llm-gateway harness enable <id>",
    "harness.modelsPickHarness": "选择 harness",
    "harness.modelsNotSupported": "{name} 没有可配置的模型槽位",
    "harness.modelsAuto": "（自动）",
    "harness.defaultTitle": "{name} 默认模型：",
    "harness.defaultPickModel": "选择默认模型（编号或模型 id，回车保留当前）",
    "harness.defaultThinkingTitle": "{model} 的 thinking 级别：",
    "harness.defaultPickThinking": "选择 thinking 级别（编号或级别，回车保留当前）",
    "harness.defaultSaved": "✓ 已设置 {name} 默认模型：{model}{thinking}",
    "harness.defaultNoHarness": "没有已启用的 harness。先启用：llm-gateway harness enable <id>",
    "harness.defaultNotEnabled": "{name} 未启用。先启用：llm-gateway harness enable {id}",
    "harness.defaultModelNotFound": "当前模型列表中没有模型 \"{model}\"",
    "harness.defaultThinkingUnsupported": "模型 \"{model}\" 不支持 thinking 级别 \"{thinking}\"。可选: {available}",
    "harness.defaultNoThinking": "模型 \"{model}\" 不支持 thinking 级别",
    "harness.defaultMissing": "{name} 的默认模型 \"{model}\" 已下线，请重新选择默认模型。",
    "harness.defaultThinkingInvalid": "{name} 的模型 {model} 不支持 thinking 级别 \"{thinking}\"，请重新选择。",
    "harness.defaultMissingNonInteractive": "⚠ {name} 的默认模型 \"{model}\" 已下线，暂时回退到 {fallback}。运行 `llm-gateway harness default {id}` 重新选择。",

    "config.updated": "已更新 {key} = {value}",
    "config.unknownKey": "未知配置项: {key}",
    "config.invalidValue": "{key} 的值无效: {value}（期望: {expected}）",
    "config.file": "配置文件: {path}",

    "models.fetchFailed": "[{id}] 获取模型失败: {error}",
    "models.fetched": "✓ 已获取 {count} 个模型",
    "models.none": "⚠ 没有可用模型，请检查 provider 配置或鉴权。",

    "auth.loginPrompt": "提供商 \"{id}\" 尚未登录{reason}。现在登录？",
    "auth.loginSuccess": "✓ 提供商 \"{id}\" 登录成功",
    "auth.loginFailed": "✗ 提供商 \"{id}\" 登录失败: {error}",
    "auth.loginSkipped": "⚠ 已跳过提供商 \"{id}\" 的登录",
    "auth.notAuthenticated": "⚠ 提供商 \"{id}\" 尚未登录{reason}。运行 `llm-gateway login {id}` 登录。",
    "auth.notAuthenticatedNoLogin": "⚠ 提供商 \"{id}\" 尚未登录{reason}，且未提供登录流程。",
    "auth.providerNotFound": "未找到提供商 \"{id}\" 或未启用",
    "auth.noLoginFlow": "提供商 \"{id}\" 未提供登录流程",

    "plugins.usage": "用法: llm-gateway plugins [list|enable [id]|disable [id]]",
    "plugins.usageEnable": "用法: llm-gateway plugins enable <id>",
    "plugins.notFound": "未找到插件 \"{id}\"（搜索目录: {dirs}）",
    "plugins.enabled": "✓ 已启用 {kind}: {id}",
    "plugins.disabled": "✓ 已禁用 {kind}: {id}",
    "plugins.available": "可用插件：",
    "plugins.pick": "选择插件（逗号分隔编号）",
    "plugins.noneFound": "未找到任何插件（搜索目录: {dirs}）",
    "plugins.nothingPicked": "未选择任何插件。",

    "serve.listening": "llm-gateway 已启动 http://{host}:{port}",
    "serve.adapters": "  adapters: {list}",
    "serve.providers": "  providers: {list}",
    "serve.dataDir": "  数据目录: {path}",
    "serve.pluginErrors": "插件错误:\n  {errors}",
    "serve.loadedPlugins": "已加载插件: {list}",
    "serve.initPrompt": "检测到首次启动或配置版本升级，进入初始化向导...",

    "daemon.started": "✓ llm-gateway 已在后台启动 (pid {pid}) http://{host}:{port}",
    "daemon.alreadyRunning": "llm-gateway 已在运行 (pid {pid}) http://{host}:{port}",
    "daemon.startFailed": "✗ 启动失败: {error}",
    "daemon.stopped": "✓ llm-gateway 已停止 (pid {pid})",
    "daemon.notRunning": "llm-gateway 未运行",
    "daemon.stopFailed": "✗ 停止失败: {error}",
    "daemon.statusRunning": "● 运行中",
    "daemon.statusStopped": "○ 已停止",
    "daemon.statusPid": "  pid: {pid}",
    "daemon.statusUrl": "  地址: http://{host}:{port}",
    "daemon.statusStartedAt": "  启动时间: {time}",
    "daemon.statusHealth": "  健康检查: {status}",
    "daemon.statusAdapters": "  adapters: {list}",
    "daemon.statusProviders": "  providers: {list}",
    "daemon.statusUnhealthy": "  健康检查: 无响应",
    "daemon.statusLog": "  日志: {path}",
    "daemon.restarted": "✓ llm-gateway 已重启 (pid {pid}) http://{host}:{port}",
    "daemon.usage": "用法: llm-gateway <start|stop|restart|status> [--port N] [--host H]",

    "help.usage": `llm-gateway — 插件化本地 LLM 网关

用法:
  llm-gateway serve [--port N] [--host H] [--no-init]  启动服务（前台）
  llm-gateway start [--port N] [--host H]              后台启动服务
  llm-gateway stop                                     停止后台服务
  llm-gateway restart [--port N] [--host H]            重启后台服务
  llm-gateway status                                   查看后台服务状态
  llm-gateway init                                     交互式初始化向导
  llm-gateway harness list                             列出 harness 及状态
  llm-gateway harness enable <id> [--protocol P] [--profile X]
  llm-gateway harness disable <id>                     关闭代理并还原配置
  llm-gateway harness sync                             刷新已开启 harness 的模型
  llm-gateway harness default [id] [--model M] [--thinking L]
                                                       选择默认模型 / thinking 级别
  llm-gateway harness models [id]                      交互式选择模型槽位
  llm-gateway config [get|set k v]                     查看/修改配置
  llm-gateway plugins [list|enable [id]|disable [id]]  列出/启用/禁用插件（无 id 时交互选择）
  llm-gateway login [provider]                         登录提供商（无 id 时交互选择）
  llm-gateway models                                   列出模型
  llm-gateway version                                  显示版本号

支持的 harness: {harnesses}
其他 harness 请到 https://github.com/shahow98/llm-gateway/issues 提 issue。`,
  },
};

let currentLang: Lang = "en";

export function setLang(lang: Lang): void {
  currentLang = lang === "zh" ? "zh" : "en";
}

export function getLang(): Lang {
  return currentLang;
}

export function t(key: string, params?: Record<string, string | number>): string {
  const table = MESSAGES[currentLang] ?? MESSAGES.en;
  let msg = table[key] ?? MESSAGES.en[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      msg = msg.replaceAll(`{${k}}`, String(v));
    }
  }
  return msg;
}
