import chalk from 'chalk'
import type { ModelUsage } from '../../types/index.js'
import {
  addToTotalCostState,
  addToTotalLinesChanged,
  getModelUsage,
  getTotalCost,
  getTotalCostByCurrency,
  getTotalLinesAdded,
  getTotalLinesRemoved,
  getUsageForModel,
  hasUnknownModelCost,
  resetCostState,
  setCostStateForRestore,
  setHasUnknownModelCost,
} from '../../bootstrap/runtime/runtimeContext.js'
import { getCostCounter, getTokenCounter } from '../../bootstrap/runtime/runtimeContext.js'
import { getSessionId } from '../../bootstrap/runtime/runtimeContext.js'
import {
  getTotalAPIDuration,
  getTotalAPIDurationWithoutRetries,
  getTotalDecodeMs,
  getTotalDuration,
  getTotalToolDuration,
} from '../../bootstrap/runtime/runtimeContext.js'
import {
  addToTotalUncachedInputTokens,
  getTotalCacheCreationInputTokens,
  getTotalCacheReadInputTokens,
  getTotalInputTokens,
  getTotalOutputTokens,
  getTotalSteps,
  getTotalUncachedInputTokens,
  getTotalWebSearchRequests,
  incrementTotalSteps,
} from '../../bootstrap/runtime/runtimeContext.js'
import { resetStateForTests } from '../../bootstrap/runtime/runtimeContext.js'
import { tSync } from '../../i18n/index.js'
import { stringWidth } from '../../utils/stringWidth.js'
import { padVisual } from '../../utils/truncate.js'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from '../analytics/index.js'
import type { TokenUsage as Usage } from '../../types/llm.js'
import type { Message } from '../../types/message.js'
import { getCurrentProjectConfig, saveCurrentProjectConfig } from '../config/config.js'
import { getContextWindowForModel, getModelMaxOutputTokens } from '../context/modelContext.js'
import { formatDuration, formatNumber } from '../../utils/format.js'
import type { FpsMetrics } from '../../utils/fpsTracker.js'
import { SYNTHETIC_MODEL } from '../messages/constants.js'
import { calculateCost, getCurrencySymbol, getModelCurrency } from '../model/modelCost.js'
import { getTranscriptPathForSession } from '../session-storage/paths.js'
import { updateSessionSidecar, readSessionSidecar } from '../session-storage/sessionSidecar.js'

export {
  addToTotalLinesChanged,
  formatCost,
  getModelUsage,
  getTotalAPIDuration,
  getTotalAPIDurationWithoutRetries,
  getTotalCacheCreationInputTokens,
  getTotalCacheReadInputTokens,
  getTotalCost,
  getTotalCostByCurrency,
  getTotalDecodeMs,
  getTotalDuration,
  getTotalInputTokens,
  getTotalLinesAdded,
  getTotalLinesRemoved,
  getTotalOutputTokens,
  getTotalWebSearchRequests,
  getUsageForModel,
  hasUnknownModelCost,
  resetCostState,
  resetStateForTests,
  setHasUnknownModelCost,
}

type StoredCostState = {
  totalCost: number
  totalAPIDuration: number
  totalAPIDurationWithoutRetries: number
  totalToolDuration: number
  totalLinesAdded: number
  totalLinesRemoved: number
  lastDuration: number | undefined
  modelUsage: { [modelName: string]: ModelUsage } | undefined
  totalCostByCurrency?: Record<string, number>
  totalUncachedInputTokens?: number
  totalSteps?: number
}

/**
 * 提取单次响应的未缓存输入 token 数。
 * OpenAI/Google 的 inputTokens 已包含缓存读取（带 inputIncludesCache 标记），
 * Anthropic 的 inputTokens 则仅表示未缓存输入。
 */
export function extractUncachedInputTokens(usage: Usage): number {
  const input = usage.inputTokens ?? 0
  const cacheRead = usage.cacheReadInputTokens ?? 0
  const cacheWrite = usage.cacheCreationInputTokens ?? 0
  return usage.extras?.inputIncludesCache ? Math.max(0, input - cacheRead - cacheWrite) : input
}

function normalizeUsage(usage: Usage): Usage {
  return {
    ...usage,
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    cacheReadInputTokens: usage.cacheReadInputTokens ?? 0,
    cacheCreationInputTokens: usage.cacheCreationInputTokens ?? 0,
  }
}

function getWebSearchRequestsFromUsage(usage: Usage): number {
  return usage.extras?.webSearchRequests ?? 0
}

function createEmptyStoredCostState(): StoredCostState {
  return {
    totalCost: 0,
    totalAPIDuration: 0,
    totalAPIDurationWithoutRetries: 0,
    totalToolDuration: 0,
    totalLinesAdded: 0,
    totalLinesRemoved: 0,
    lastDuration: undefined,
    modelUsage: {},
    totalCostByCurrency: { CNY: 0, USD: 0 },
    totalUncachedInputTokens: 0,
    totalSteps: 0,
  }
}

function addUsageToStoredCostState(state: StoredCostState, model: string, rawUsage: Usage): void {
  const usage = normalizeUsage(rawUsage)
  const cost = calculateCost(model, usage)
  const currency = getModelCurrency(model)
  const modelUsage = state.modelUsage ?? {}
  const current = modelUsage[model] ?? {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    webSearchRequests: 0,
    cost: 0,
    currency,
    contextWindow: getContextWindowForModel(model),
    maxOutputTokens: getModelMaxOutputTokens(model).default,
  }

  current.inputTokens += usage.inputTokens
  current.outputTokens += usage.outputTokens
  current.cacheReadInputTokens += usage.cacheReadInputTokens ?? 0
  current.cacheCreationInputTokens += usage.cacheCreationInputTokens ?? 0
  current.webSearchRequests += getWebSearchRequestsFromUsage(usage)
  current.cost += cost
  current.currency = currency
  current.contextWindow = getContextWindowForModel(model)
  current.maxOutputTokens = getModelMaxOutputTokens(model).default
  modelUsage[model] = current
  state.modelUsage = modelUsage

  state.totalCost += cost
  state.totalCostByCurrency ??= { CNY: 0, USD: 0 }
  state.totalCostByCurrency[currency] = (state.totalCostByCurrency[currency] ?? 0) + cost
  state.totalUncachedInputTokens =
    (state.totalUncachedInputTokens ?? 0) + extractUncachedInputTokens(usage)
  state.totalSteps = (state.totalSteps ?? 0) + 1
}

// 相邻消息间隔超过 30 分钟视为离线/挂起空档，不计入历史活跃墙钟时长
const MAX_ACTIVE_MESSAGE_GAP_MS = 30 * 60 * 1000

function hydrateStoredModelUsage(
  rawUsage:
    | Record<
        string,
        {
          inputTokens: number
          outputTokens: number
          cacheReadInputTokens: number
          cacheCreationInputTokens: number
          webSearchRequests: number
          cost: number
          currency?: 'CNY' | 'USD'
        }
      >
    | undefined,
): { [modelName: string]: ModelUsage } | undefined {
  if (!rawUsage) {
    return undefined
  }
  return Object.fromEntries(
    Object.entries(rawUsage).map(([model, usage]) => [
      model,
      {
        ...usage,
        currency: usage.currency ?? getModelCurrency(model),
        contextWindow: getContextWindowForModel(model),
        maxOutputTokens: getModelMaxOutputTokens(model).default,
      },
    ]),
  )
}

/**
 * 从 transcript 中的 assistant usage 与时间戳重建费用和耗时状态。
 * 这是 sessionCosts 缓存缺失或耗时字段为 0 时的兜底，避免 /resume 后计费与耗时归零。
 */
export function reconstructCostStateFromMessages(
  messages: readonly Message[],
): StoredCostState | undefined {
  const state = createEmptyStoredCostState()
  let hasUsage = false
  let turnDurationSumMs = 0
  let estimatedApiDurationMs = 0
  let activeWallDurationMs = 0
  let prevTimestampMs: number | undefined
  const seenResponseIds = new Set<string>()

  for (const message of messages) {
    const ts = message.timestamp ? Date.parse(message.timestamp) : Number.NaN
    if (Number.isFinite(ts)) {
      if (prevTimestampMs !== undefined) {
        const delta = ts - prevTimestampMs
        if (delta > 0 && delta <= MAX_ACTIVE_MESSAGE_GAP_MS) {
          activeWallDurationMs += delta
          if (message.type === 'assistant') {
            estimatedApiDurationMs += delta
          }
        }
      }
      prevTimestampMs = ts
    }

    if (message.type === 'system' && 'subtype' in message && message.subtype === 'turn_duration') {
      if (Number.isFinite(message.durationMs) && message.durationMs > 0) {
        turnDurationSumMs += message.durationMs
      }
      continue
    }

    if (message.type !== 'assistant') {
      continue
    }
    const usage = message.message.usage
    const model = message.message.model
    if (!usage || !model || model === SYNTHETIC_MODEL) {
      continue
    }
    // normalizeMessages 会把同一次 API 响应拆成多个块消息，按 message.id 去重避免重复累计
    const responseId = message.message.id || message.uuid
    if (seenResponseIds.has(responseId)) {
      continue
    }
    seenResponseIds.add(responseId)
    hasUsage = true
    addUsageToStoredCostState(state, model, usage)
  }

  const reconstructedApiMs = estimatedApiDurationMs > 0 ? estimatedApiDurationMs : turnDurationSumMs
  const reconstructedWallMs = Math.max(turnDurationSumMs, activeWallDurationMs, reconstructedApiMs)
  if (reconstructedApiMs > 0) {
    state.totalAPIDuration = reconstructedApiMs
    state.totalAPIDurationWithoutRetries = reconstructedApiMs
  }
  if (reconstructedWallMs > 0) {
    state.lastDuration = reconstructedWallMs
  }

  return hasUsage || reconstructedWallMs > 0 ? state : undefined
}

export function getRestorableSessionCosts(
  sessionId: string,
  messages?: readonly Message[],
): StoredCostState | undefined {
  let stored: StoredCostState | undefined

  // 优先从 sidecar 读取（最可靠，不受压缩影响）
  try {
    const transcriptPath = getTranscriptPathForSession(sessionId)
    const sidecar = readSessionSidecar(transcriptPath)
    if (sidecar?.sessionCosts) {
      stored = {
        ...sidecar.sessionCosts,
        modelUsage: hydrateStoredModelUsage(sidecar.sessionCosts.modelUsage),
      }
    }
  } catch {
    // sidecar 读取失败不阻塞
  }

  if (!stored) {
    stored = getStoredSessionCosts(sessionId)
  }

  if (!stored) {
    return messages ? reconstructCostStateFromMessages(messages) : undefined
  }

  // 若历史会话在修复前退出导致持久化的耗时/步数/拆账字段缺失，则用 transcript 消息回填
  const needsReconstruction =
    messages !== undefined &&
    (stored.totalAPIDuration <= 0 ||
      !stored.lastDuration ||
      !stored.modelUsage ||
      Object.keys(stored.modelUsage).length === 0 ||
      stored.totalUncachedInputTokens === undefined ||
      stored.totalSteps === undefined)
  if (!needsReconstruction || !messages) {
    return stored
  }

  const reconstructed = reconstructCostStateFromMessages(messages)
  if (!reconstructed) {
    return stored
  }
  return {
    ...stored,
    totalCost: stored.totalCost > 0 ? stored.totalCost : reconstructed.totalCost,
    totalCostByCurrency:
      stored.totalCost > 0 ? stored.totalCostByCurrency : reconstructed.totalCostByCurrency,
    totalAPIDuration:
      stored.totalAPIDuration > 0 ? stored.totalAPIDuration : reconstructed.totalAPIDuration,
    totalAPIDurationWithoutRetries:
      stored.totalAPIDurationWithoutRetries > 0
        ? stored.totalAPIDurationWithoutRetries
        : reconstructed.totalAPIDurationWithoutRetries,
    lastDuration:
      stored.lastDuration && stored.lastDuration > 0
        ? stored.lastDuration
        : reconstructed.lastDuration,
    modelUsage:
      stored.modelUsage && Object.keys(stored.modelUsage).length > 0
        ? stored.modelUsage
        : reconstructed.modelUsage,
    totalUncachedInputTokens:
      stored.totalUncachedInputTokens ?? reconstructed.totalUncachedInputTokens,
    totalSteps: stored.totalSteps ?? reconstructed.totalSteps,
  }
}

/**
 * 从项目配置中获取指定会话的已存储费用状态。
 * 优先从 sessionCosts[sessionId] 读取（多会话存储），fallback 到旧的 lastSessionId 匹配逻辑。
 * 用于在 saveCurrentSessionCosts() 覆盖配置之前读取费用数据。
 */
export function getStoredSessionCosts(sessionId: string): StoredCostState | undefined {
  const projectConfig = getCurrentProjectConfig()

  // 优先从多会话存储中读取
  const stored = projectConfig.sessionCosts?.[sessionId]
  if (stored) {
    return {
      ...stored,
      modelUsage: stored.lastModelUsage
        ? Object.fromEntries(
            Object.entries(stored.lastModelUsage).map(([model, usage]) => [
              model,
              {
                ...usage,
                currency: usage.currency ?? 'CNY',
                contextWindow: getContextWindowForModel(model),
                maxOutputTokens: getModelMaxOutputTokens(model).default,
              },
            ]),
          )
        : undefined,
    }
  }

  // fallback：旧的单会话存储逻辑（向后兼容）
  if (projectConfig.lastSessionId !== sessionId) {
    return undefined
  }

  // 构建带上下文窗口的模型用量信息
  let modelUsage: { [modelName: string]: ModelUsage } | undefined
  if (projectConfig.lastModelUsage) {
    modelUsage = Object.fromEntries(
      Object.entries(projectConfig.lastModelUsage).map(([model, usage]) => [
        model,
        {
          ...usage,
          currency: usage.currency ?? 'CNY',
          contextWindow: getContextWindowForModel(model),
          maxOutputTokens: getModelMaxOutputTokens(model).default,
        },
      ]),
    )
  }

  return {
    totalCost: projectConfig.lastCost ?? 0,
    totalAPIDuration: projectConfig.lastAPIDuration ?? 0,
    totalAPIDurationWithoutRetries: projectConfig.lastAPIDurationWithoutRetries ?? 0,
    totalToolDuration: projectConfig.lastToolDuration ?? 0,
    totalLinesAdded: projectConfig.lastLinesAdded ?? 0,
    totalLinesRemoved: projectConfig.lastLinesRemoved ?? 0,
    lastDuration: projectConfig.lastDuration,
    modelUsage,
    // 旧数据没有 totalCostByCurrency，回退到 CNY（历史默认）
    totalCostByCurrency: { CNY: projectConfig.lastCost ?? 0, USD: 0 },
  }
}

/**
 * 恢复会话时从项目配置还原费用状态。
 * 仅在会话 ID 与上次保存的会话匹配时才恢复。
 * @returns 如果费用状态已恢复则返回 true，否则返回 false
 */
export function restoreCostStateForSession(
  sessionId: string,
  messages?: readonly Message[],
): boolean {
  const data = getRestorableSessionCosts(sessionId, messages)
  if (!data) {
    return false
  }
  setCostStateForRestore(data)
  return true
}

/** sessionCosts 最大存储会话数，防止配置文件无限膨胀 */
const MAX_SESSION_COSTS = 20

/**
 * 将当前会话的费用数据保存到项目配置。
 * 同时写入 sessionCosts[sessionId]（多会话存储）和旧的 lastCost/lastSessionId（向后兼容）。
 * 在切换会话之前调用此方法，以避免丢失已累积的费用数据。
 */
export function saveCurrentSessionCosts(fpsMetrics?: FpsMetrics): void {
  const sessionId = getSessionId()
  const modelUsageData = Object.fromEntries(
    Object.entries(getModelUsage()).map(([model, usage]) => [
      model,
      {
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cacheReadInputTokens: usage.cacheReadInputTokens,
        cacheCreationInputTokens: usage.cacheCreationInputTokens,
        webSearchRequests: usage.webSearchRequests,
        cost: usage.cost,
      },
    ]),
  )

  const uncachedInputTokens = getTotalUncachedInputTokens()
  const totalSteps = getTotalSteps()

  saveCurrentProjectConfig((current) => {
    // 写入多会话存储，超出上限时淘汰最旧的条目
    const sessionCosts = { ...(current.sessionCosts ?? {}) }
    sessionCosts[sessionId] = {
      totalCost: getTotalCost(),
      totalAPIDuration: getTotalAPIDuration(),
      totalAPIDurationWithoutRetries: getTotalAPIDurationWithoutRetries(),
      totalToolDuration: getTotalToolDuration(),
      totalLinesAdded: getTotalLinesAdded(),
      totalLinesRemoved: getTotalLinesRemoved(),
      lastDuration: getTotalDuration(),
      lastModelUsage: modelUsageData,
      totalCostByCurrency: getTotalCostByCurrency(),
      ...(uncachedInputTokens !== null ? { totalUncachedInputTokens: uncachedInputTokens } : {}),
      totalSteps,
    }
    // 淘汰超出上限的旧条目（按写入顺序，删除最早的）
    const keys = Object.keys(sessionCosts)
    while (keys.length > MAX_SESSION_COSTS) {
      delete sessionCosts[keys.shift()!]
    }

    return {
      ...current,
      lastCost: getTotalCost(),
      lastAPIDuration: getTotalAPIDuration(),
      lastAPIDurationWithoutRetries: getTotalAPIDurationWithoutRetries(),
      lastToolDuration: getTotalToolDuration(),
      lastDuration: getTotalDuration(),
      lastLinesAdded: getTotalLinesAdded(),
      lastLinesRemoved: getTotalLinesRemoved(),
      lastTotalInputTokens: getTotalInputTokens(),
      lastTotalOutputTokens: getTotalOutputTokens(),
      lastTotalCacheCreationInputTokens: getTotalCacheCreationInputTokens(),
      lastTotalCacheReadInputTokens: getTotalCacheReadInputTokens(),
      lastTotalWebSearchRequests: getTotalWebSearchRequests(),
      lastFpsAverage: fpsMetrics?.averageFps,
      lastFpsLow1Pct: fpsMetrics?.low1PctFps,
      lastModelUsage: modelUsageData,
      lastSessionId: sessionId,
      sessionCosts,
    }
  })

  // 同步写入 sidecar，确保压缩 + 崩溃后 resume 仍可恢复完整 cost。
  // sidecar 是 session 级别的原子覆写，不受压缩影响。
  try {
    const transcriptPath = getTranscriptPathForSession(sessionId)
    updateSessionSidecar(transcriptPath, {
      sessionCosts: {
        totalCost: getTotalCost(),
        totalAPIDuration: getTotalAPIDuration(),
        totalAPIDurationWithoutRetries: getTotalAPIDurationWithoutRetries(),
        totalToolDuration: getTotalToolDuration(),
        totalLinesAdded: getTotalLinesAdded(),
        totalLinesRemoved: getTotalLinesRemoved(),
        lastDuration: getTotalDuration(),
        modelUsage: modelUsageData,
        totalCostByCurrency: getTotalCostByCurrency(),
        ...(uncachedInputTokens !== null ? { totalUncachedInputTokens: uncachedInputTokens } : {}),
        totalSteps,
      },
    })
  } catch {
    // sidecar 写入失败不应阻塞调用方
  }
}

function formatCost(cost: number, maxDecimalPlaces: number = 4): string {
  const symbol = getCurrencySymbol()
  return `${symbol}${cost > 0.5 ? round(cost, 100).toFixed(2) : cost.toFixed(maxDecimalPlaces)}`
}

// 按显示宽度右填充（处理 CJK 双列宽字符）
const LABEL_COL_WIDTH = 23
// 使用共享的 padVisual（左对齐，无最小填充）
function padToWidth(text: string, targetWidth: number): string {
  return padVisual(text, stringWidth(text), targetWidth)
}

function formatModelUsage(): string {
  const modelUsageMap = getModelUsage()
  if (Object.keys(modelUsageMap).length === 0) {
    return tSync('costTracker.usageEmpty')
  }

  // 按短名称累计用量
  const usageByShortName: { [shortName: string]: ModelUsage } = {}
  for (const [model, usage] of Object.entries(modelUsageMap)) {
    const shortName = model
    if (!usageByShortName[shortName]) {
      usageByShortName[shortName] = {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        webSearchRequests: 0,
        cost: 0,
        currency: 'CNY',
        contextWindow: 0,
        maxOutputTokens: 0,
      }
    }
    const accumulated = usageByShortName[shortName]
    accumulated.inputTokens += usage.inputTokens
    accumulated.outputTokens += usage.outputTokens
    accumulated.cacheReadInputTokens += usage.cacheReadInputTokens
    accumulated.cacheCreationInputTokens += usage.cacheCreationInputTokens
    accumulated.webSearchRequests += usage.webSearchRequests
    accumulated.cost += usage.cost
  }

  // 模型名称右对齐到 LABEL_COL_WIDTH
  let result = tSync('costTracker.usageByModel')
  for (const [shortName, usage] of Object.entries(usageByShortName)) {
    const label = `${shortName}:`
    const w = stringWidth(label)
    const paddedLabel = ' '.repeat(Math.max(0, LABEL_COL_WIDTH - w)) + label
    const usageString =
      `  ${formatNumber(usage.inputTokens)} ${tSync('costTracker.input')}, ` +
      `${formatNumber(usage.outputTokens)} ${tSync('costTracker.output')}, ` +
      `${formatNumber(usage.cacheReadInputTokens)} ${tSync('costTracker.cacheRead')}, ` +
      `${formatNumber(usage.cacheCreationInputTokens)} ${tSync('costTracker.cacheWrite')}` +
      (usage.webSearchRequests > 0
        ? `, ${formatNumber(usage.webSearchRequests)} ${tSync('costTracker.webSearch')}`
        : '') +
      ` (${formatCost(usage.cost)})`
    result += `\n${paddedLabel}${usageString}`
  }
  return result
}

export function formatTotalCost(): string {
  const costDisplay =
    formatCost(getTotalCost()) +
    (hasUnknownModelCost() ? ` ${tSync('costTracker.costsMayBeInaccurate')}` : '')

  const modelUsageDisplay = formatModelUsage()

  const linesAdded = getTotalLinesAdded()
  const linesRemoved = getTotalLinesRemoved()

  const labelCost = `${tSync('costTracker.totalCost')}:`
  const labelApi = `${tSync('costTracker.totalDurationApi')}:`
  const labelWall = `${tSync('costTracker.totalDurationWall')}:`
  const labelCode = `${tSync('costTracker.totalCodeChanges')}:`

  return chalk.dim(
    `${padToWidth(labelCost, LABEL_COL_WIDTH)}${costDisplay}\n` +
      `${padToWidth(labelApi, LABEL_COL_WIDTH)}${formatDuration(getTotalAPIDuration())}\n` +
      `${padToWidth(labelWall, LABEL_COL_WIDTH)}${formatDuration(getTotalDuration())}\n` +
      `${padToWidth(labelCode, LABEL_COL_WIDTH)}${tSync(linesAdded === 1 ? 'costTracker.lineAdded' : 'costTracker.linesAdded', { count: linesAdded })}, ${tSync(linesRemoved === 1 ? 'costTracker.lineRemoved' : 'costTracker.linesRemoved', { count: linesRemoved })}\n` +
      `${modelUsageDisplay}`,
  )
}

function round(number: number, precision: number): number {
  return Math.round(number * precision) / precision
}

function addToTotalModelUsage(
  cost: number,
  usage: Usage,
  model: string,
  currency: string = 'CNY',
): ModelUsage {
  const modelUsage = getUsageForModel(model) ?? {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    webSearchRequests: 0,
    cost: 0,
    currency: 'CNY' as const,
    contextWindow: 0,
    maxOutputTokens: 0,
  }

  modelUsage.inputTokens += usage.inputTokens
  modelUsage.outputTokens += usage.outputTokens
  modelUsage.cacheReadInputTokens += usage.cacheReadInputTokens ?? 0
  modelUsage.cacheCreationInputTokens += usage.cacheCreationInputTokens ?? 0
  modelUsage.webSearchRequests += usage.extras?.webSearchRequests ?? 0
  modelUsage.cost += cost
  modelUsage.currency = currency
  modelUsage.contextWindow = getContextWindowForModel(model)
  modelUsage.maxOutputTokens = getModelMaxOutputTokens(model).default
  return modelUsage
}

export function addToTotalSessionCost(
  cost: number,
  usage: Usage,
  model: string,
  currency: string = 'CNY',
): number {
  const modelUsage = addToTotalModelUsage(cost, usage, model, currency)
  addToTotalCostState(cost, modelUsage, model, currency)
  addToTotalUncachedInputTokens(extractUncachedInputTokens(usage))
  incrementTotalSteps()

  const attrs = { model }

  getCostCounter()?.add(cost, attrs)
  getTokenCounter()?.add(usage.inputTokens, { ...attrs, type: 'input' })
  getTokenCounter()?.add(usage.outputTokens, { ...attrs, type: 'output' })
  getTokenCounter()?.add(usage.cacheReadInputTokens ?? 0, {
    ...attrs,
    type: 'cacheRead',
  })
  getTokenCounter()?.add(usage.cacheCreationInputTokens ?? 0, {
    ...attrs,
    type: 'cacheCreation',
  })

  return cost
}
