import React from 'react'
import { MessageResponse } from '../../components/MessageResponse.js'
import { extractTag } from '../../services/messages/predicates.js'
import { FallbackToolUseErrorMessage } from '../../components/FallbackToolUseErrorMessage.js'
import { TOOL_SUMMARY_MAX_LENGTH } from '../../constants/toolLimits.js'
import { tSync } from '../../i18n/index.js'
import { Text } from '../../ink/index.js'
import type { ToolResultBlock } from '../../types/llm.js'
import { FILE_NOT_FOUND_CWD_NOTE, getDisplayPath } from '../../services/infra/file.js'
import { truncate } from '../../utils/truncate.js'
import { GrepTool } from '../GrepTool/GrepTool.js'
export function userFacingName(): string {
  // 工具名固定为英文标识，不走 i18n（与命令名一致，如 Bash/Read）
  return 'Search'
}
export function renderToolUseMessage(
  {
    pattern,
    path,
  }: Partial<{
    pattern: string
    path: string
  }>,
  {
    verbose,
  }: {
    verbose: boolean
  },
): React.ReactNode {
  if (!pattern) {
    return null
  }
  if (!path) {
    return `pattern: "${pattern}"`
  }
  return `pattern: "${pattern}", path: "${verbose ? path : getDisplayPath(path)}"`
}
export function renderToolUseErrorMessage(
  result: ToolResultBlock['content'],
  {
    verbose,
  }: {
    verbose: boolean
  },
): React.ReactNode {
  if (!verbose && typeof result === 'string' && extractTag(result, 'tool_use_error')) {
    const errorMessage = extractTag(result, 'tool_use_error')
    if (errorMessage?.includes(FILE_NOT_FOUND_CWD_NOTE)) {
      return (
        <MessageResponse>
          <Text color="error">{tSync('glob.fileNotFound')}</Text>
        </MessageResponse>
      )
    }
    return (
      <MessageResponse>
        <Text color="error">{tSync('glob.errorSearching')}</Text>
      </MessageResponse>
    )
  }
  return <FallbackToolUseErrorMessage result={result} verbose={verbose} />
}

// 注意：GlobTool 复用 GrepTool 的 renderToolResultMessage
export const renderToolResultMessage = GrepTool.renderToolResultMessage
export function getToolUseSummary(
  input:
    | Partial<{
        pattern: string
        path: string
      }>
    | undefined,
): string | null {
  if (!input?.pattern) {
    return null
  }
  return truncate(input.pattern, TOOL_SUMMARY_MAX_LENGTH)
}
