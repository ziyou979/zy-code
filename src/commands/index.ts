// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
import { tSync } from '../i18n/index.js'
import { COMMAND_DESCRIPTION_I18N_KEYS } from './descriptionI18n.js'
import { isBgSession } from '../services/session/concurrentSessions.js'
import { isInternalBuild } from '../services/infra/envUtils.js'
import addDir from './add-dir/index.js'
import background from './background/index.js'
import goal from './goal/index.js'
import powerup from './powerup/index.js'
import autofixPr from './autofix-pr/index.js'
import backfillSessions from './backfill-sessions/index.js'
import btw from './btw/index.js'
import issue from './issue/index.js'
import feedback from './feedback/index.js'
import clear from './clear/index.js'
import color from './color/index.js'
import copy from './copy/index.js'
import desktop from './desktop/index.js'
import compact from './compact/index.js'
import config from './config/index.js'
import { context, contextNonInteractive } from './context/index.js'
// /cost 已合并为 /usage 的别名，不再独立注册
import diff from './diff/index.js'
import ctx_viz from './ctx-viz/index.js'
import doctor from './doctor/index.js'
import memory from './memory/index.js'
import help from './help/index.js'
import ide from './ide/index.js'
import init from './init.js'
import initVerifiers from './initVerifiers.js'
import keybindings from './keybindings/index.js'
import login from './login/index.js'
import logout from './logout/index.js'
import installGitHubApp from './install-github-app/index.js'
import installSlackApp from './install-slack-app/index.js'
import breakCache from './break-cache/index.js'
import mcp from './mcp/index.js'
import mobile from './mobile/index.js'
import onboarding from './onboarding/index.js'
import pr_comments from './pr-comments/index.js'
import releaseNotes from './release-notes/index.js'
import rename, { renameLocal } from './rename/index.js'
import resume from './resume/index.js'
import share from './share/index.js'
import skills from './skills/index.js'
import status from './status/index.js'
import tasks from './tasks/index.js'
import tools from './tools/index.js'
import bughunter from './bughunter/index.js'
import terminalSetup from './terminal-setup/index.js'
import tui from './tui/index.js'
import usage from './usage/index.js'
import theme from './theme/index.js'
import vim from './vim/index.js'
import { feature } from 'bun:bundle'
/* eslint-enable @typescript-eslint/no-require-imports */
import thinkback from './thinkback/index.js'
import thinkbackPlay from './thinkback-play/index.js'
import permissions from './permissions/index.js'
import plan from './plan/index.js'
import hooks from './hooks/index.js'
import files from './files/index.js'
import branch from './branch/index.js'
import agents from './agents/index.js'
import plugin from './plugin/index.js'
import reloadPlugins from './reload-plugins/index.js'
import reloadSkills from './reload-skills/index.js'
import reloadTools from './reload-tools/index.js'
import autoMode from './auto-mode/index.js'
import rewind from './rewind/index.js'
import heapDump from './heapdump/index.js'
import mem from './mem/index.js'
import mockLimits from './mock-limits/index.js'
import version from './version.js'
import summary from './summary/index.js'
import { resetLimits, resetLimitsNonInteractive } from './reset-limits/index.js'
import antTrace from './ant-trace/index.js'
import perfIssue from './perf-issue/index.js'
import sandboxToggle from './sandbox-toggle/index.js'
import chrome from './chrome/index.js'
import stickers from './stickers/index.js'
import { logError } from '../services/infra/log.js'
import { toError } from '../utils/errors.js'
import { logForDebugging } from '../services/infra/debug.js'
import { clearSkillCaches, getDynamicSkills, getSkillDirCommands } from '../skills/loadSkillsDir.js'
import { getBundledSkills } from '../skills/bundledSkills.js'
import { getBuiltinPluginSkillCommands } from '../services/plugins/builtinRegistry.js'
import {
  clearPluginCommandCache,
  clearPluginSkillsCache,
  getPluginCommands,
  getPluginSkills,
} from '../services/plugins/loadPluginCommands.js'
import memoize from 'lodash-es/memoize.js'

import env from './env/index.js'
import exit from './exit/index.js'
import exportCommand from './export/index.js'
import model, { modelLocal } from './model/index.js'
import tag from './tag/index.js'
import outputStyle from './output-style/index.js'
import upgrade from './upgrade/index.js'
import rateLimitOptions from './rate-limit-options/index.js'
import statusline from './statusline/index.js'
import effort, { effortLocal } from './effort/index.js'
import oauthRefresh from './oauth-refresh/index.js'
import debugToolCall from './debug-tool-call/index.js'
import { getSettingSourceName } from '../services/settings/constants.js'
import { type Command, getCommandName, isCommandEnabled } from './types.js'
// 死代码消除：条件导入
/* eslint-disable @typescript-eslint/no-require-imports */
let proactive: Command | null = null
if (feature('PROACTIVE')) {
  proactive = require('./proactive.js').default as Command
} else if (feature('KAIROS')) {
  proactive = require('./proactive.js').default as Command
}

let briefCommand: Command | null = null
if (feature('KAIROS')) {
  briefCommand = require('./brief.js').default as Command
} else if (feature('KAIROS_BRIEF')) {
  briefCommand = require('./brief.js').default as Command
}

const assistantCommand = feature('KAIROS') ? require('./assistant/index.js').default : null
const voiceCommand = feature('VOICE_MODE') ? require('./voice/index.js').default : null
const workflowsCmd = feature('WORKFLOW_SCRIPTS')
  ? (require('./workflows/index.js') as typeof import('./workflows/index.js')).default
  : null
const clearSkillIndexCache = feature('EXPERIMENTAL_SKILL_SEARCH')
  ? (
      require('../services/skill-search/localSearch.js') as typeof import('../services/skill-search/localSearch.js')
    ).clearSkillIndexCache
  : null
const forkCmd = feature('FORK_SUBAGENT')
  ? (require('./fork/index.js') as typeof import('./fork/index.js')).default
  : null

// /stats 已合并为 /usage 的别名（通过 invokedAs 跳转到 Stats tab）
// insights.ts 文件为 113KB（3200 行，包含 diffLines/html 渲染）。懒加载垫片将重型模块延迟到 /insights 实际被调用时才加载。
const usageReport: Command = {
  type: 'prompt',
  name: 'insights',
  description: 'Generate a report analyzing your ZY Code sessions',
  contentLength: 0,
  progressMessage: 'analyzing your sessions',
  source: 'builtin',
  async getPromptForCommand(args, context) {
    const real = (await import('./insights/exportData.js')).default
    if (real.type !== 'prompt') {
      throw new Error('unreachable')
    }
    return real.getPromptForCommand(args, context)
  },
}

// 从集中位置重新导出类型
export type {
  Command,
  CommandBase,
  CommandResultDisplay,
  LocalCommandResult,
  LocalJSXCommandContext,
  PromptCommand,
  ResumeEntrypoint,
} from './types.js'
export { getCommandName, isCommandEnabled } from './types.js'

// 在外部构建中会被移除的命令
export const INTERNAL_ONLY_COMMANDS = [
  backfillSessions,
  breakCache,
  bughunter,
  ctx_viz,
  issue,
  initVerifiers,
  mockLimits,
  version,
  resetLimits,
  resetLimitsNonInteractive,
  onboarding,
  share,
  summary,
  antTrace,
  perfIssue,
  env,
  oauthRefresh,
  debugToolCall,
  autofixPr,
].filter(Boolean)

// 声明为函数而不是常量，这样只有 getCommands 被调用时才会执行
// 因为底层函数会读取配置，而配置在模块初始化时还不可用
const COMMANDS = memoize((): Command[] => [
  addDir,
  agents,
  background,
  branch,
  btw,
  chrome,
  clear,
  color,
  compact,
  config,
  copy,
  desktop,
  context,
  contextNonInteractive,
  diff,
  doctor,
  effort,
  // 同名 local 变体：交互模式 findCommand 命中前者，非交互过滤后只剩本项
  effortLocal,
  exit,
  files,
  goal,
  heapDump,
  help,
  ide,
  init,
  keybindings,
  installGitHubApp,
  installSlackApp,
  mcp,
  mem,
  memory,
  mobile,
  model,
  // 同名 local 变体：交互模式 findCommand 命中前者，非交互过滤后只剩本项
  modelLocal,
  outputStyle,
  plugin,
  powerup,
  pr_comments,
  releaseNotes,
  reloadPlugins,
  reloadSkills,
  reloadTools,
  autoMode,
  rename,
  // 同名 local 变体：仅在非交互过滤后生效（交互模式 findCommand 命中紧靠在前的 rename）
  renameLocal,
  resume,
  skills,
  status,
  statusline,
  stickers,
  tag,
  theme,
  tools,
  feedback,
  rewind,
  terminalSetup,
  upgrade,
  rateLimitOptions,
  tui,
  usage,
  usageReport,
  vim,
  ...(forkCmd ? [forkCmd] : []),
  ...(proactive ? [proactive] : []),
  ...(briefCommand ? [briefCommand] : []),
  ...(assistantCommand ? [assistantCommand] : []),
  ...(voiceCommand ? [voiceCommand] : []),
  thinkback,
  thinkbackPlay,
  permissions,
  plan,
  hooks,
  exportCommand,
  sandboxToggle,
  ...[logout, login()],
  tasks,
  ...(workflowsCmd ? [workflowsCmd] : []),
  ...(isInternalBuild() && !process.env.IS_DEMO ? INTERNAL_ONLY_COMMANDS : []),
])

export const builtInCommandNames = memoize(
  (): Set<string> => new Set(COMMANDS().flatMap((_) => [_.name, ...(_.aliases ?? [])])),
)

async function getSkills(cwd: string): Promise<{
  skillDirCommands: Command[]
  pluginSkills: Command[]
  bundledSkills: Command[]
  builtinPluginSkills: Command[]
}> {
  try {
    const [skillDirCommands, pluginSkills] = await Promise.all([
      getSkillDirCommands(cwd).catch((err) => {
        logError(toError(err))
        logForDebugging('Skill directory commands failed to load, continuing without them')
        return []
      }),
      getPluginSkills().catch((err) => {
        logError(toError(err))
        logForDebugging('Plugin skills failed to load, continuing without them')
        return []
      }),
    ])
    // 预置技能在启动时同步注册
    const bundledSkills = getBundledSkills()
    // 内置插件技能来自已启用的内置插件
    const builtinPluginSkills = getBuiltinPluginSkillCommands()
    logForDebugging(
      `getSkills returning: ${skillDirCommands.length} skill dir commands, ${pluginSkills.length} plugin skills, ${bundledSkills.length} bundled skills, ${builtinPluginSkills.length} builtin plugin skills`,
    )
    return {
      skillDirCommands,
      pluginSkills,
      bundledSkills,
      builtinPluginSkills,
    }
  } catch (err) {
    // 由于在 Promise 层面做了 catch，这里理论上不应该发生，但做防御性处理
    logError(toError(err))
    logForDebugging('Unexpected error in getSkills, returning empty')
    return {
      skillDirCommands: [],
      pluginSkills: [],
      bundledSkills: [],
      builtinPluginSkills: [],
    }
  }
}

/* eslint-disable @typescript-eslint/no-require-imports */
const getWorkflowCommands = feature('WORKFLOW_SCRIPTS')
  ? (
      require('../tools/WorkflowTool/createWorkflowCommand.js') as typeof import('../tools/WorkflowTool/createWorkflowCommand.js')
    ).getWorkflowCommands
  : null
/* eslint-enable @typescript-eslint/no-require-imports */

/**
 * Filters commands by their declared `availability` (auth/provider requirement).
 * Commands without `availability` are treated as universal.
 * This runs before `isEnabled()` so that provider-gated commands are hidden
 * regardless of feature-flag state.
 *
 * 不使用 memoize — 认证状态可能在会话中途改变（例如 /login 之后），
 * 因此每次 getCommands() 调用都必须重新评估。
 */
export function meetsAvailabilityRequirement(cmd: Command): boolean {
  if (!cmd.availability) {
    return true
  }
  for (const a of cmd.availability) {
    switch (a) {
      case 'zy-ai':
        return false
      case 'console':
        // Console API key user = direct API customer (not 3P, not zy.ai).
        // Excludes 3P (Bedrock/Vertex/Foundry) who don't set ZY_CODE_BASE_URL
        // and gateway users who proxy through a custom base URL.
        return true
      default: {
        // 编译期检查，避免上述case存在遗漏
        const _exhaustive: never = a
        void _exhaustive
        break
      }
    }
  }
  return false
}

/**
 * Loads all command sources (skills, plugins, workflows). Memoized by cwd
 * because loading is expensive (disk I/O, dynamic imports).
 */
const loadAllCommands = memoize(async (cwd: string): Promise<Command[]> => {
  const [
    { skillDirCommands, pluginSkills, bundledSkills, builtinPluginSkills },
    pluginCommands,
    workflowCommands,
  ] = await Promise.all([
    getSkills(cwd),
    getPluginCommands(),
    getWorkflowCommands ? getWorkflowCommands() : Promise.resolve([]),
  ])

  return [
    ...bundledSkills,
    ...builtinPluginSkills,
    ...skillDirCommands,
    ...workflowCommands,
    ...pluginCommands,
    ...pluginSkills,
    ...COMMANDS(),
  ]
})

/**
 * Returns commands available to the current user. The expensive loading is
 * memoized, but availability and isEnabled checks run fresh every call so
 * auth changes (e.g. /login) take effect immediately.
 */
export async function getCommands(cwd: string): Promise<Command[]> {
  const allCommands = await loadAllCommands(cwd)

  // 获取在文件操作期间发现的动态技能
  const dynamicSkills = getDynamicSkills()

  // 构建不包含动态技能的基础命令列表
  const baseCommands = allCommands.filter(
    (_) => meetsAvailabilityRequirement(_) && isCommandEnabled(_),
  )

  if (dynamicSkills.length === 0) {
    return baseCommands
  }

  // 对动态技能去重 — 仅当尚未存在时才添加
  const baseCommandNames = new Set(baseCommands.map((c) => c.name))
  const uniqueDynamicSkills = dynamicSkills.filter(
    (s) => !baseCommandNames.has(s.name) && meetsAvailabilityRequirement(s) && isCommandEnabled(s),
  )

  if (uniqueDynamicSkills.length === 0) {
    return baseCommands
  }

  // 将动态技能插入到插件技能之后、内置命令之前
  const builtInNames = new Set(COMMANDS().map((c) => c.name))
  const insertIndex = baseCommands.findIndex((c) => builtInNames.has(c.name))

  if (insertIndex === -1) {
    return [...baseCommands, ...uniqueDynamicSkills]
  }

  return [
    ...baseCommands.slice(0, insertIndex),
    ...uniqueDynamicSkills,
    ...baseCommands.slice(insertIndex),
  ]
}

/**
 * 仅清除命令的 memoization 缓存，不清除技能缓存。
 * 当添加动态技能时使用此函数来使缓存的命令列表失效。
 */
export function clearCommandMemoizationCaches(): void {
  loadAllCommands.cache?.clear?.()
  getSkillToolCommands.cache?.clear?.()
  getSlashCommandToolSkills.cache?.clear?.()
  // skillSearch/localSearch.ts 中的 getSkillIndex 是独立的 memoization 层，
  // 构建在 getSkillToolCommands/getCommands 之上。仅清除内部缓存对外层无效 —
  // lodash memoize 会直接返回缓存的结果，而不会触及已被清除的内层缓存。因此必须显式清除它。
  clearSkillIndexCache?.()
}

export function clearCommandsCache(): void {
  clearCommandMemoizationCaches()
  clearPluginCommandCache()
  clearPluginSkillsCache()
  clearSkillCaches()
}

/**
 * 从 AppState.mcp.commands 中筛选出 MCP 提供的技能（prompt 类型、
 * 可调用模型、从 MCP 加载）。这些放在 getCommands() 之外，
 * 以便需要在技能索引中包含 MCP 技能的调用方可以单独传递它们。
 */
export function getMcpSkillCommands(mcpCommands: readonly Command[]): readonly Command[] {
  if (feature('MCP_SKILLS')) {
    return mcpCommands.filter(
      (cmd) => cmd.type === 'prompt' && cmd.loadedFrom === 'mcp' && !cmd.disableModelInvocation,
    )
  }
  return []
}

// SkillTool 显示模型可以调用的所有基于 prompt 的命令
// 包括技能（来自 /skills/）和命令（来自 /commands/）
export let getSkillToolCommands: ((cwd: string) => Promise<Command[]>) & {
  cache?: { clear?(): void }
}
getSkillToolCommands = memoize(async (cwd: string): Promise<Command[]> => {
  const allCommands = await getCommands(cwd)
  return allCommands.filter(
    (cmd) =>
      cmd.type === 'prompt' &&
      !cmd.disableModelInvocation &&
      cmd.source !== 'builtin' &&
      // 始终包含来自 /skills/ 目录的技能、预置技能和遗留的 /commands/ 条目
      // （如果缺少 frontmatter，它们都会从第一行自动生成描述）。
      // 插件/MCP 命令仍需要显式描述才能出现在列表中。
      (cmd.loadedFrom === 'bundled' ||
        cmd.loadedFrom === 'skills' ||
        cmd.loadedFrom === 'commands_DEPRECATED' ||
        cmd.hasUserSpecifiedDescription ||
        cmd.whenToUse),
  )
})

// 筛选命令，仅包含技能。技能是为模型提供专用能力的命令。
// 通过 loadedFrom 为 'skills'、'plugin' 或 'bundled'，
// 或设置了 disableModelInvocation 来识别。
export let getSlashCommandToolSkills: ((cwd: string) => Promise<Command[]>) & {
  cache?: { clear?(): void }
}
getSlashCommandToolSkills = memoize(async (cwd: string): Promise<Command[]> => {
  try {
    const allCommands = await getCommands(cwd)
    return allCommands.filter(
      (cmd) =>
        cmd.type === 'prompt' &&
        cmd.source !== 'builtin' &&
        (cmd.hasUserSpecifiedDescription || cmd.whenToUse) &&
        (cmd.loadedFrom === 'skills' ||
          cmd.loadedFrom === 'plugin' ||
          cmd.loadedFrom === 'bundled' ||
          cmd.disableModelInvocation),
    )
  } catch (error) {
    logError(toError(error))
    // 返回空数组而不是抛出异常 — 技能是非关键的
    // 这可以防止技能加载失败破坏整个系统
    logForDebugging('Returning empty skills array due to load failure')
    return []
  }
})

/**
 * Narrow list of command names that render interactive Ink UI unsuitable for
 * background (tmux) sessions.  Matches CC 2.1.209 behavior — most commands
 * work fine in bg; only truly interactive flows (OAuth, installer wizards)
 * are blocked.
 */
const BG_UNSAFE_COMMAND_NAMES = new Set(['install-github-app', 'plugin'])

/**
 * Check whether a command should be blocked in a background session.
 * Returns a user-facing message when blocked, or null when allowed.
 */
export function getBgSessionBlockReason(cmd: Command): string | null {
  if (!isBgSession()) return null
  if (cmd.type !== 'local-jsx') return null
  // Only local-jsx commands with interactive UI are blocked
  if (BG_UNSAFE_COMMAND_NAMES.has(cmd.name)) {
    return `/${cmd.name} is not available in background sessions`
  }
  return null
}

export function findCommand(commandName: string, commands: Command[]): Command | undefined {
  return commands.find(
    (_) =>
      _.name === commandName ||
      getCommandName(_) === commandName ||
      _.aliases?.includes(commandName),
  )
}

export function hasCommand(commandName: string, commands: Command[]): boolean {
  return findCommand(commandName, commands) !== undefined
}

export function getCommand(commandName: string, commands: Command[]): Command {
  const command = findCommand(commandName, commands)
  if (!command) {
    throw ReferenceError(
      `Command ${commandName} not found. Available commands: ${commands
        .map((_) => {
          const name = getCommandName(_)
          return _.aliases ? `${name} (aliases: ${_.aliases.join(', ')})` : name
        })
        .sort((a, b) => a.localeCompare(b))
        .join(', ')}`,
    )
  }

  return command
}

/**
 * 翻译命令描述。
 * 如果存在翻译 key 则返回翻译后的字符串，否则返回原始 description。
 */
export function translateCommandDescription(cmd: Command): string {
  const key = COMMAND_DESCRIPTION_I18N_KEYS[cmd.name]
  if (key) {
    return tSync(key)
  }
  return cmd.description
}

/**
 * 为面向用户的 UI 格式化命令描述，附带来源标注。
 * 在输入提示、帮助屏幕等用户需要查看命令来源的地方使用。
 *
 * 对于面向模型的提示（如 SkillTool），直接使用 cmd.description。
 */
export function formatDescriptionWithSource(cmd: Command): string {
  const translatedDesc = translateCommandDescription(cmd)

  if (cmd.type !== 'prompt') {
    return translatedDesc
  }

  if (cmd.kind === 'workflow') {
    return `${translatedDesc} (${tSync('commands.source.workflow')})`
  }

  if (cmd.source === 'plugin') {
    const pluginName = cmd.pluginInfo?.pluginManifest.name
    if (pluginName) {
      return `(${pluginName}) ${translatedDesc}`
    }
    return `${translatedDesc} (${tSync('commands.source.plugin')})`
  }

  if (cmd.source === 'builtin' || cmd.source === 'mcp') {
    return translatedDesc
  }

  if (cmd.source === 'bundled') {
    return `${translatedDesc} (${tSync('commands.source.bundled')})`
  }

  return `${translatedDesc} (${getSettingSourceName(cmd.source)})`
}
