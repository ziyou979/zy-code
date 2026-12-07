// Agent Wizard Types

import type { AgentColorName } from '../../../tools/AgentTool/agentColorManager.js'
import type { AgentMemoryScope } from '../../../tools/AgentTool/agentMemory.js'
import type { CustomAgentDefinition } from '../../../tools/AgentTool/loadAgentsDir.js'
import type { SettingSource } from '../../../services/settings/constants.js'

export interface AgentWizardData {
  [key: string]: unknown
  name?: string
  description?: string
  color?: AgentColorName
  model?: string
  tools?: string[]
  selectedTools?: string[]
  selectedModel?: string
  location?: SettingSource
  memoryEnabled?: boolean
  finalAgent?: CustomAgentDefinition
  systemPrompt?: string
  generationPrompt?: string
  selectedMemory?: AgentMemoryScope
  wasGenerated?: boolean
  generatedAgent?: unknown
  isGenerating?: boolean
  method?: 'generate' | 'manual'
  agentType?: string
  whenToUse?: string
  selectedColor?: AgentColorName | undefined
}
