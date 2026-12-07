import type { PermissionMode } from '../permissions/permissionMode.js'
import { capitalize } from '../../utils/stringUtils.js'
import { MODEL_ALIASES, type ModelAlias } from './aliases.js'
import {
  parseUserSpecifiedModel,
  resolveSessionModel,
  type SessionModelSelection,
} from './model.js'

export const AGENT_MODEL_OPTIONS = [...MODEL_ALIASES, 'inherit'] as const
export type AgentModelAlias = (typeof AGENT_MODEL_OPTIONS)[number]

export type AgentModelOption = {
  value: AgentModelAlias
  label: string
  description: string
}

/**
 * Get the default subagent model. Returns 'inherit' so subagents inherit
 * the model from the parent thread.
 */
export function getDefaultSubagentModel(): string {
  return 'inherit'
}

/**
 * Get the effective model string for an agent.
 */
export function getAgentModel(
  agentModel: string | undefined,
  parentModel: string,
  toolSpecifiedModel?: ModelAlias,
  _permissionMode?: PermissionMode,
): string {
  const setting = getAgentModelSetting(agentModel, parentModel, toolSpecifiedModel)
  return setting ? parseUserSpecifiedModel(setting) : parentModel
}

function getAgentModelSetting(
  agentModel: string | undefined,
  parentModel: string,
  toolModel?: ModelAlias,
) {
  const forced = process.env.ZY_CODE_SUBAGENT_MODEL
  if (forced) return forced
  const setting = toolModel ?? agentModel ?? getDefaultSubagentModel()
  return setting === 'inherit' || aliasMatchesParentTier(setting, parentModel) ? undefined : setting
}

export function resolveAgentModelRoute(
  agentModel: string | undefined,
  parentModel: string,
  toolModel: ModelAlias | undefined,
  parentRoute: SessionModelSelection | undefined,
): SessionModelSelection | undefined {
  const setting = getAgentModelSetting(agentModel, parentModel, toolModel)
  return setting === undefined && parentRoute?.model === parentModel
    ? parentRoute
    : resolveSessionModel(setting ?? parentModel)
}

/**
 * Check if a tier alias (advanced/standard/compact) matches the parent model's
 * tier. When it does, the subagent inherits the parent's exact model string
 * instead of resolving the alias to a provider default.
 *
 * Prevents surprising downgrades: a user on a custom advanced-tier model (via /model) who
 * spawns a subagent with `model: advanced` should get that same advanced model, not whatever
 * getDefaultAdvancedModel() returns.
 * See https://github.com/anthropics/zy-code/issues/30815.
 *
 * Only bare tier aliases match. `advanced[1m]`, `best` fall through
 * since they carry semantics beyond "same tier as parent".
 */
function aliasMatchesParentTier(alias: string, parentModel: string): boolean {
  const m = parentModel.toLowerCase()
  switch (alias.toLowerCase()) {
    case 'advanced':
      return m.includes('advanced')
    case 'standard':
      return m.includes('standard')
    case 'compact':
      return m.includes('compact')
    default:
      return false
  }
}

export function getAgentModelDisplay(model: string | undefined): string {
  // When model is omitted, getDefaultSubagentModel() returns 'inherit' at runtime
  if (!model) {
    return 'Inherit from parent (default)'
  }
  if (model === 'inherit') {
    return 'Inherit from parent'
  }
  return capitalize(model)
}

/**
 * Get available model options for agents
 */
export function getAgentModelOptions(): AgentModelOption[] {
  return [
    {
      value: 'standard',
      label: 'Standard',
      description: 'Balanced performance - best for most agents',
    },
    {
      value: 'advanced',
      label: 'Advanced',
      description: 'Most capable for complex reasoning tasks',
    },
    {
      value: 'compact',
      label: 'Compact',
      description: 'Fast and efficient for simple tasks',
    },
    {
      value: 'inherit',
      label: 'Inherit from parent',
      description: 'Use the same model as the main conversation',
    },
  ]
}
