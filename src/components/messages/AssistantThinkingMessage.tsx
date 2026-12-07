import { tSync } from '../../i18n/index.js'
import { Box, Text } from '../../ink/index.js'
import type { ThinkingBlock } from '../../types/llm.js'
import { CtrlOToExpand } from '../CtrlOToExpand.js'
import { Markdown } from '../Markdown.js'

type Props = {
  param: Pick<ThinkingBlock, 'type' | 'thinking'>
  addMargin: boolean
  isTranscriptMode: boolean
  verbose: boolean
  /** When true, hide this thinking block entirely (used for past thinking in transcript mode) */
  hideInTranscript?: boolean
}
export function AssistantThinkingMessage({
  param: thinkingBlock,
  addMargin = false,
  isTranscriptMode,
  verbose,
  hideInTranscript = false,
}: Props) {
  const { thinking } = thinkingBlock
  if (!thinking) {
    return null
  }
  if (hideInTranscript) {
    return null
  }
  const shouldShowFullThinking = isTranscriptMode || verbose
  if (!shouldShowFullThinking) {
    return (
      <Box marginTop={addMargin ? 1 : 0}>
        {
          <Text dimColor>
            {'▸ '}
            {tSync('assistantThinking.finished')} <CtrlOToExpand />
          </Text>
        }
      </Box>
    )
  }
  return (
    <Box flexDirection="column" marginTop={addMargin ? 1 : 0} width="100%">
      <Text dimColor>
        {'▾ '}
        {tSync('assistantThinking.finished')}
      </Text>
      <Box paddingLeft={2} flexDirection="column">
        <Markdown dimColor>{thinking}</Markdown>
      </Box>
    </Box>
  )
}
