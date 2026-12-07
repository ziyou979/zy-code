import { tSync } from '../../i18n/index.js'
import { Box, Text } from '../../ink/index.js'
import {
  SandboxManager,
  shouldAllowManagedSandboxDomainsOnly,
} from '../../services/sandbox/sandboxAdapter.js'
export function SandboxConfigTab() {
  const isEnabled = SandboxManager.isSandboxingEnabled()
  const depCheck = SandboxManager.checkDependencies()
  const warningsNote =
    depCheck.warnings.length > 0 ? (
      <Box marginTop={1} flexDirection="column">
        {depCheck.warnings.map((w, i) => (
          <Text key={i} dimColor={true}>
            {w}
          </Text>
        ))}
      </Box>
    ) : null
  if (!isEnabled) {
    return (
      <Box flexDirection="column" paddingY={1}>
        <Text color="subtle">{tSync('sandbox.config.disabled')}</Text>
        {warningsNote}
      </Box>
    )
  }
  const fsReadConfig = SandboxManager.getFsReadConfig()
  const fsWriteConfig = SandboxManager.getFsWriteConfig()
  const networkConfig = SandboxManager.getNetworkRestrictionConfig()
  const allowUnixSockets = SandboxManager.getAllowUnixSockets()
  const excludedCommands = SandboxManager.getExcludedCommands()
  const globPatternWarnings = SandboxManager.getLinuxGlobPatternWarnings()
  return (
    <Box flexDirection="column" paddingY={1}>
      <Box flexDirection="column">
        <Text bold={true} color="permission">
          {tSync('sandbox.config.excludedCommands')}
        </Text>
        <Text dimColor={true}>
          {excludedCommands.length > 0 ? excludedCommands.join(', ') : tSync('sandbox.config.none')}
        </Text>
      </Box>
      {fsReadConfig.denyOnly.length > 0 && (
        <Box marginTop={1} flexDirection="column">
          <Text bold={true} color="permission">
            {tSync('sandbox.config.readRestrictions')}
          </Text>
          <Text dimColor={true}>
            {tSync('sandbox.config.denied', { items: fsReadConfig.denyOnly.join(', ') })}
          </Text>
          {fsReadConfig.allowWithinDeny && fsReadConfig.allowWithinDeny.length > 0 && (
            <Text dimColor={true}>
              {tSync('sandbox.config.readExceptions', {
                items: fsReadConfig.allowWithinDeny.join(', '),
              })}
            </Text>
          )}
        </Box>
      )}
      {fsWriteConfig.allowOnly.length > 0 && (
        <Box marginTop={1} flexDirection="column">
          <Text bold={true} color="permission">
            {tSync('sandbox.config.writeRestrictions')}
          </Text>
          <Text dimColor={true}>
            {tSync('sandbox.config.allowed', { items: fsWriteConfig.allowOnly.join(', ') })}
          </Text>
          {fsWriteConfig.denyWithinAllow.length > 0 && (
            <Text dimColor={true}>
              {tSync('sandbox.config.writeExceptions', {
                items: fsWriteConfig.denyWithinAllow.join(', '),
              })}
            </Text>
          )}
        </Box>
      )}
      {((networkConfig.allowedHosts && networkConfig.allowedHosts.length > 0) ||
        (networkConfig.deniedHosts && networkConfig.deniedHosts.length > 0)) && (
        <Box marginTop={1} flexDirection="column">
          <Text bold={true} color="permission">
            {tSync(
              shouldAllowManagedSandboxDomainsOnly()
                ? 'sandbox.config.managedNetworkRestrictions'
                : 'sandbox.config.networkRestrictions',
            )}
          </Text>
          {networkConfig.allowedHosts && networkConfig.allowedHosts.length > 0 && (
            <Text dimColor={true}>
              {tSync('sandbox.config.allowed', { items: networkConfig.allowedHosts.join(', ') })}
            </Text>
          )}
          {networkConfig.deniedHosts && networkConfig.deniedHosts.length > 0 && (
            <Text dimColor={true}>
              {tSync('sandbox.config.denied', { items: networkConfig.deniedHosts.join(', ') })}
            </Text>
          )}
        </Box>
      )}
      {allowUnixSockets && allowUnixSockets.length > 0 && (
        <Box marginTop={1} flexDirection="column">
          <Text bold={true} color="permission">
            {tSync('sandbox.config.unixSockets')}
          </Text>
          <Text dimColor={true}>{allowUnixSockets.join(', ')}</Text>
        </Box>
      )}
      {globPatternWarnings.length > 0 && (
        <Box marginTop={1} flexDirection="column">
          <Text bold={true} color="warning">
            {tSync('sandbox.config.globWarning')}
          </Text>
          <Text dimColor={true}>
            {tSync('sandbox.config.ignoredPatterns', {
              patterns: globPatternWarnings.slice(0, 3).join(', '),
            })}
            {globPatternWarnings.length > 3 &&
              tSync('sandbox.config.morePatterns', { count: globPatternWarnings.length - 3 })}
          </Text>
        </Box>
      )}
      {warningsNote}
    </Box>
  )
}
