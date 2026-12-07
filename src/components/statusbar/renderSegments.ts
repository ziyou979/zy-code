/**
 * Module → segment renderer for the built-in status bar.
 *
 * Shared between BuiltInStatusBar (live rendering) and the /statusline
 * configuration dialog (preview). Each renderer takes a fully-resolved
 * (icon, color) pair plus the StatusbarContext and returns a Segment, or
 * null when the module has no data to display (e.g. tokens with 0 usage).
 */

import { basename } from 'node:path'
import { stringWidth } from '../../utils/stringWidth.js'
import { truncateToWidth } from '../../utils/truncate.js'
import {
  CIRCLE_ALL_BUT_UPPER_LEFT,
  CIRCLE_FILLED,
  CIRCLE_RIGHT_HALF,
  CIRCLE_UPPER_RIGHT,
  CLOCKWISE_ARROWS,
  FORK_GLYPH,
  RADIO_OFF,
  RADIO_ON,
  SLASHED_CIRCLE,
} from '../../constants/figures.js'
import {
  getAverageTTFTMs,
  getTotalSteps,
  getTotalToolDuration,
  getTotalUncachedInputTokens,
} from '../../bootstrap/runtime/runtimeContext.js'
import {
  getTotalAPIDuration,
  getTotalCacheCreationInputTokens,
  getTotalCacheReadInputTokens,
  getTotalCostByCurrency,
  getTotalDecodeMs,
  getTotalInputTokens,
  getTotalOutputTokens,
} from '../../services/cost/costTracker.js'
import { tSync } from '../../i18n/index.js'
import { renderModelName, type ModelName } from '../../services/model/model.js'
import type { Currency } from '../../types/currency.js'
import { CURRENCY_SYMBOLS, getCurrencySymbol } from '../../types/currency.js'
import type { Message } from '../../types/message.js'
import {
  calculateContextPercentages,
  getContextWindowForModel,
} from '../../services/context/modelContext.js'
import { getCwd } from '../../services/environment/cwd.js'
import { getDisplayedEffortLevel, modelSupportsEffort } from '../../services/effort/effort.js'
import { isHumanTurn } from '../../services/messages/messagePredicates.js'
import { formatTokens } from '../../utils/format.js'
import { getDisplayContextUsage } from '../../services/api/tokens.js'
import {
  effectiveColor,
  effectiveIcon,
  effectivePathMode,
  effectiveTtftSymbol,
  type ModuleConfig,
  type ModuleId,
} from './statusbarModuleDefaults.js'

export type StatusbarPopoverId = 'session' | 'tokens' | 'context'

export type StatusbarAction = { kind: 'model' } | { kind: 'popover'; popoverId: StatusbarPopoverId }

export type Segment = {
  id?: string
  text: string
  /** Theme token name (e.g. 'success', 'rainbow_blue_shimmer') */
  colorToken: string
  action?: StatusbarAction
}

export type SessionStatsSummary = {
  turns: number
  steps: number
  apiDurationMs: number
  toolDurationMs: number
  avgTTFTMs: number | null
  tokensPerSecond: number | null
  memoryRss: number
}

export type CurrencyCostEntry = {
  currency: Currency
  amount: number
  symbol: string
}

export type TokenUsageSummary = {
  uncachedInput: number
  cacheRead: number
  cacheCreation: number
  output: number
  totalInput: number
  totalTokens: number
  cacheHitRate: number | null
  costsByCurrency: CurrencyCostEntry[]
}

export type ContextSummary = {
  usedTokens: number
  maxTokens: number
  usedPct: number
  hasUsage: boolean
  ringGlyph: string
  colorToken: string
}

/**
 * Context passed to renderers. The BuiltInStatusBar collects this once per
 * render; the preview component in /statusline dialog constructs an equivalent
 * snapshot so users see the real values they're configuring against.
 */
export type StatusbarContext = {
  messages: Message[]
  mainLoopModel: ModelName
  threadLabel?: string
  isAgentThread?: boolean
  effortValue: unknown
  thinkingEnabled: boolean
  branch: string | null
  gitClean: boolean | null
  memoryRss: number
  /** 每秒输出 token（null = 无解码数据可算） */
  tokensPerSecond: number | null
  /** 平均首 token 耗时 ms（null = 会话中还没有流式请求） */
  avgTTFTMs: number | null
}

/**
 * 汇总 speed 模块的读数。tok/s 只按解码时长（首 token 之后）计算，避免
 * TTFT/重试等待稀释读数；无解码记录时回退总 API 时长，保证非流式通道仍有参考值。
 */
export function collectTokenSpeed(): {
  tokensPerSecond: number | null
  avgTTFTMs: number | null
} {
  const totalOut = getTotalOutputTokens()
  const decodeMs = getTotalDecodeMs()
  const durationMs = decodeMs > 0 ? decodeMs : getTotalAPIDuration()
  const tokensPerSecond = totalOut > 0 && durationMs > 0 ? totalOut / (durationMs / 1000) : null
  return { tokensPerSecond, avgTTFTMs: getAverageTTFTMs() }
}

const BAR_WIDTH = 8

const EFFORT_ICONS: Record<string, string> = {
  off: SLASHED_CIRCLE,
  on: CIRCLE_RIGHT_HALF,
  quick: RADIO_OFF,
  light: CIRCLE_UPPER_RIGHT,
  balanced: CIRCLE_RIGHT_HALF,
  thorough: CIRCLE_ALL_BUT_UPPER_LEFT,
  extreme: CIRCLE_FILLED,
  ultra: RADIO_ON,
  orchestrate: CIRCLE_FILLED,
}

const EFFORT_I18N_KEYS: Record<string, string> = {
  off: 'effort.off',
  on: 'effort.on',
  quick: 'effort.quick',
  light: 'effort.light',
  balanced: 'effort.balanced',
  thorough: 'effort.thorough',
  extreme: 'effort.extreme',
  ultra: 'effort.ultra',
  orchestrate: 'effort.orchestrate',
}

function renderContextBar(percentage: number | null): string {
  if (percentage === null) {
    return ''
  }
  const clamped = Math.min(100, Math.max(0, percentage))
  const filled = Math.round((clamped / 100) * BAR_WIDTH)
  const empty = BAR_WIDTH - filled
  const bar = '█'.repeat(filled) + '░'.repeat(empty)
  return `${bar} ${clamped}%`
}

function formatMemory(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)}GB`
  }
  return `${Math.round(bytes / (1024 * 1024))}MB`
}

function withIcon(icon: string, body: string): string {
  return icon ? `${icon} ${body}` : body
}

/** 会话轮数：human turn 计数（排除 meta/tool_result 派生的 user 消息）。 */
function countHumanTurns(messages: readonly Message[]): number {
  let n = 0
  for (const m of messages) {
    if (isHumanTurn(m)) {
      n++
    }
  }
  return n
}

const MODULE_ACTIONS: Partial<
  Record<ModuleId, (ctx: StatusbarContext) => StatusbarAction | undefined>
> = {
  model: (ctx) => (ctx.isAgentThread ? undefined : { kind: 'model' }),
  turns: () => ({ kind: 'popover', popoverId: 'session' }),
  speed: () => ({ kind: 'popover', popoverId: 'session' }),
  tokens: () => ({ kind: 'popover', popoverId: 'tokens' }),
  cache: () => ({ kind: 'popover', popoverId: 'tokens' }),
  cost: () => ({ kind: 'popover', popoverId: 'tokens' }),
  context: () => ({ kind: 'popover', popoverId: 'context' }),
}

export function collectSessionStatsSummary(ctx: StatusbarContext): SessionStatsSummary {
  return {
    turns: countHumanTurns(ctx.messages),
    steps: getTotalSteps(),
    apiDurationMs: getTotalAPIDuration(),
    toolDurationMs: getTotalToolDuration(),
    avgTTFTMs: ctx.avgTTFTMs,
    tokensPerSecond: ctx.tokensPerSecond,
    memoryRss: ctx.memoryRss,
  }
}

export function collectTokenUsageSummary(): TokenUsageSummary {
  const cacheRead = getTotalCacheReadInputTokens()
  const cacheCreation = getTotalCacheCreationInputTokens()
  const output = getTotalOutputTokens()
  const trackedUncached = getTotalUncachedInputTokens()
  const rawInput = getTotalInputTokens()
  // 旧会话未记录 totalUncachedInputTokens 时按总输入是否覆盖缓存量做向后兼容估算
  const uncachedInput =
    trackedUncached !== null
      ? trackedUncached
      : rawInput >= cacheRead + cacheCreation
        ? rawInput - cacheRead - cacheCreation
        : rawInput
  const totalInput = uncachedInput + cacheRead + cacheCreation
  const totalTokens = totalInput + output
  const cacheHitRate =
    totalInput > 0 && cacheRead + cacheCreation > 0
      ? Math.round((cacheRead / totalInput) * 100)
      : null

  const costsByCurrency: CurrencyCostEntry[] = Object.entries(getTotalCostByCurrency())
    .filter(([k, v]) => v > 0 && k in CURRENCY_SYMBOLS)
    .sort(([, a], [, b]) => b - a)
    .map(([currency, amount]) => ({
      currency: currency as Currency,
      amount,
      symbol: getCurrencySymbol(currency as Currency),
    }))

  return {
    uncachedInput,
    cacheRead,
    cacheCreation,
    output,
    totalInput,
    totalTokens,
    cacheHitRate,
    costsByCurrency,
  }
}

function resolveRingGlyph(usedPct: number): string {
  if (usedPct <= 0) return RADIO_OFF
  if (usedPct <= 25) return CIRCLE_UPPER_RIGHT
  if (usedPct <= 55) return CIRCLE_RIGHT_HALF
  if (usedPct <= 85) return CIRCLE_ALL_BUT_UPPER_LEFT
  return CIRCLE_FILLED
}

export function collectContextSummary(
  ctx: StatusbarContext,
  baseColorToken = 'success',
): ContextSummary | null {
  if (!ctx.mainLoopModel) {
    return null
  }
  const maxTokens = getContextWindowForModel(ctx.mainLoopModel)
  const currentUsage = getDisplayContextUsage(ctx.messages)
  if (!currentUsage) {
    return {
      usedTokens: 0,
      maxTokens,
      usedPct: 0,
      hasUsage: false,
      ringGlyph: RADIO_OFF,
      colorToken: baseColorToken,
    }
  }
  const percentages = calculateContextPercentages(currentUsage, maxTokens)
  const usedTokens =
    currentUsage.inputTokens +
    currentUsage.cacheCreationInputTokens +
    currentUsage.cacheReadInputTokens
  const usedPct = percentages.used ?? 0
  const colorToken = usedPct >= 75 ? 'error' : usedPct >= 50 ? 'warning' : baseColorToken
  return {
    usedTokens,
    maxTokens,
    usedPct,
    hasUsage: true,
    ringGlyph: resolveRingGlyph(usedPct),
    colorToken,
  }
}

type Renderer = (module: ModuleConfig, ctx: StatusbarContext) => Segment | null

const RENDERERS: Record<ModuleId, Renderer> = {
  directory(module, ctx) {
    const icon = effectiveIcon(module)
    // pathMode: 'name'（默认）只显示项目目录名，'full' 显示 cwd 全路径
    let body = effectivePathMode(module) === 'full' ? getCwd() : basename(getCwd())
    if (ctx.branch) {
      body += ` · ${FORK_GLYPH} ${ctx.branch}`
      if (ctx.gitClean === true) {
        body += ' ✓'
      } else if (ctx.gitClean === false) {
        body += ' ●'
      }
    }
    return { text: withIcon(icon, body), colorToken: effectiveColor(module) }
  },

  model(module, ctx) {
    const icon = effectiveIcon(module)
    const threadPrefix =
      ctx.isAgentThread && ctx.threadLabel ? truncateToWidth(ctx.threadLabel, 24) : null
    if (!ctx.mainLoopModel) {
      return threadPrefix
        ? { text: withIcon(icon, threadPrefix), colorToken: effectiveColor(module) }
        : null
    }
    const modelName = renderModelName(ctx.mainLoopModel)
    const modelLabel = threadPrefix ? `${threadPrefix} · ${modelName}` : modelName
    // effort 强度仅在模型真正支持 effort 档位时显示(对齐 getModelEffortLevels
    // 这一单一事实源)。dashscope 的 qwen 等只支持 enable_thinking 开关、不支持
    // effort 强度的模型,即便 thinking 已开启也只显示模型名,不显示假的 high 档。
    // 不依赖 ctx.thinkingEnabled：effort 档位本身编码了 thinking 开关状态
    // （off=关闭, balanced=开启均衡等），单独 checking 会导致 thinkingEnabled
    // 因其他路径（如 /clear）变成 false 后 effort 被错误隐藏。
    if (!ctx.isAgentThread && modelSupportsEffort(ctx.mainLoopModel)) {
      const level = getDisplayedEffortLevel(ctx.mainLoopModel, ctx.effortValue as never)
      const effortGlyph = EFFORT_ICONS[level] ?? CIRCLE_RIGHT_HALF
      const i18nKey = EFFORT_I18N_KEYS[level] ?? 'effort.balanced'
      const levelName = tSync(i18nKey as never)
      const body = `${modelLabel} · ${effortGlyph} ${levelName}`
      return { text: withIcon(icon, body), colorToken: effectiveColor(module) }
    }
    return { text: withIcon(icon, modelLabel), colorToken: effectiveColor(module) }
  },

  context(module, ctx) {
    if (!ctx.mainLoopModel) {
      return null
    }
    const icon = effectiveIcon(module)
    // 必须用 getDisplayContextUsage：压缩后 full messages 仍含边界前旧 usage，
    // 直接 getCurrentUsage 会导致 statusline 比例「压缩后不变」。
    const currentUsage = getDisplayContextUsage(ctx.messages)
    const contextWindowSize = getContextWindowForModel(ctx.mainLoopModel)
    if (!currentUsage) {
      return {
        text: withIcon(icon, formatTokens(contextWindowSize)),
        colorToken: effectiveColor(module),
      }
    }
    const percentages = calculateContextPercentages(currentUsage, contextWindowSize)
    const usedTokens =
      currentUsage.inputTokens +
      currentUsage.cacheCreationInputTokens +
      currentUsage.cacheReadInputTokens
    const usedPct = percentages.used ?? 0
    const bar = renderContextBar(usedPct)
    // Dynamic color override: context warning levels take precedence over
    // user-configured color so the user notices when nearing the limit.
    const dynamicColor =
      usedPct >= 75 ? 'error' : usedPct >= 50 ? 'warning' : effectiveColor(module)
    return {
      text: withIcon(icon, `${formatTokens(usedTokens)}/${formatTokens(contextWindowSize)} ${bar}`),
      colorToken: dynamicColor,
    }
  },

  tokens(module) {
    const totalIn = getTotalInputTokens()
    const totalOut = getTotalOutputTokens()
    if (totalIn === 0 && totalOut === 0) {
      return null
    }
    const icon = effectiveIcon(module)
    // 输入/输出分开统计：↑ 累计输入（含缓存读写），↓ 累计输出。
    // tok/s 拆到独立的 speed 模块，两者可分别配置显隐与位置。
    const body = `↑ ${formatTokens(totalIn)}  ↓ ${formatTokens(totalOut)}`
    return { text: withIcon(icon, body), colorToken: effectiveColor(module) }
  },

  cache(module) {
    const cacheRead = getTotalCacheReadInputTokens()
    const cacheCreation = getTotalCacheCreationInputTokens()
    // 完全没有缓存活动（provider 不支持 prompt cache / 会话刚开始）时不显示，
    // 避免用恒定的 0% 占据状态栏。
    if (cacheRead + cacheCreation === 0) {
      return null
    }
    // 总输入口径归一化：Anthropic 原生 input_tokens 不含缓存（缓存量在
    // cache_read/cache_creation 字段里），而 OpenAI/Google 的 prompt_tokens
    // 已含 cached_tokens。取 max(input, cacheRead + cacheCreation) 使两种口径
    // 都落在合理区间——OpenAI 侧不重复计入命中量，Anthropic 侧覆盖缓存主体，
    // 且命中率恒 <= 100%。
    const totalInput = Math.max(getTotalInputTokens(), cacheRead + cacheCreation)
    const hitRate = Math.round((cacheRead / totalInput) * 100)
    return {
      text: withIcon(effectiveIcon(module), `${hitRate}%`),
      colorToken: effectiveColor(module),
    }
  },

  speed(module, ctx) {
    const { tokensPerSecond, avgTTFTMs } = ctx
    if (tokensPerSecond === null && avgTTFTMs === null) {
      return null
    }
    const icon = effectiveIcon(module)
    const parts: string[] = []
    if (tokensPerSecond !== null) {
      parts.push(
        `» ${tokensPerSecond >= 1000 ? `${(tokensPerSecond / 1000).toFixed(1)}k` : `${Math.round(tokensPerSecond)}`} tok/s`,
      )
    }
    if (avgTTFTMs !== null) {
      // TTFT 前缀符号可配置（默认不显示，「首token」文案已自解释）；
      // < 10s 显示小数秒（TTFT 常态在百毫秒级），更长时回退整秒
      const ttftSymbol = effectiveTtftSymbol(module)
      const prefix = ttftSymbol ? `${ttftSymbol} ` : ''
      parts.push(
        avgTTFTMs < 10_000
          ? `${prefix}${tSync('statusline.ttft')} ${(avgTTFTMs / 1000).toFixed(1)}s`
          : `${prefix}${tSync('statusline.ttft')} ${Math.round(avgTTFTMs / 1000)}s`,
      )
    }
    return { text: withIcon(icon, parts.join('  ')), colorToken: effectiveColor(module) }
  },

  turns(module, ctx) {
    // 会话轮数 = human turn 计数（压缩/resume 后随消息列表重建，口径与
    // plan-reminder 等一致）。0 表示会话还没有用户轮次，不显示。
    const turns = countHumanTurns(ctx.messages)
    if (turns === 0) {
      return null
    }
    const icon = effectiveIcon(module)
    return {
      text: withIcon(icon, `${turns} ${tSync('statusline.turns')}`),
      colorToken: effectiveColor(module),
    }
  },

  cost(module) {
    const costsByCurrency = getTotalCostByCurrency()
    const parts: string[] = []
    // 按金额降序排列，只显示已定义的货币种类
    const entries = Object.entries(costsByCurrency)
      .filter(([k, v]) => v > 0 && k in CURRENCY_SYMBOLS)
      .sort(([, a], [, b]) => b - a)
    for (const [currency, amount] of entries) {
      const symbol = getCurrencySymbol(currency as Currency)
      parts.push(`${symbol}${amount.toFixed(2)}`)
    }
    if (parts.length === 0) {
      return null
    }
    const body = parts.join('+')
    return { text: body, colorToken: effectiveColor(module) }
  },

  memory(module, ctx) {
    if (ctx.memoryRss <= 0) {
      return null
    }
    const icon = effectiveIcon(module)
    return {
      text: withIcon(icon, formatMemory(ctx.memoryRss)),
      colorToken: effectiveColor(module),
    }
  },
}

/**
 * Render the full segment list for the status bar given user-configured
 * modules. Returns segments in user-specified order; null entries (modules
 * with no data) are filtered out.
 */
export function renderStatusbarSegments(
  modules: readonly ModuleConfig[],
  ctx: StatusbarContext,
): Segment[] {
  const out: Segment[] = []
  for (const module of modules) {
    if (!module.visible) {
      continue
    }
    const renderer = RENDERERS[module.id]
    if (!renderer) {
      continue
    }
    const seg = renderer(module, ctx)
    if (seg) {
      const action = MODULE_ACTIONS[module.id]?.(ctx)
      out.push({
        ...seg,
        id: module.id,
        ...(action ? { action } : {}),
      })
    }
  }
  return out
}

/** 线程信息优先，第二行保留会话汇总并按现有配置顺序展示。 */
export function renderStatusbarRows(
  modules: readonly ModuleConfig[],
  session: StatusbarContext,
  columns: number,
  thread = session,
): Segment[][] {
  const threadModules = modules
    .filter((module) => module.id === 'model' || module.id === 'context')
    .sort((a, b) => Number(b.id === 'model') - Number(a.id === 'model'))
  const sessionModules = modules.filter(
    (module) =>
      module.id !== 'model' &&
      module.id !== 'context' &&
      (columns >= 100 ||
        (module.id !== 'speed' && module.id !== 'cache' && module.id !== 'tokens')),
  )
  return [
    ...layoutStatusbarRows(renderStatusbarSegments(threadModules, thread), columns, 1),
    ...layoutStatusbarRows(renderStatusbarSegments(sessionModules, session), columns, 1),
  ]
}

/** 段间分隔符 ' │ ' 的显示宽度，与渲染侧保持同一事实源。 */
export const STATUSBAR_SEPARATOR_WIDTH = 3

/**
 * 按可用宽度把段贪心装进最多 maxRows 行：一行装不下时换行继续，
 * 最后一行也装不下的尾部段丢弃（保持既有的"从末尾截断"前缀语义）。
 * 空行无条件接受超宽段（由调用方的 truncate 兜底截断），保证极窄终端
 * 下至少能渲染出首段而不是整栏消失。BuiltInStatusBar 与 /statusline
 * 预览共用此布局，保证配置预览与实际渲染一致。
 */
export function layoutStatusbarRows(
  segments: readonly Segment[],
  availableColumns: number,
  maxRows = 2,
): Segment[][] {
  const rows: Segment[][] = []
  let current: Segment[] = []
  let currentWidth = 0
  for (const seg of segments) {
    const w = stringWidth(seg.text)
    const widthWithSep = current.length > 0 ? currentWidth + STATUSBAR_SEPARATOR_WIDTH + w : w
    const canPlace =
      widthWithSep <= availableColumns ||
      // 单个超宽段：行首无条件放入（truncate 兜底截断），保证极窄终端
      // 下至少渲染出首段而不是整栏消失
      current.length === 0
    if (canPlace) {
      current.push(seg)
      currentWidth = widthWithSep
      continue
    }
    // 当前行放不下且非行首。已到最大行数则从尾部丢弃（保持既有
    // "从末尾截断"的前缀优先语义）。
    if (rows.length + 1 >= maxRows) {
      break
    }
    rows.push(current)
    current = [seg]
    currentWidth = w
  }
  if (current.length > 0) {
    rows.push(current)
  }
  return rows
}

function formatPillTurnsAndSteps(turns: number, steps: number): string | null {
  if (turns > 0 && steps > 0) {
    return tSync('statusline.pill.turnsAndSteps', { turns, steps })
  }
  if (turns > 0) {
    return tSync('statusline.pill.turnsOnly', { turns })
  }
  if (steps > 0) {
    return tSync('statusline.pill.stepsOnly', { steps })
  }
  return null
}

function buildCompactSessionPill(
  byId: ReadonlyMap<ModuleId, ModuleConfig>,
  session: StatusbarContext,
): Segment | null {
  const turnsMod = byId.get('turns')
  const speedMod = byId.get('speed')
  if (!turnsMod?.visible && !speedMod?.visible) {
    return null
  }
  const summary = collectSessionStatsSummary(session)
  const parts: string[] = []
  const countText = formatPillTurnsAndSteps(summary.turns, summary.steps)
  if (countText) {
    parts.push(countText)
  }
  if (summary.tokensPerSecond !== null) {
    const tps =
      summary.tokensPerSecond >= 1000
        ? `${(summary.tokensPerSecond / 1000).toFixed(1)}k`
        : `${Math.round(summary.tokensPerSecond)}`
    parts.push(`${tps} tok/s`)
  }
  if (parts.length === 0) {
    return null
  }
  const colorToken = speedMod?.visible
    ? effectiveColor(speedMod)
    : turnsMod
      ? effectiveColor(turnsMod)
      : 'text'
  return {
    id: 'pill-session',
    text: `${CLOCKWISE_ARROWS} ${parts.join(' · ')}`,
    colorToken,
    action: { kind: 'popover', popoverId: 'session' },
  }
}

function buildCompactTokenPill(
  byId: ReadonlyMap<ModuleId, ModuleConfig>,
  includeCacheDetail: boolean,
): Segment | null {
  const tokensMod = byId.get('tokens')
  const cacheMod = byId.get('cache')
  const costMod = byId.get('cost')
  if (!tokensMod?.visible && !cacheMod?.visible && !costMod?.visible) {
    return null
  }
  const summary = collectTokenUsageSummary()
  if (summary.totalTokens === 0) {
    return null
  }
  const parts = [`${formatTokens(summary.totalTokens)} tok`]
  if (includeCacheDetail && summary.cacheHitRate !== null) {
    parts.push(tSync('statusline.pill.cacheHit', { rate: summary.cacheHitRate }))
  }
  const icon = tokensMod?.icon || '⛁'
  const colorToken = tokensMod?.visible
    ? effectiveColor(tokensMod)
    : cacheMod?.visible
      ? effectiveColor(cacheMod)
      : 'suggestion'
  return {
    id: 'pill-tokens',
    text: withIcon(icon, parts.join(' · ')),
    colorToken,
    action: { kind: 'popover', popoverId: 'tokens' },
  }
}

function buildCompactContextPill(
  byId: ReadonlyMap<ModuleId, ModuleConfig>,
  thread: StatusbarContext,
): Segment | null {
  const ctxMod = byId.get('context')
  if (!ctxMod?.visible) {
    return null
  }
  const summary = collectContextSummary(thread, effectiveColor(ctxMod))
  if (!summary) {
    return null
  }
  return {
    id: 'pill-context',
    text: `${summary.ringGlyph} ${summary.usedPct}%`,
    colorToken: summary.colorToken,
    action: { kind: 'popover', popoverId: 'context' },
  }
}

/** 计算同一行内由 ' │ ' 分隔的总宽度 */
function measureJoinedWidth(segments: readonly Segment[]): number {
  if (segments.length === 0) {
    return 0
  }
  const textWidth = segments.reduce((sum, s) => sum + stringWidth(s.text), 0)
  return textWidth + (segments.length - 1) * STATUSBAR_SEPARATOR_WIDTH
}

function collectCompactEnvSegments(
  byId: ReadonlyMap<ModuleId, ModuleConfig>,
  session: StatusbarContext,
  thread: StatusbarContext,
): Segment[] {
  const out: Segment[] = []
  const modelMod = byId.get('model')
  if (modelMod?.visible) {
    const modelSeg = RENDERERS.model(modelMod, thread)
    if (modelSeg) {
      const clickable = !thread.isAgentThread
      out.push({
        ...modelSeg,
        id: 'model',
        ...(clickable ? { action: { kind: 'model' } } : {}),
      })
    }
  }
  const dirMod = byId.get('directory')
  if (dirMod?.visible) {
    const dirSeg = RENDERERS.directory(dirMod, session)
    if (dirSeg) {
      out.push({ ...dirSeg, id: 'directory' })
    }
  }
  return out
}

function collectCompactPills(
  byId: ReadonlyMap<ModuleId, ModuleConfig>,
  session: StatusbarContext,
  thread: StatusbarContext,
  includeCacheDetail: boolean,
): Segment[] {
  const list: Segment[] = []
  const sessionPill = buildCompactSessionPill(byId, session)
  const tokenPill = buildCompactTokenPill(byId, includeCacheDetail)
  const contextPill = buildCompactContextPill(byId, thread)
  if (sessionPill) list.push(sessionPill)
  if (tokenPill) list.push(tokenPill)
  if (contextPill) list.push(contextPill)
  return list
}

function trimPillsToWidth(
  byId: ReadonlyMap<ModuleId, ModuleConfig>,
  session: StatusbarContext,
  thread: StatusbarContext,
  columns: number,
): Segment[] {
  let pills = collectCompactPills(byId, session, thread, true)
  if (measureJoinedWidth(pills) > columns) {
    pills = collectCompactPills(byId, session, thread, false)
  }
  while (pills.length > 1 && measureJoinedWidth(pills) > columns) {
    pills.pop()
  }
  return pills
}

/**
 * 渲染精简胶囊布局（方案 A）：
 * - 宽屏优先将「模型 · 目录 · 聚合胶囊」排入单行；
 * - 窄屏自动拆成两行（第一行环境，第二行聚合胶囊），并按需省略或裁剪尾部。
 */
export function renderCompactStatusbarRows(
  modules: readonly ModuleConfig[],
  session: StatusbarContext,
  columns: number,
  thread = session,
): Segment[][] {
  const byId = new Map(modules.map((m) => [m.id, m]))
  const envCandidates = collectCompactEnvSegments(byId, session, thread)

  const fullSingleRow = [...envCandidates, ...collectCompactPills(byId, session, thread, true)]
  if (fullSingleRow.length === 0) {
    return []
  }
  if (measureJoinedWidth(fullSingleRow) <= columns) {
    return [fullSingleRow]
  }

  const trimmedSingleRow = [...envCandidates, ...collectCompactPills(byId, session, thread, false)]
  if (measureJoinedWidth(trimmedSingleRow) <= columns) {
    return [trimmedSingleRow]
  }

  const envRow = layoutStatusbarRows(envCandidates, columns, 1)[0] ?? []
  const pillRow = trimPillsToWidth(byId, session, thread, columns)
  return [envRow, pillRow].filter((row) => row.length > 0)
}
