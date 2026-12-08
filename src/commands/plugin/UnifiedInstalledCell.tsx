import {
  ARROW_RIGHT,
  CROSS,
  POINTER,
  RADIO_OFF,
  TICK,
  TRIANGLE_UP_OUTLINE,
  WARNING,
} from '../../constants/figures.js'
import { Box, color, Text, useTheme } from '../../ink/index.js'
import { tSync } from '../../i18n/index.js'
import type { UnifiedInstalledItem } from './unifiedTypes.js'

function formatErrorCount(count: number): string {
  return tSync(
    count === 1 ? 'managePlugins.installedItem.error' : 'managePlugins.installedItem.errors',
    { count },
  )
}

type Props = {
  item: UnifiedInstalledItem
  isSelected: boolean
}
export function UnifiedInstalledCell({ item, isSelected }: Props) {
  const [theme] = useTheme()
  if (item.type === 'plugin') {
    let statusIcon: string
    let statusText: string
    if (item.pendingToggle) {
      statusIcon = color('suggestion', theme)(ARROW_RIGHT)
      statusText = tSync(
        item.pendingToggle === 'will-enable'
          ? 'managePlugins.installedItem.willEnable'
          : 'managePlugins.installedItem.willDisable',
      )
    } else {
      if (item.errorCount > 0) {
        statusIcon = color('error', theme)(CROSS)
        statusText = formatErrorCount(item.errorCount)
      } else {
        if (!item.isEnabled) {
          statusIcon = color('inactive', theme)(RADIO_OFF)
          statusText = tSync('managePlugins.disabled')
        } else {
          statusIcon = color('success', theme)(TICK)
          statusText = tSync('managePlugins.enabled')
        }
      }
    }
    return (
      <Box>
        {
          <Text color={isSelected ? 'suggestion' : undefined}>
            {isSelected ? `${POINTER} ` : '  '}
          </Text>
        }
        {<Text color={isSelected ? 'suggestion' : undefined}>{item.name}</Text>}
        {
          <Text dimColor={!isSelected}>
            {' '}
            {
              <Text backgroundColor="userMessageBackground">
                {tSync('managePlugins.installedItem.plugin')}
              </Text>
            }
          </Text>
        }
        {<Text dimColor={true}> · {item.marketplace}</Text>}
        {<Text dimColor={!isSelected}> · {statusIcon} </Text>}
        {<Text dimColor={!isSelected}>{statusText}</Text>}
      </Box>
    )
  }
  if (item.type === 'flagged-plugin') {
    const statusIcon_0 = color('warning', theme)(WARNING)
    return (
      <Box>
        {
          <Text color={isSelected ? 'suggestion' : undefined}>
            {isSelected ? `${POINTER} ` : '  '}
          </Text>
        }
        {<Text color={isSelected ? 'suggestion' : undefined}>{item.name}</Text>}
        {
          <Text dimColor={!isSelected}>
            {' '}
            {
              <Text backgroundColor="userMessageBackground">
                {tSync('managePlugins.installedItem.plugin')}
              </Text>
            }
          </Text>
        }
        {<Text dimColor={true}> · {item.marketplace}</Text>}
        {<Text dimColor={!isSelected}> · {statusIcon_0} </Text>}
        {<Text dimColor={!isSelected}>{tSync('managePlugins.removed')}</Text>}
      </Box>
    )
  }
  if (item.type === 'failed-plugin') {
    const statusIcon_1 = color('error', theme)(CROSS)
    const statusText_0 = tSync('managePlugins.installedItem.loadFailed', {
      errors: formatErrorCount(item.errorCount),
    })
    return (
      <Box>
        {
          <Text color={isSelected ? 'suggestion' : undefined}>
            {isSelected ? `${POINTER} ` : '  '}
          </Text>
        }
        {<Text color={isSelected ? 'suggestion' : undefined}>{item.name}</Text>}
        {
          <Text dimColor={!isSelected}>
            {' '}
            {
              <Text backgroundColor="userMessageBackground">
                {tSync('managePlugins.installedItem.plugin')}
              </Text>
            }
          </Text>
        }
        {<Text dimColor={true}> · {item.marketplace}</Text>}
        {<Text dimColor={!isSelected}> · {statusIcon_1} </Text>}
        {<Text dimColor={!isSelected}>{statusText_0}</Text>}
      </Box>
    )
  }
  let statusIcon_2: string
  let statusText_1: string
  if (item.status === 'connected') {
    statusIcon_2 = color('success', theme)(TICK)
    statusText_1 = tSync('mcp.connected')
  } else {
    if (item.status === 'disabled') {
      statusIcon_2 = color('inactive', theme)(RADIO_OFF)
      statusText_1 = tSync('mcp.disabled')
    } else {
      if (item.status === 'pending') {
        statusIcon_2 = color('inactive', theme)(RADIO_OFF)
        statusText_1 = tSync('mcp.connecting')
      } else {
        if (item.status === 'needs-auth') {
          statusIcon_2 = color('warning', theme)(TRIANGLE_UP_OUTLINE)
          statusText_1 = tSync('managePlugins.installedItem.authenticate')
        } else {
          statusIcon_2 = color('error', theme)(CROSS)
          statusText_1 = tSync('mcp.failed')
        }
      }
    }
  }
  if (item.indented) {
    return (
      <Box>
        {
          <Text color={isSelected ? 'suggestion' : undefined}>
            {isSelected ? `${POINTER} ` : '  '}
          </Text>
        }
        {<Text dimColor={!isSelected}>└ </Text>}
        {<Text color={isSelected ? 'suggestion' : undefined}>{item.name}</Text>}
        {
          <Text dimColor={!isSelected}>
            {' '}
            {
              <Text backgroundColor="userMessageBackground">
                {tSync('managePlugins.installedItem.mcp')}
              </Text>
            }
          </Text>
        }
        {<Text dimColor={!isSelected}> · {statusIcon_2} </Text>}
        {<Text dimColor={!isSelected}>{statusText_1}</Text>}
      </Box>
    )
  }
  return (
    <Box>
      {
        <Text color={isSelected ? 'suggestion' : undefined}>
          {isSelected ? `${POINTER} ` : '  '}
        </Text>
      }
      {<Text color={isSelected ? 'suggestion' : undefined}>{item.name}</Text>}
      {
        <Text dimColor={!isSelected}>
          {' '}
          {
            <Text backgroundColor="userMessageBackground">
              {tSync('managePlugins.installedItem.mcp')}
            </Text>
          }
        </Text>
      }
      {<Text dimColor={!isSelected}> · {statusIcon_2} </Text>}
      {<Text dimColor={!isSelected}>{statusText_1}</Text>}
    </Box>
  )
}
