import { tSync } from '../../i18n/index.js'
import { Box, Text } from '../../ink/index.js'
import type { SandboxDependencyCheck } from '../../services/sandbox/sandboxAdapter.js'
import { getPlatform } from '../../services/shell/platform.js'

type Props = {
  depCheck: SandboxDependencyCheck
}
export function SandboxDependenciesTab({ depCheck }: Props) {
  const platform = getPlatform()
  const isMac = platform === 'macos'
  const rgMissing = depCheck.errors.some((e) => e.includes('ripgrep'))
  const bwrapMissing = depCheck.errors.some((e_0) => e_0.includes('bwrap'))
  const socatMissing = depCheck.errors.some((e_1) => e_1.includes('socat'))
  const seccompMissing = depCheck.warnings.length > 0
  const otherErrors = depCheck.errors.filter(
    (e_2) => !e_2.includes('ripgrep') && !e_2.includes('bwrap') && !e_2.includes('socat'),
  )
  const rgInstallHint = isMac ? 'brew install ripgrep' : 'apt install ripgrep'
  return (
    <Box flexDirection="column" paddingY={1} gap={1}>
      {isMac && (
        <Box flexDirection="column">
          <Text>
            {tSync('sandbox.dependency.seatbelt')}
            <Text color="success">{tSync('sandbox.dependency.builtin')}</Text>
          </Text>
        </Box>
      )}
      {
        <Box flexDirection="column">
          {
            <Text>
              {tSync('sandbox.dependency.ripgrep')}
              {rgMissing ? (
                <Text color="error">{tSync('sandbox.dependency.notFound')}</Text>
              ) : (
                <Text color="success">{tSync('sandbox.dependency.found')}</Text>
              )}
            </Text>
          }
          {rgMissing && (
            <Text dimColor={true}>
              {tSync('sandbox.dependency.installHint', { command: rgInstallHint })}
            </Text>
          )}
        </Box>
      }
      {!isMac && (
        <>
          <Box flexDirection="column">
            <Text>
              {tSync('sandbox.dependency.bubblewrap')}
              {bwrapMissing ? (
                <Text color="error">{tSync('sandbox.dependency.notInstalled')}</Text>
              ) : (
                <Text color="success">{tSync('sandbox.dependency.installed')}</Text>
              )}
            </Text>
            {bwrapMissing && (
              <Text dimColor={true}>
                {tSync('sandbox.dependency.installHint', { command: 'apt install bubblewrap' })}
              </Text>
            )}
          </Box>
          <Box flexDirection="column">
            <Text>
              {tSync('sandbox.dependency.socat')}
              {socatMissing ? (
                <Text color="error">{tSync('sandbox.dependency.notInstalled')}</Text>
              ) : (
                <Text color="success">{tSync('sandbox.dependency.installed')}</Text>
              )}
            </Text>
            {socatMissing && (
              <Text dimColor={true}>
                {tSync('sandbox.dependency.installHint', { command: 'apt install socat' })}
              </Text>
            )}
          </Box>
          <Box flexDirection="column">
            <Text>
              {tSync('sandbox.dependency.seccomp')}
              {seccompMissing ? (
                <Text color="warning">{tSync('sandbox.dependency.notInstalled')}</Text>
              ) : (
                <Text color="success">{tSync('sandbox.dependency.installed')}</Text>
              )}
              {seccompMissing && (
                <Text dimColor={true}>{tSync('sandbox.dependency.seccompRequired')}</Text>
              )}
            </Text>
            {seccompMissing && (
              <Box flexDirection="column">
                <Text dimColor={true}>
                  {tSync('sandbox.dependency.installHint', {
                    command: 'npm install -g @anthropic-ai/sandbox-runtime',
                  })}
                </Text>
                <Text dimColor={true}>
                  {'  '}· {tSync('sandbox.dependency.copySeccomp', { path: 'vendor/seccomp/*' })}
                </Text>
                <Text dimColor={true}>
                  {'    '}
                  {tSync('sandbox.dependency.configureSeccomp', {
                    bpfPath: 'sandbox.seccomp.bpfPath',
                    applyPath: 'applyPath',
                  })}
                </Text>
              </Box>
            )}
          </Box>
        </>
      )}
      {otherErrors.map((err) => (
        <Text key={err} color="error">
          {err}
        </Text>
      ))}
    </Box>
  )
}
