/**
 * 多 auth 候选链的失效切换逻辑（与 withRetry 同模型重试正交）。
 *
 * withRetry 在同一候选上耗尽后抛出 CannotRetryError；
 * 本模块判定是否应推进 sticky 并返回下一候选。
 */

import { getInitialSettings } from '../settings/settings.js'
import { getSessionModel } from '../../bootstrap/runtime/runtimeContext.js'
import type { SettingsJson } from '../settings/types.js'
import { isAPIError } from '../../types/llm.js'
import { errorMessage } from '../../utils/errors.js'
import { CannotRetryError } from '../api/withRetry.js'
import { memoizeWithLRU } from '../../utils/memoize.js'
import {
  advanceModelCandidate,
  getAuthProfileForModelFromSettings,
  getModelCandidatesForTier,
  getProviderForModelFromSettings,
  isModelFailoverEnabled,
  type ResolvedModelReference,
  type SessionModelSelection,
} from './model.js'
import { getModelFailoverConfig, type ModelChainFailoverReason } from './modelChainState.js'
import { isModelAllowed } from './modelAllowlist.js'
import { getAPIProvider } from './providers.js'

/** 同一候选连续「整轮 withRetry 耗尽」次数 */
const defaultCounts = new Map<string, number>()
let taskCounts = new WeakMap<AbortController, Map<string | undefined, Map<string, number>>>()
const sessionCounts = memoizeWithLRU(
  (_sessionId: string) => new Map<string, number>(),
  (sessionId) => sessionId,
  32,
)

type FailureContext = {
  counts: Map<string, number>
  route?: SessionModelSelection
}

export function getAuthChainFailureCounts(
  sessionId: string,
  task?: AbortController,
  agentId?: string,
): Map<string, number> {
  if (!task) return sessionCounts(sessionId)
  let agents = taskCounts.get(task)
  if (!agents) {
    agents = new Map()
    taskCounts.set(task, agents)
  }
  // 同步 worker 可能共用父任务 AbortController，失败计数仍按 Agent 隔离。
  const existing = agents.get(agentId)
  if (existing) return existing
  const counts = new Map<string, number>()
  agents.set(agentId, counts)
  return counts
}

function countKey(tier: string, candidate: ResolvedModelReference): string {
  return JSON.stringify([tier, candidate.model, candidate.provider, candidate.authProfile])
}

export function clearAuthChainFailureCounts(): void {
  defaultCounts.clear()
  taskCounts = new WeakMap()
  sessionCounts.cache.clear()
}

function unwrapError(error: unknown): unknown {
  if (error instanceof CannotRetryError) {
    return error.originalError
  }
  return error
}

/**
 * 判断错误是否属于「可切换 auth」类（认证 / 限流耗尽 / 配额）。
 * 529/5xx 不在此列。
 */
export function classifyAuthChainSwitchableError(error: unknown): ModelChainFailoverReason | null {
  // 候选切换只发生在同一模型的重试策略明确耗尽之后。普通业务错误、
  // 本地校验错误或偶发单次错误不得仅凭文案触发跨 provider 切换。
  if (!(error instanceof CannotRetryError)) {
    return null
  }
  const e = unwrapError(error)

  if (isAPIError(e)) {
    if (e.status === 401 || e.status === 403) {
      return 'auth_failed'
    }
    if (e.status === 429) {
      return 'rate_limit_exhausted'
    }
    if (e.status === 402) {
      return 'quota_exhausted'
    }
  }

  const msg = errorMessage(e).toLowerCase()
  if (
    msg.includes('insufficient_quota') ||
    msg.includes('quota exceeded') ||
    msg.includes('billing') ||
    msg.includes('payment required') ||
    msg.includes('credit balance')
  ) {
    return 'quota_exhausted'
  }
  if (msg.includes('rate limit') || msg.includes('too many requests')) {
    return 'rate_limit_exhausted'
  }
  if (
    msg.includes('invalid api key') ||
    msg.includes('authentication') ||
    msg.includes('unauthorized') ||
    msg.includes('permission_denied') ||
    msg.includes('not authorized')
  ) {
    return 'auth_failed'
  }

  return null
}

/** 从 settings 解析当前主循环档位名 */
export function getActiveModelTier(settings?: SettingsJson | null): string {
  const s = settings ?? getOptionalSettings()
  return s?.mainLoopModel ?? 'standard'
}

function getOptionalSettings(): SettingsJson | undefined {
  try {
    return getInitialSettings()
  } catch {
    return undefined
  }
}

/**
 * 在当前模型整轮失败后尝试推进候选链。
 * 成功时返回下一候选；否则 null。
 */
export function tryAdvanceAuthChainOnError(
  currentModel: string,
  error: unknown,
  settings: SettingsJson | null | undefined = getOptionalSettings(),
  sessionOwned = false,
  failure?: FailureContext,
): {
  from: ResolvedModelReference
  next: ResolvedModelReference
  reason: ModelChainFailoverReason
  fromIndex: number
  toIndex: number
  tier: string
  mode: 'confirm' | 'notify' | 'off'
  commit: () => ResolvedModelReference | null
  decline: () => void
} | null {
  const resolvedSettings = settings ?? undefined
  if (!isModelFailoverEnabled(resolvedSettings)) {
    return null
  }

  const reason = classifyAuthChainSwitchableError(error)
  if (!reason) {
    return null
  }

  const fallbackProvider = getAPIProvider()
  const activeSessionModel = sessionOwned ? getSessionModel() : undefined
  const pinned =
    failure?.route ?? (activeSessionModel?.model === currentModel ? activeSessionModel : undefined)
  const tier = pinned?.tier ?? getActiveModelTier(resolvedSettings)
  const activeProvider =
    pinned?.provider ??
    getProviderForModelFromSettings(resolvedSettings, currentModel, fallbackProvider)
  const activeAuthProfile = pinned
    ? pinned.authProfile
    : getAuthProfileForModelFromSettings(resolvedSettings, currentModel, activeProvider)
  const candidates = getModelCandidatesForTier(tier, resolvedSettings, activeProvider)
  if (candidates.length < 2) {
    return null
  }

  // provider/model 必须同时吻合。无法定位时禁止猜测索引，否则可能无异常跳链。
  const fromIndex = candidates.findIndex(
    (candidate) =>
      candidate.model === currentModel &&
      candidate.provider === activeProvider &&
      candidate.authProfile === activeAuthProfile,
  )
  if (fromIndex < 0) {
    return null
  }
  const from = candidates[fromIndex]!

  const counts = failure?.counts ?? defaultCounts
  const key = countKey(tier, from)
  const prev = counts.get(key) ?? 0
  const nextCount = prev + 1
  counts.set(key, nextCount)

  const { maxConsecutiveFailures } = getModelFailoverConfig(resolvedSettings)
  if (nextCount < maxConsecutiveFailures) {
    return null
  }

  // 仅提议：sticky 只在 commit 时写入，confirm 确认前不落盘
  const toIndex = failure
    ? candidates.findIndex(
        (candidate, index) => index > fromIndex && isModelAllowed(candidate.model),
      )
    : fromIndex + 1
  const peek = toIndex >= 0 ? candidates[toIndex] : undefined
  if (!peek) {
    return null
  }
  const next = { ...peek, candidateIndex: toIndex }
  const commit = () => {
    // 已绑定会话只切换本次会话的连接，避免将降级写成新会话默认。
    const done =
      pinned || failure
        ? next
        : advanceModelCandidate(tier, fromIndex, reason, resolvedSettings, activeProvider)
    if (done) {
      // 推进成功：清零旧计数，新候选从 0 计
      counts.delete(key)
      counts.delete(countKey(tier, next))
    }
    return done
  }
  // 拒绝/取消：清零计数，阈值重新累计
  const decline = () => void counts.delete(key)

  return {
    from,
    next,
    reason,
    fromIndex,
    toIndex: next.candidateIndex ?? toIndex,
    tier,
    commit,
    decline,
    mode: getModelFailoverConfig(resolvedSettings).mode,
  }
}

/** 请求成功时清除该模型相关失败计数 */
export function noteAuthChainSuccess(
  currentModel: string,
  settings?: SettingsJson | null,
  sessionOwned = false,
  failure?: FailureContext,
): void {
  const s = settings ?? getOptionalSettings()
  const selection = sessionOwned ? getSessionModel() : undefined
  const pinned = failure?.route ?? (selection?.model === currentModel ? selection : undefined)
  const tier = pinned?.tier ?? getActiveModelTier(s)
  const provider = pinned?.provider ?? getProviderForModelFromSettings(s, currentModel)
  const authProfile = pinned
    ? pinned.authProfile
    : getAuthProfileForModelFromSettings(s, currentModel, provider)
  const candidates = getModelCandidatesForTier(tier, s, provider)
  const match = candidates.find(
    (candidate) =>
      candidate.model === currentModel &&
      candidate.provider === provider &&
      candidate.authProfile === authProfile,
  )
  if (match) (failure?.counts ?? defaultCounts).delete(countKey(tier, match))
}
