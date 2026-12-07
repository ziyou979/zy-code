// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
import { WARNING } from '../../constants/figures.js'
import { Box, Text } from '../../ink/index.js'
import * as React from 'react'
import {
  getLargeMemoryFiles,
  MAX_MEMORY_CHARACTER_COUNT,
  type MemoryFileInfo,
} from '../../services/memory/agentsMd.js'
import { getCwd } from '../../services/environment/cwd.js'
import { relative } from 'node:path'
import { formatNumber } from '../../utils/format.js'
import { getApiKeyWithSource, getAuthTokenSource } from '../../services/auth/auth.js'
import { getGlobalConfig } from '../../services/config/config.js'
import { isAnthropicProvider } from '../../services/model/providers.js'
import { getMainLoopModel, getProviderForModel } from '../../services/model/model.js'
import type { AgentDefinitionsResult } from '../../tools/AgentTool/loadAgentsDir.js'
import {
  getAgentDescriptionsTotalTokens,
  AGENT_DESCRIPTIONS_THRESHOLD,
} from '../../services/status/statusNoticeHelpers.js'
import { tSync } from '../../i18n/index.js'

// Types
export type StatusNoticeType = 'warning' | 'info'
export type StatusNoticeContext = {
  config: ReturnType<typeof getGlobalConfig>
  agentDefinitions?: AgentDefinitionsResult
  memoryFiles: MemoryFileInfo[]
}
export type StatusNoticeDefinition = {
  id: string
  type: StatusNoticeType
  isActive: (context: StatusNoticeContext) => boolean
  render: (context: StatusNoticeContext) => React.ReactNode
}

// Individual notice definitions
const largeMemoryFilesNotice: StatusNoticeDefinition = {
  id: 'large-memory-files',
  type: 'warning',
  isActive: (ctx) => getLargeMemoryFiles(ctx.memoryFiles).length > 0,
  render: (ctx) => {
    const largeMemoryFiles = getLargeMemoryFiles(ctx.memoryFiles)
    return (
      <>
        {largeMemoryFiles.map((file) => {
          const displayPath = file.path.startsWith(getCwd())
            ? relative(getCwd(), file.path)
            : file.path
          return (
            <Box key={file.path} flexDirection="row">
              <Text color="warning">{WARNING}</Text>
              <Text color="warning">
                {tSync('statusNotice.memorySize', {
                  path: displayPath,
                  size: formatNumber(file.content.length),
                  limit: formatNumber(MAX_MEMORY_CHARACTER_COUNT),
                })}
                <Text dimColor>{tSync('statusNotice.editMemory', { command: '/memory' })}</Text>
              </Text>
            </Box>
          )
        })}
      </>
    )
  },
}
const apiKeyConflictNotice: StatusNoticeDefinition = {
  id: 'api-key-conflict',
  type: 'warning',
  isActive: () => {
    // 此通知专门处理旧 primaryApiKey（Anthropic Console key）残留；其他 provider
    // 的 API key / OAuth 都按命名连接存储，不共享该旧字段。
    const model = getMainLoopModel()
    if (!isAnthropicProvider(getProviderForModel(model), model)) {
      return false
    }

    // legacy primaryApiKey 磁盘残留 + 当前已用 settings/auth.json key → 提示清理
    // （keychain 迁移后由 getApiKeyWithSource 一次性并入 auth.json）
    const { source: apiKeySource } = getApiKeyWithSource({
      skipRetrievingKeyFromApiKeyHelper: true,
    })
    return (
      !!getGlobalConfig().primaryApiKey &&
      (apiKeySource === 'settingsApiKey' || apiKeySource === 'apiKeyHelper')
    )
  },
  render: () => {
    const { source: apiKeySource } = getApiKeyWithSource({
      skipRetrievingKeyFromApiKeyHelper: true,
    })
    return (
      <Box flexDirection="row" marginTop={1}>
        <Text color="warning">{WARNING}</Text>
        <Text color="warning">
          {tSync('statusNotice.legacyApiKeyConflict', {
            source: apiKeySource,
            command: 'zy /logout',
          })}
        </Text>
      </Box>
    )
  },
}
const bothAuthMethodsNotice: StatusNoticeDefinition = {
  id: 'both-auth-methods',
  type: 'warning',
  isActive: () => {
    // 此通知检查旧 Anthropic 认证来源之间的冲突。xAI、OpenAI Codex、GitHub Copilot
    // 等 OAuth 已按命名连接隔离，不应套用旧的全局 token 冲突规则。
    const model = getMainLoopModel()
    if (!isAnthropicProvider(getProviderForModel(model), model)) {
      return false
    }

    const { source: apiKeySource } = getApiKeyWithSource({
      skipRetrievingKeyFromApiKeyHelper: true,
    })
    const authTokenInfo = getAuthTokenSource()
    // 当两个函数都识别到同一个 API key 来源时，不视为冲突。
    return (
      apiKeySource !== 'none' &&
      authTokenInfo.source !== 'none' &&
      !(apiKeySource === 'apiKeyHelper' && authTokenInfo.source === 'apiKeyHelper') &&
      !(apiKeySource === 'settingsApiKey' && authTokenInfo.source === 'settingsApiKey')
    )
  },
  render: () => {
    const { source: apiKeySource } = getApiKeyWithSource({
      skipRetrievingKeyFromApiKeyHelper: true,
    })
    const authTokenInfo = getAuthTokenSource()
    return (
      <Box flexDirection="column" marginTop={1}>
        <Box flexDirection="row">
          <Text color="warning">{WARNING}</Text>
          <Text color="warning">
            {tSync('statusNotice.authConflict', { token: authTokenInfo.source, key: apiKeySource })}
          </Text>
        </Box>
        <Box flexDirection="column" marginLeft={3}>
          <Text color="warning">
            {tSync('statusNotice.authSuggestion', {
              source: authTokenInfo.source === 'oauth' ? 'OAuth' : authTokenInfo.source,
              action:
                apiKeySource === 'settingsApiKey'
                  ? tSync('statusNotice.ignoreApiKey', {
                      variable: 'ZY_API_KEY',
                      command: 'zy /logout',
                    })
                  : apiKeySource === 'apiKeyHelper'
                    ? tSync('statusNotice.removeKeyHelper', {
                        setting: 'apiKeyHelper',
                        file: 'auth.json',
                      })
                    : 'zy /logout',
            })}
          </Text>
          <Text color="warning">
            {tSync('statusNotice.authSuggestion', {
              source: apiKeySource,
              action:
                authTokenInfo.source === 'oauth'
                  ? tSync('statusNotice.signOut', { command: 'zy /logout' })
                  : tSync('statusNotice.unsetVariable', { variable: authTokenInfo.source }),
            })}
          </Text>
        </Box>
      </Box>
    )
  },
}
const largeAgentDescriptionsNotice: StatusNoticeDefinition = {
  id: 'large-agent-descriptions',
  type: 'warning',
  isActive: (context) => {
    const totalTokens = getAgentDescriptionsTotalTokens(context.agentDefinitions)
    return totalTokens > AGENT_DESCRIPTIONS_THRESHOLD
  },
  render: (context) => {
    const totalTokens = getAgentDescriptionsTotalTokens(context.agentDefinitions)
    return (
      <Box flexDirection="row">
        <Text color="warning">{WARNING}</Text>
        <Text color="warning">
          {tSync('statusNotice.agentDescriptionSize', {
            count: formatNumber(totalTokens),
            limit: formatNumber(AGENT_DESCRIPTIONS_THRESHOLD),
          })}
          <Text dimColor>{tSync('statusNotice.manageAgents', { command: '/agents' })}</Text>
        </Text>
      </Box>
    )
  },
}
// All notice definitions
export const statusNoticeDefinitions: StatusNoticeDefinition[] = [
  largeMemoryFilesNotice,
  largeAgentDescriptionsNotice,
  apiKeyConflictNotice,
  bothAuthMethodsNotice,
]

// Helper functions for external use
export function getActiveNotices(context: StatusNoticeContext): StatusNoticeDefinition[] {
  return statusNoticeDefinitions.filter((notice) => notice.isActive(context))
}
