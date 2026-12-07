/**
 * lint-architecture 脚本治理回归测试。
 *
 * 这些用例直接拉起真实脚本，验证门禁语义而不是复制实现，
 * 这样脚本重构后仍能守住“基线可信、违规可审计”的目标。
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const repoRoot = resolve(import.meta.dirname, '..', '..')
const lintScript = join(repoRoot, 'scripts', 'lint-architecture.ts')
const tempRoots: string[] = []

type RunResult = {
  exitCode: number
  stdout: string
  stderr: string
}

function createFixtureProject(files: Record<string, string>): {
  root: string
  baselinePath: string
} {
  const root = mkdtempSync(join(tmpdir(), 'zy-arch-lint-'))
  const baselinePath = join(root, 'scripts', 'architecture-debt-baseline.json')
  tempRoots.push(root)

  mkdirSync(join(root, 'src'), { recursive: true })
  mkdirSync(join(root, 'scripts'), { recursive: true })

  for (const [relativePath, content] of Object.entries(files)) {
    const absolutePath = join(root, relativePath)
    mkdirSync(resolve(absolutePath, '..'), { recursive: true })
    writeFileSync(absolutePath, content)
  }

  return { root, baselinePath }
}

function runLint(root: string, baselinePath: string, args: string[] = []): RunResult {
  const env = {
    ...process.env,
    ZY_ARCH_ROOT: root,
    ZY_ARCH_BASELINE_PATH: baselinePath,
  }

  const result = spawnSync(process.execPath, [lintScript, ...args], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  })

  return {
    exitCode: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  }
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop()
    if (root) {
      rmSync(root, { recursive: true, force: true })
    }
  }
})

describe('lint-architecture', () => {
  test('导入门禁检查别名、多行导入和相对路径中的冗余段', () => {
    const fixture = createFixtureProject({
      'src/services/importPaths.ts': [
        "import 'src/services/target.js'",
        "export * from '././target.js'",
        "const deferred = import(\n  './deferred',\n)",
        "type Target = typeof import('./target')",
        "const valid = import('./target.js')",
        'const comment = "import \'src/example.js\'"',
      ].join('\n'),
    })
    const result = runLint(fixture.root, fixture.baselinePath, ['--write-baseline'])
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toContain('导入应使用规范相对路径: src/services/target.js')
    expect(result.stderr).toContain('导入应使用规范相对路径: ././target.js')
    expect(result.stderr).toContain('相对导入缺少 .js 后缀: ./deferred')
    expect(result.stderr).toContain('相对导入缺少 .js 后缀: ./target')
    expect(result.stderr).not.toContain('src/example.js')
    expect(result.stderr).not.toContain('缺少 .js 后缀: ./target.js')
  })

  test('状态机 switch 不当作 UI 文案，普通 summary 字段仍被检查', () => {
    const fixture = createFixtureProject({
      'src/components/Workflow.tsx': [
        "type Phase = 'summary' | 'checks'",
        "function previous(phase: Phase): Phase { switch (phase) { case 'summary': return 'checks'; case 'checks': return ready ? 'summary' : 'checks' } }",
        "const view = { summary: 'Please review the result' }",
        "const loose: Record<Phase, string> = { summary: 'Check the result', checks: 'Ready' }",
        "const invalid: Record<Phase, Phase> = { summary: 'User facing text', checks: 'summary' }",
      ].join('\n'),
    })
    const result = runLint(fixture.root, fixture.baselinePath, ['--write-baseline'])
    expect(result.exitCode).toBe(0)
    expect(result.stderr).not.toContain('存在硬编码用户文本: checks')
    expect(result.stderr).not.toContain('存在硬编码用户文本: summary')
    expect(result.stderr).toContain('存在硬编码用户文本: Please review the result')
    expect(result.stderr).toContain('存在硬编码用户文本: Check the result')
    expect(result.stderr).toContain('存在硬编码用户文本: User facing text')
  })
  test('普通模块按 1500 行提示职责审查，不按旧 1200 行门禁强制拆分', () => {
    const fixture = createFixtureProject({
      'src/services/largeService.ts': '// 占位行\n'.repeat(1500),
    })
    const baseline = runLint(fixture.root, fixture.baselinePath, ['--write-baseline'])
    expect(baseline.exitCode).toBe(0)
    expect(baseline.stderr).not.toContain('需记录职责审查结论')
    expect(baseline.stderr).not.toContain('[fileLength]')
    writeFileSync(join(fixture.root, 'src/services/largeService.ts'), '// 占位行\n'.repeat(1501))
    const result = runLint(fixture.root, fixture.baselinePath)
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toContain('需记录职责审查结论')
    expect(result.stderr).toContain('services/largeService.ts: 1501 行')
    expect(result.stderr).not.toContain('[fileLength]')
  }, 30000)
  test('TS 泛型箭头函数不会被解析成 JSX，真实 TSX 文案仍被检查', () => {
    const fixture = createFixtureProject({
      'src/components/useValue.ts': 'export const useValue = <T>(value: T) => value\n',
      'src/components/Label.tsx': 'export const Label = () => <div>Hello there</div>\n',
    })
    const result = runLint(fixture.root, fixture.baselinePath, ['--write-baseline'])
    expect(result.exitCode).toBe(0)
    expect(result.stderr).not.toContain('hardcodedText] components/useValue.ts')
    expect(result.stderr).toContain('hardcodedText] components/Label.tsx')
  })

  test('断言统计忽略字符串和注释，并识别跨行及容器中的 any', () => {
    const fixture = createFixtureProject({
      'src/services/assertions.ts': [
        '// as any 不应统计',
        'const prompt = "as any other"',
        'const a = value as\n any',
        'const b = value as any[]',
        'const c = <any>value',
        'const d = value as Array<any>',
      ].join('\n'),
    })
    const result = runLint(fixture.root, fixture.baselinePath, ['--write-baseline'])
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toContain('as any 统计（共 4 处）')
  })

  test('位置和格式变化不新增债务，同作用域重复与跨作用域新增仍被拦截', () => {
    const original = `export function Label() {
      const value = input as any
      const enabled = feature('FLAG_A')
      return <div>Hello there</div>
    }\n`
    const fixture = createFixtureProject({ 'src/components/Label.tsx': original })
    expect(runLint(fixture.root, fixture.baselinePath, ['--write-baseline']).exitCode).toBe(0)
    const file = join(fixture.root, 'src/components/Label.tsx')
    writeFileSync(
      file,
      `// 新增注释\n\n${original.replace('input as any', 'input /* 注释 */ as\n any')}`,
    )
    expect(runLint(fixture.root, fixture.baselinePath).exitCode).toBe(0)

    writeFileSync(
      file,
      original.replace(
        '<div>Hello there</div>',
        '<><div>Hello there</div><div>Hello there</div></>',
      ),
    )
    expect(runLint(fixture.root, fixture.baselinePath).exitCode).toBe(1)

    writeFileSync(file, original.replace('function Label()', 'function OtherLabel()'))
    const moved = runLint(fixture.root, fixture.baselinePath)
    expect(moved.exitCode).toBe(1)
    expect(moved.stderr).toContain('as any 新增 1 处')
    expect(moved.stderr).toContain('[featureMacro]')
    expect(moved.stderr).toContain('[hardcodedText]')
  }, 30000)

  test('历史根文件按大小写不敏感识别，不误报为新增文件', () => {
    const fixture = createFixtureProject({
      'src/queryEngine.ts': 'export const queryEngine = 1\n',
    })

    const result = runLint(fixture.root, fixture.baselinePath, ['--write-baseline'])

    expect(result.exitCode).toBe(0)
    expect(result.stderr).toContain('src/ 根目录历史文件 queryEngine.ts')
    expect(result.stderr).not.toContain('src/ 根目录新增文件 queryEngine.ts')
  })

  test('普通 kebab-case TypeScript 模块会被命名规则拦下', () => {
    const fixture = createFixtureProject({
      'src/utils/foo-bar.ts': 'export const fooBar = 1\n',
      'src/utils/useSelectState.ts': 'export function useSelectState() { return 1 }\n',
    })

    const result = runLint(fixture.root, fixture.baselinePath, ['--write-baseline'])

    expect(result.exitCode).toBe(0)
    expect(result.stderr).toContain('普通模块建议 camelCase: foo-bar.ts')
    expect(result.stderr).not.toContain('普通模块建议 camelCase: useSelectState.ts')
  })

  test('允许条件内的布尔组合，继续拦截间接和非条件使用', () => {
    const fixture = createFixtureProject({
      'src/utils/featureGate.ts': [
        'export function shouldRun(ready: boolean) {',
        "  if (feature('FLAG_A') && ready) {",
        '    return true',
        '  }',
        "  const cached = feature('FLAG_B') || feature('FLAG_C')",
        "  if (wrap(feature('FLAG_D'))) return false",
        "  return !(feature('FLAG_E') || feature('FLAG_F')) ? true : false",
        '}',
        '',
      ].join('\n'),
    })

    const result = runLint(fixture.root, fixture.baselinePath, ['--write-baseline'])
    expect(result.exitCode).toBe(0)
    expect(result.stderr.match(/feature\(\) 不能用于 \|\| 表达式/g)).toHaveLength(2)
    expect(result.stderr.match(/feature\(\) 必须直接位于 if 或三元条件中/g)).toHaveLength(1)
    expect(result.stderr).not.toContain('feature() 在 if 中不能与 && 组合')
    expect(result.stderr).not.toContain('feature() 不能用于 && 表达式')
  })

  test('as any 基线按具体位置比较，不允许不同文件之间平移', () => {
    const fixture = createFixtureProject({
      'src/utils/firstAny.ts': 'export const firstValue = 1 as any\n',
    })

    const baselineResult = runLint(fixture.root, fixture.baselinePath, ['--write-baseline'])
    expect(baselineResult.exitCode).toBe(0)

    writeFileSync(
      join(fixture.root, 'src', 'utils', 'firstAny.ts'),
      'export const firstValue = 1\n',
    )
    writeFileSync(
      join(fixture.root, 'src', 'utils', 'secondAny.ts'),
      'export const secondValue = 2 as any\n',
    )

    const compareResult = runLint(fixture.root, fixture.baselinePath)

    expect(compareResult.exitCode).toBe(1)
    expect(compareResult.stderr).toContain('as any 新增 1 处')
    expect(compareResult.stderr).toContain('utils/secondAny.ts:1')
  })

  test('超长 utils 文件会触发长度门禁', () => {
    const longLines = Array.from({ length: 801 }, (_, index) => `const v${index}=${index}`)
    const fixture = createFixtureProject({
      'src/utils/tooLong.ts': `${longLines.join('\n')}\n`,
    })

    const result = runLint(fixture.root, fixture.baselinePath, ['--write-baseline'])

    expect(result.exitCode).toBe(0)
    expect(result.stderr).toContain('utils 文件超过 800 行上限（当前 801 行）')
  })

  test('file-length 基线 ID 稳定：历史超长文件增删几行不产生新债务', () => {
    const longLines = Array.from({ length: 805 }, (_, index) => `const v${index}=${index}`)
    const fixture = createFixtureProject({
      'src/utils/longUtil.ts': `${longLines.join('\n')}\n`,
    })

    // Phase 1: 建立基线（805 行，超 800 上限）
    const baselineResult = runLint(fixture.root, fixture.baselinePath, ['--write-baseline'])
    expect(baselineResult.exitCode).toBe(0)

    // Phase 2: 增加 3 行（ID 基于路径+阈值，行数增减不应产生新债务）
    writeFileSync(
      join(fixture.root, 'src', 'utils', 'longUtil.ts'),
      `${longLines.join('\n')}\nconst e1=1\nconst e2=2\nconst e3=3\n`,
    )

    const compareResult = runLint(fixture.root, fixture.baselinePath)
    expect(compareResult.exitCode).toBe(0)
  })

  test('UI 中硬编码用户文本会被拦下，但 i18n key 不会误报', () => {
    const fixture = createFixtureProject({
      'src/components/Greeting.tsx': [
        "import { tSync } from '../i18n/index.js'",
        '',
        'export function Greeting() {',
        "  const title = tSync('greeting.title')",
        '  return (',
        '    <>',
        '      <div title="Hello there">Welcome back</div>',
        '      <span>{title}</span>',
        '    </>',
        '  )',
        '}',
        '',
      ].join('\n'),
      'src/i18n/index.ts': 'export const tSync = (key: string) => key\n',
    })

    const result = runLint(fixture.root, fixture.baselinePath, ['--write-baseline'])

    expect(result.exitCode).toBe(0)
    expect(result.stderr).toContain('JSX 属性 title 存在硬编码用户文本: Hello there')
    expect(result.stderr).toContain('JSX 文本 存在硬编码用户文本: Welcome back')
    expect(result.stderr).not.toContain('greeting.title')
  })

  test('.tsx Support 文件会被门禁识别，新增文件在比较模式中拦截', () => {
    const fixture = createFixtureProject({
      'src/utils/LegacySupport.ts': 'export function legacy() { return 1 }\n',
    })

    // Phase 1: 建立基线（包含一个存量 .ts Support 文件）
    const baselineResult = runLint(fixture.root, fixture.baselinePath, ['--write-baseline'])
    expect(baselineResult.exitCode).toBe(0)
    expect(baselineResult.stderr).toContain('Support 文件（存量 utils/LegacySupport.ts')

    // Phase 2: 新增 .tsx Support 文件后比较基线
    mkdirSync(join(fixture.root, 'src', 'components'), { recursive: true })
    writeFileSync(
      join(fixture.root, 'src', 'components', 'NewSupport.tsx'),
      'export function New() { return null }\n',
    )

    const compareResult = runLint(fixture.root, fixture.baselinePath)

    expect(compareResult.exitCode).toBe(1)
    expect(compareResult.stderr).toContain('新增违规')
    expect(compareResult.stderr).toContain('NewSupport.tsx')
    // 分类汇总显示总共 2 条 supportFile（基线 1，+1）
    expect(compareResult.stderr).toContain('supportFile: 2（基线 1，+1）')
  })
})
