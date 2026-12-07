import {
  getMainLoopModelOverride,
  getStartupModelDefaults,
  setSessionModel,
} from '../../bootstrap/runtime/runtimeContext.js'
import type { AppState } from '../../state/AppStateStore.js'
import { resolveEffortForModel, toPersistableEffort } from '../effort/effort.js'
import { getProviderEntry } from './providerRegistry.js'
import { isModelAllowed } from './modelAllowlist.js'
import { shouldEnableThinkingByDefault } from '../messages/thinking.js'
import { readSessionSidecar } from '../session-storage/sessionSidecar.js'
import {
  resolveSessionModel,
  type ModelSetting,
  type ResolvedModelReference,
  type SessionModelSelection,
} from './model.js'

type SessionModelState = Pick<
  AppState,
  'sessionModel' | 'mainLoopModelForSession' | 'effortValue' | 'thinkingEnabled'
>

/** 初始化和恢复使用同一套选择。显式启动参数优先于会话记录。 */
export function initializeSessionModel(
  effort: AppState['effortValue'],
  options: {
    transcriptPath?: string
    modelOverride?: string
    effortOverride?: boolean
    useStartupDefaults?: boolean
    agentModel?: string
  } = {},
): SessionModelState {
  const stored = options.transcriptPath
    ? readSessionSidecar(options.transcriptPath)?.sessionModel
    : undefined
  const saved =
    stored &&
    typeof stored.model === 'string' &&
    stored.model &&
    getProviderEntry(stored.provider) &&
    isModelAllowed(stored.model)
      ? stored
      : undefined
  const startup = options.useStartupDefaults ? getStartupModelDefaults() : undefined
  const agentModel = options.agentModel === 'inherit' ? undefined : options.agentModel
  // 恢复旧会话可以使用其 agent 模型。新会话只沿用启动参数与当前磁盘配置。
  const fallbackModel = startup
    ? (startup.model ?? agentModel)
    : (agentModel ?? getMainLoopModelOverride())
  const requestedModel = options.modelOverride ?? fallbackModel
  let selection = options.modelOverride === undefined ? saved : undefined
  if (!selection) {
    const resolved = resolveSessionModel(requestedModel === 'default' ? undefined : requestedModel)
    selection =
      resolved && isModelAllowed(resolved.model) ? resolved : resolveSessionModel(undefined)
  }
  const defaultEffort = startup?.effort ?? effort
  const selectedEffort =
    options.effortOverride || options.modelOverride !== undefined
      ? defaultEffort
      : (saved?.effort ?? defaultEffort)
  const state = toModelState(selection, selectedEffort)
  setSessionModel(state.sessionModel)
  return state
}

/** Picker 候选携带实际连接，同名模型也可以在当前会话中切换。 */
export function selectSessionModel(
  state: AppState,
  model: ModelSetting,
  effort?: AppState['effortValue'],
  reference?: SessionModelSelection,
): AppState {
  const selection = reference ?? resolveSessionModel(model)
  const nextEffort =
    effort ?? (selection ? resolveEffortForModel(selection.model, state.effortValue) : undefined)
  return { ...state, ...toModelState(selection, nextEffort) }
}

/** 用户在确认降级期间切换过连接时，保留较新的会话选择。 */
export function applySessionModelFailover(
  state: AppState,
  previous: ResolvedModelReference,
  next: ResolvedModelReference,
): AppState {
  const active = state.sessionModel
  if (
    !active ||
    active.model !== previous.model ||
    active.provider !== previous.provider ||
    active.authProfile !== previous.authProfile ||
    !next.provider
  ) {
    return state
  }
  return selectSessionModel(state, next.model, undefined, {
    model: next.model,
    provider: next.provider,
    authProfile: next.authProfile,
    tier: active.tier,
  })
}

function toModelState(
  selection: SessionModelSelection | undefined,
  effort: AppState['effortValue'],
): SessionModelState {
  return {
    sessionModel: selection && { ...selection, effort: toPersistableEffort(effort) },
    mainLoopModelForSession: selection?.model ?? null,
    effortValue: effort,
    thinkingEnabled: shouldEnableThinkingByDefault(selection?.model),
  }
}
