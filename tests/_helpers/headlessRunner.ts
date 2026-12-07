import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const PROJECT_ROOT = resolve(import.meta.dir, '../..')

const DEV_PRELOAD = join(PROJECT_ROOT, 'src/entrypoints/devPreload.ts')
const DEV_ENTRY = join(PROJECT_ROOT, 'src/entrypoints/cli.tsx')

type HeadlessScenario = {
  prompt: string
  auth: unknown
  settings?: string
  model?: string
  fixtureUrl?: string
  onDebugLog?: (log: string) => void
  streamInput?: { agent: string; events: readonly unknown[] }
}

export async function runHeadlessStreamJson(scenario: HeadlessScenario): Promise<string> {
  const tmpConfigDir = mkdtempSync(join(tmpdir(), 'zy-headless-smoke-'))
  try {
    const workspace = join(tmpConfigDir, 'workspace')
    const debugFile = join(tmpConfigDir, 'debug.jsonl')
    mkdirSync(workspace)
    writeFileSync(join(tmpConfigDir, 'auth.json'), JSON.stringify(scenario.auth), { mode: 0o600 })
    // 只保留启动需要的系统环境，避免开发机配置改写模型、工具或采集端点。
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) =>
        /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|LANG|ZY_CODE_GIT_BASH_PATH)$/i.test(
          key,
        ),
      ),
    )
    const proc = Bun.spawn(
      [
        process.execPath,
        '--preload',
        DEV_PRELOAD,
        DEV_ENTRY,
        '-p',
        ...(scenario.streamInput
          ? ['--input-format', 'stream-json', '--agent', scenario.streamInput.agent]
          : [scenario.prompt]),
        '--output-format',
        'stream-json',
        '--verbose',
        '--bare',
        // 真实服务只处理一条固定文本请求，工具列表由本地场景覆盖。
        ...(scenario.fixtureUrl ? [] : ['--tools', '']),
        ...(scenario.settings ? ['--settings', scenario.settings] : []),
        ...(scenario.model ? ['--model', scenario.model] : []),
        ...(scenario.onDebugLog ? ['--debug-file', debugFile, '--debug-format', 'json'] : []),
      ],
      {
        env: {
          ...env,
          NODE_ENV: 'production',
          ZY_CONFIG_DIR: tmpConfigDir,
          DISABLE_TELEMETRY: '1',
          ZY_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          DISABLE_ERROR_REPORTING: '1',
          ZY_CODE_MAX_RETRIES: '0',
          API_TIMEOUT_MS: '20000',
          ...(scenario.fixtureUrl ? { ANTHROPIC_BASE_URL: scenario.fixtureUrl } : {}),
        },
        cwd: workspace,
        ...(scenario.streamInput && {
          stdin: new Blob(scenario.streamInput.events.map((event) => `${JSON.stringify(event)}\n`)),
        }),
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 45_000,
      },
    )
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ])
    const exitCode = await proc.exited
    if (exitCode !== 0) {
      // 真实服务可能在错误中回显凭证，只有本地固定数据可直接用于诊断。
      const details = scenario.fixtureUrl ? `\n${stderr}\n${stdout}` : ''
      throw new Error(
        `headless 进程异常退出（code=${exitCode}, signal=${proc.signalCode}）${details}`,
      )
    }
    if (scenario.onDebugLog) scenario.onDebugLog(readFileSync(debugFile, 'utf8'))
    const serializedDirectory = JSON.stringify(workspace).slice(1, -1)
    return stdout.replaceAll(serializedDirectory, '[CWD]')
  } finally {
    rmSync(tmpConfigDir, { recursive: true, force: true })
  }
}

// ── 归一化:抹掉每次运行都会变、与行为无关的字段,使 golden 可稳定比对 ──

/** 按 key 直接抹平的易变字段(递归,任意嵌套深度)。 */
const VOLATILE_KEYS = new Set([
  'session_id',
  'uuid',
  'requestId',
  'request_id',
  'duration_ms',
  'duration_api_ms',
  'total_cost_usd',
  'cost_usd',
  'cost',
  'timestamp',
  // LLM 响应:每次调用内容/用量都不同
  'id',
  'thinking',
  'signature',
  'text',
  'result',
  'inputTokens',
  'outputTokens',
  'cacheReadInputTokens',
  'cacheCreationInputTokens',
  'webSearchRequests',
  'ephemeral_1h_input_tokens',
  'ephemeral_5m_input_tokens',
  // 聚合用量
  'modelUsage',
  'iterations',
])

function normalizeString(s: string): string {
  const cwd = process.cwd()
  const home = process.env.HOME ?? ''
  let out = s.split(cwd).join('[CWD]')
  if (home) {
    out = out.split(home).join('[HOME]')
  }
  // ISO 时间戳
  out = out.replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z?/g, '[TIMESTAMP]')
  return out
}

function normalizeValue(v: unknown): unknown {
  if (Array.isArray(v)) {
    return v.map(normalizeValue)
  }
  if (v !== null && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v)) {
      out[k] = VOLATILE_KEYS.has(k) ? `[${k}]` : normalizeValue(val)
    }
    return out
  }
  if (typeof v === 'string') {
    return normalizeString(v)
  }
  return v
}

/** 把 NDJSON stream-json 输出归一化为稳定文本(逐行 parse → 抹易变字段 → pretty)。 */
export function normalizeStreamJson(raw: string): string {
  const lines = raw.split('\n').filter((l) => l.trim().length > 0)
  const normalized = lines.map((line) => {
    let obj: unknown
    try {
      obj = JSON.parse(line)
    } catch {
      // 非 JSON 行(理论上不该有)原样保留,便于发现意外输出
      return line
    }
    return JSON.stringify(normalizeValue(obj), null, 2)
  })
  return `${normalized.join('\n---\n')}\n`
}
