import { expect, test } from 'bun:test'
import { resolve } from 'node:path'

test('控制台日志导出器刷新时仍会导出进程资源和日志正文', async () => {
  const root = resolve(import.meta.dirname, '../../..')
  const result = Bun.spawnSync(
    [
      process.execPath,
      '--preload',
      './src/entrypoints/devPreload.ts',
      '-e',
      `
import assert from 'node:assert/strict'
import { getLoggerProvider } from './src/bootstrap/runtime/runtimeContext.ts'
import { flushTelemetry, initializeTelemetry } from './src/services/telemetry/instrumentation.ts'

let record
console.dir = (value) => {
  if (value?.body === 'telemetry-regression') record = value
}
await initializeTelemetry()
const provider = getLoggerProvider()
assert.ok(provider)
provider.getLogger('cleanup-test').emit({ body: 'telemetry-regression' })
await flushTelemetry()
assert.equal(record?.body, 'telemetry-regression')
assert.equal(record?.resource?.attributes?.['service.name'], 'zy-code')
await provider.shutdown()
`,
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        ENABLE_BETA_TRACING_DETAILED: '0',
        OTEL_LOGS_EXPORTER: 'console',
        OTEL_METRICS_EXPORTER: 'none',
        OTEL_TRACES_EXPORTER: 'none',
        ZY_CODE_ENABLE_TELEMETRY: '1',
      },
      timeout: 30000,
    },
  )
  expect(result.exitCode, result.stderr.toString()).toBe(0)
}, 30000)
