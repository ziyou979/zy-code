import { feature } from 'bun:bundle'
import { getIsNonInteractiveSession } from '../../bootstrap/runtime/runtimeContext.js'
import { isEnvTruthy } from '../../services/infra/envUtils.js'
import { EXPLORE_AGENT } from './built-in/exploreAgent.js'
import { GENERAL_PURPOSE_AGENT } from './built-in/generalPurposeAgent.js'
import { PLAN_AGENT } from './built-in/planAgent.js'
import { VERIFICATION_AGENT } from './built-in/verificationAgent.js'
import { ZY_CODE_GUIDE_AGENT } from './built-in/zyCodeGuideAgent.js'
import type { AgentDefinition } from './loadAgentsDir.js'

export function areExplorePlanAgentsEnabled(): boolean {
  // 始终启用 Explore/Plan，绕过构建期 feature flag 与 GrowthBook 运行期 flag。
  // 原因：USER_TYPE='external' 构建下无 env/config override 通道，且远端 GrowthBook
  // 对 zy_explore_plan_agent 评估为 false 会覆盖源码默认值。
  return true
}

export function getBuiltInAgents(): AgentDefinition[] {
  // Allow disabling all built-in agents via env var (useful for SDK users who want a blank slate)
  // Only applies in noninteractive mode (SDK/API usage)
  if (
    isEnvTruthy(process.env.CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS) &&
    getIsNonInteractiveSession()
  ) {
    return []
  }

  if (feature('COORDINATOR_MODE') && isEnvTruthy(process.env.ZY_CODE_COORDINATOR_MODE)) {
    // 编排器协议使用 worker 类型。复用通用代理的提示和工具配置，
    // 实际工具集仍由 AgentTool 按工作代理的权限上下文计算。
    return [
      {
        ...GENERAL_PURPOSE_AGENT,
        agentType: 'worker',
        whenToUse: 'Execute an assigned research, implementation, or verification task.',
      },
    ]
  }

  const agents: AgentDefinition[] = [GENERAL_PURPOSE_AGENT]

  if (areExplorePlanAgentsEnabled()) {
    agents.push(EXPLORE_AGENT, PLAN_AGENT)
  }

  // Include Code Guide agent for non-SDK entrypoints
  const isNonSdkEntrypoint =
    process.env.ZY_CODE_ENTRYPOINT !== 'sdk-ts' &&
    process.env.ZY_CODE_ENTRYPOINT !== 'sdk-py' &&
    process.env.ZY_CODE_ENTRYPOINT !== 'sdk-cli'

  if (isNonSdkEntrypoint) {
    agents.push(ZY_CODE_GUIDE_AGENT)
  }

  // dev 启动已通过 --feature=VERIFICATION_AGENT 对齐生产构建（见 package.json），
  // 恢复标准 feature 包裹，不再需要显式绕过。
  if (feature('VERIFICATION_AGENT')) {
    agents.push(VERIFICATION_AGENT)
  }

  return agents
}
