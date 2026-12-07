import { tSync } from '../../i18n/index.js'
import { Box, Text } from '../../ink/index.js'
import { SandboxManager } from '../../services/sandbox/sandboxAdapter.js'
export function SandboxDoctorSection() {
  if (!SandboxManager.isSupportedPlatform()) {
    return null
  }
  if (!SandboxManager.isSandboxEnabledInSettings()) {
    return null
  }
  const depCheck = SandboxManager.checkDependencies()
  const hasErrors = depCheck.errors.length > 0
  const hasWarnings = depCheck.warnings.length > 0
  if (!hasErrors && !hasWarnings) {
    return null
  }
  const statusColor = hasErrors ? 'error' : 'warning'
  const statusText = tSync(hasErrors ? 'sandbox.doctor.missing' : 'sandbox.doctor.available')
  return (
    <Box flexDirection="column">
      <Text bold={true}>{tSync('sandbox.settings.paneTitle')}</Text>
      <Text>
        {tSync('sandbox.doctor.status')} <Text color={statusColor}>{statusText}</Text>
      </Text>
      {depCheck.errors.map((e, i) => (
        <Text key={i} color="error">
          └ {e}
        </Text>
      ))}
      {depCheck.warnings.map((w, i_0) => (
        <Text key={i_0} color="warning">
          └ {w}
        </Text>
      ))}
      {hasErrors && (
        <Text dimColor={true}>{tSync('sandbox.doctor.installHelp', { command: '/sandbox' })}</Text>
      )}
    </Box>
  )
}
