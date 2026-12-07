import type { MCPServerConnection } from '../../services/mcp/types.js'
import type { PluginScope } from '../../services/plugins/schemas.js'
import type { LoadedPlugin, PluginError } from '../../services/plugins/types.js'

// biome-ignore lint/suspicious/noExplicitAny: 运行时动态类型处理
export type ViewState = any

export type PluginSettingsProps = {
  onComplete: () => void
  initialView?: ViewState
  pluginName?: string
  initialTab?: string
}

export interface PluginInfo {
  name: string
  description: string
  version: string
  source: string
  enabled: boolean
}

export interface MarketplaceInfo {
  name: string
  url: string
  plugins: PluginInfo[]
}

type InstalledItem = { id: string; name: string; description?: string }

export type UnifiedInstalledItem = InstalledItem &
  (
    | {
        type: 'plugin'
        marketplace: string
        scope: PluginScope | 'builtin'
        isEnabled: boolean
        errorCount: number
        errors: PluginError[]
        plugin: LoadedPlugin
        pendingEnable?: boolean
        pendingUpdate?: boolean
        pendingToggle?: 'will-enable' | 'will-disable'
      }
    | {
        type: 'failed-plugin'
        marketplace: string
        scope: PluginScope
        errorCount: number
        errors: PluginError[]
      }
    | {
        type: 'flagged-plugin'
        marketplace: string
        scope: 'flagged'
        reason: 'delisted'
        text: string
        flaggedAt: string
      }
    | {
        type: 'mcp'
        scope: MCPServerConnection['config']['scope'] | 'managed'
        status: MCPServerConnection['type']
        client: MCPServerConnection
        indented?: boolean
      }
  )
