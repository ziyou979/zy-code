import { useEffect, useReducer } from 'react'
import { onGrowthBookRefresh } from '../services/analytics/growthbook.js'
import {
  getDefaultMainLoopModelSetting,
  getMainLoopModel,
  type ModelName,
  parseUserSpecifiedModel,
} from '../services/model/model.js'
import { isModelAllowed } from '../services/model/modelAllowlist.js'
import { useAppState } from '../state/AppState.js'
import { tSync } from '../i18n/index.js'

// The value of the selector is a full model name that can be used directly in
// API calls. Use this over getMainLoopModel() when the component needs to
// update upon a model config change.
export function useMainLoopModel(): ModelName {
  const mainLoopModel = useAppState((s) => s.mainLoopModel)
  const mainLoopModelForSession = useAppState((s) => s.mainLoopModelForSession)
  const sessionModel = useAppState((s) => s.sessionModel)
  const allowedSessionModel = useAppState((s) =>
    s.sessionModel && isModelAllowed(s.sessionModel.model) ? s.sessionModel.model : undefined,
  )

  // parseUserSpecifiedModel reads zy_ant_model_override via
  // _CACHED_MAY_BE_STALE (in resolveAntModel). Until GB init completes,
  // that's the stale disk cache; after, it's the in-memory remoteEval map.
  // AppState doesn't change when GB init finishes, so we subscribe to the
  // refresh signal and force a re-render to re-resolve with fresh values.
  // Without this, the alias resolution is frozen until something else
  // happens to re-render the component — the API would sample one model
  // while /model (which also re-resolves) displays another.
  const [, forceRerender] = useReducer((x) => x + 1, 0)
  useEffect(() => onGrowthBookRefresh(forceRerender), [])

  const resolvedModel = sessionModel
    ? (allowedSessionModel ?? getMainLoopModel())
    : (mainLoopModelForSession ?? mainLoopModel ?? getDefaultMainLoopModelSetting())
  if (!resolvedModel) {
    throw new Error(tSync('settings.noDefaultModel'))
  }
  return sessionModel ? resolvedModel : parseUserSpecifiedModel(resolvedModel)
}
