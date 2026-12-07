import { Box, color, Link, Text, useTheme } from '../../ink/index.js'
import { SandboxManager } from '../../services/sandbox/sandboxAdapter.js'
import type { CommandResultDisplay } from '../../commands/types.js'
import { tSync } from '../../i18n/index.js'
import { type OptionWithDescription, Select } from '../CustomSelect/select.js'
import { useTabHeaderFocus } from '../design-system/Tabs.js'

type Props = {
  onComplete: (
    result?: string,
    options?: {
      display?: CommandResultDisplay
    },
  ) => void
}
type OverrideMode = 'open' | 'closed'
export function SandboxOverridesTab({ onComplete }: Props) {
  const isEnabled = SandboxManager.isSandboxingEnabled()
  const isLocked = SandboxManager.areSandboxSettingsLockedByPolicy()
  const currentAllowUnsandboxed = SandboxManager.areUnsandboxedCommandsAllowed()
  if (!isEnabled) {
    return (
      <Box flexDirection="column" paddingY={1}>
        <Text color="subtle">{tSync('sandbox.override.disabled')}</Text>
      </Box>
    )
  }
  if (isLocked) {
    return (
      <Box flexDirection="column" paddingY={1}>
        {<Text color="subtle">{tSync('sandbox.override.locked')}</Text>}
        <Box marginTop={1}>
          <Text dimColor={true}>
            {tSync('sandbox.override.currentSetting', {
              mode: tSync(
                currentAllowUnsandboxed ? 'sandbox.override.fallback' : 'sandbox.override.strict',
              ),
            })}
          </Text>
        </Box>
      </Box>
    )
  }
  return (
    <OverridesSelect
      onComplete={onComplete}
      currentMode={currentAllowUnsandboxed ? 'open' : 'closed'}
    />
  )
}

// 只有实际显示选择器时才登记向下键，避免只读页失去页签焦点后无法返回。
function OverridesSelect({ onComplete, currentMode }: Props & { currentMode: OverrideMode }) {
  const [theme] = useTheme()
  const { headerFocused, focusHeader } = useTabHeaderFocus()
  const currentIndicator = color('success', theme)(`(${tSync('sandbox.settings.current')})`)
  const fallback = tSync('sandbox.override.fallback')
  const strict = tSync('sandbox.override.strict')
  const options: OptionWithDescription<OverrideMode>[] = [
    {
      label: currentMode === 'open' ? `${fallback} ${currentIndicator}` : fallback,
      value: 'open',
    },
    {
      label: currentMode === 'closed' ? `${strict} ${currentIndicator}` : strict,
      value: 'closed',
    },
  ]
  const handleSelect = async function handleSelect(mode: OverrideMode) {
    await SandboxManager.setSandboxSettings({
      allowUnsandboxedCommands: mode === 'open',
    })
    onComplete(
      tSync(
        mode === 'open' ? 'sandbox.override.fallbackEnabled' : 'sandbox.override.strictEnabled',
      ),
    )
  }
  return (
    <Box flexDirection="column" paddingY={1}>
      {
        <Box marginBottom={1}>
          <Text bold={true}>{tSync('sandbox.override.configure')}</Text>
        </Box>
      }
      {
        <Select
          options={options}
          onChange={handleSelect}
          onCancel={() =>
            onComplete(undefined, {
              display: 'skip',
            })
          }
          onUpFromFirstItem={focusHeader}
          isDisabled={headerFocused}
        />
      }
      {
        <Box flexDirection="column" marginTop={1} gap={1}>
          {
            <Text dimColor={true}>
              <Text bold={true} dimColor={true}>
                {tSync('sandbox.override.optionHeading', { mode: fallback })}
              </Text>{' '}
              {tSync('sandbox.override.fallbackHelp', { setting: 'dangerouslyDisableSandbox' })}
            </Text>
          }
          {
            <Text dimColor={true}>
              <Text bold={true} dimColor={true}>
                {tSync('sandbox.override.optionHeading', { mode: strict })}
              </Text>{' '}
              {tSync('sandbox.override.strictHelp', { setting: 'excludedCommands' })}
            </Text>
          }
          <Text dimColor={true}>
            {tSync('sandbox.override.learnMore')}{' '}
            <Link url="https://code.zy.com/docs/en/sandboxing#configure-sandboxing">
              code.zy.com/docs/en/sandboxing#configure-sandboxing
            </Link>
          </Text>
        </Box>
      }
    </Box>
  )
}
