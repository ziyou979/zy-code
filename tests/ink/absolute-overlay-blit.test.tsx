/**
 * 局部宽度 position="absolute" 浮层重绘回归测试：
 * - Output.get() 对局部宽度 absoluteClears 的列级裁剪（保留两侧未重叠列）
 * - 浮层在挂载状态下变矮（如 ←/→ 切换明细卡片）不留下顶部边框重影，且恢复底层 CJK 文本
 * - 浮层在挂载状态下横向移动多个位置（如连续点击不同状态栏胶囊）不残留旧窗口
 * - 浮层变高及通过 height={0} 隐藏时底层内容保持完整
 * - PromptOverlayProvider + BuiltInStatusBar 点击与方向键切换仅保留单个浮层
 */
import { describe, expect, test } from 'bun:test'
import { Writable } from 'node:stream'
import { BuiltInStatusBar } from '../../src/components/BuiltInStatusBar.js'
import {
  PromptOverlayProvider,
  useStatusbarPopover,
} from '../../src/context/PromptOverlayContext.js'
import Box from '../../src/ink/components/Box.js'
import ScrollBox from '../../src/ink/components/ScrollBox.js'
import Text from '../../src/ink/components/Text.js'
import type { Frame } from '../../src/ink/frame.js'
import Ink from '../../src/ink/ink.js'
import Output from '../../src/ink/output.js'
import {
  CharPool,
  charInCellAt,
  createScreen,
  HyperlinkPool,
  type Screen,
  StylePool,
} from '../../src/ink/screen.js'
import { addToTotalSessionCost, resetCostState } from '../../src/services/cost/costTracker.js'
import { setFullscreenRuntimeOverride } from '../../src/services/terminal/fullscreen.js'
import { AppStateProvider } from '../../src/state/AppState.js'
import { createTestAssistantMessage, createTestUserMessage } from '../_helpers/messageFixtures.js'
import { createTerminalStreams } from '../_helpers/terminalStreams.js'

function makeStdout(cols: number, rows: number): NodeJS.WriteStream {
  const stream = new Writable({
    write(_chunk, _encoding, callback) {
      callback()
    },
  }) as unknown as NodeJS.WriteStream
  stream.columns = cols
  stream.rows = rows
  stream.isTTY = true
  return stream
}

function getScreenLines(ink: Ink): string[] {
  const { frontFrame } = ink as unknown as { frontFrame: Frame }
  const screen: Screen = frontFrame.screen
  const lines: string[] = []
  for (let y = 0; y < screen.height; y++) {
    let line = ''
    for (let x = 0; x < screen.width; x++) {
      line += charInCellAt(screen, x, y)
    }
    lines.push(line.trimEnd())
  }
  return lines
}

function countChar(lines: readonly string[], ch: string): number {
  let count = 0
  for (const line of lines) {
    for (const c of line) {
      if (c === ch) {
        count++
      }
    }
  }
  return count
}

function findCellCol(ink: Ink, row: number, target: string, fromRight = false): number {
  const { frontFrame } = ink as unknown as { frontFrame: Frame }
  const screen: Screen = frontFrame.screen
  if (fromRight) {
    for (let x = screen.width - 1; x >= 0; x--) {
      if (charInCellAt(screen, x, row) === target) {
        return x
      }
    }
    return -1
  }
  for (let x = 0; x < screen.width; x++) {
    if (charInCellAt(screen, x, row) === target) {
      return x
    }
  }
  return -1
}

describe('局部宽度绝对浮层 blit 与清除回归', () => {
  test('Output.get() 仅跳过局部宽度 absoluteClears 覆盖的列区间，保留两侧像素', () => {
    const stylePool = new StylePool()
    const charPool = new CharPool()
    const hyperlinkPool = new HyperlinkPool()
    const src = createScreen(40, 8, stylePool, charPool, hyperlinkPool)
    const dst = createScreen(40, 8, stylePool, charPool, hyperlinkPool)

    const srcOut = new Output({ width: 40, height: 8, stylePool, screen: src })
    for (let y = 0; y < 8; y++) {
      srcOut.write(0, y, 'A'.repeat(40))
    }
    srcOut.get()

    const dstOut = new Output({ width: 40, height: 8, stylePool, screen: dst })
    dstOut.blit(src, 0, 0, 40, 8)
    dstOut.clear({ x: 10, y: 2, width: 14, height: 3 }, true)
    const result = dstOut.get()

    // 未受影响的行保持完整
    expect(charInCellAt(result, 12, 1)).toBe('A')
    expect(charInCellAt(result, 12, 5)).toBe('A')
    // 受影响行的左右两侧保留，中间清空
    for (let y = 2; y <= 4; y++) {
      expect(charInCellAt(result, 9, y)).toBe('A')
      expect(charInCellAt(result, 10, y)).toBe(' ')
      expect(charInCellAt(result, 23, y)).toBe(' ')
      expect(charInCellAt(result, 24, y)).toBe('A')
    }
  })

  test('浮层变矮时不应残留上边框重影，且应完整恢复底层 CJK 文本', () => {
    const stdout = makeStdout(80, 14)
    const ink = new Ink({
      stdout,
      stderr: stdout,
      stdin: process.stdin,
      exitOnCtrlC: false,
      patchConsole: false,
    })
    ink.setAltScreenActive(true, false)

    const chatLines = Array.from(
      { length: 10 },
      (_, i) => `第${i}行：中文测试内容跨越左右边界ABCDEFGHIJKLMN${i}`,
    )

    function App({ tall, left }: { tall: boolean; left: number }) {
      const bodyRows = tall
        ? ['会话明细第1行', '会话明细第2行', '会话明细第3行', '会话明细第4行', '会话明细第5行']
        : ['Token明细第1行', 'Token明细第2行']
      return (
        <Box height={14} flexDirection="column">
          <Box flexGrow={1} flexDirection="column" overflow="hidden">
            <ScrollBox flexGrow={1} flexDirection="column" stickyScroll={true}>
              {chatLines.map((line) => (
                <Text key={line}>{line}</Text>
              ))}
            </ScrollBox>
          </Box>
          <Box flexDirection="column" flexShrink={0} width="100%" height={2}>
            <Box position="absolute" bottom="100%" left={left} width={28} opaque={true}>
              <Box flexDirection="column" borderStyle="round" paddingX={1} width={28}>
                {bodyRows.map((row) => (
                  <Text key={row}>{row}</Text>
                ))}
              </Box>
            </Box>
            <Box flexDirection="column" width="100%" flexGrow={1} overflowY="hidden">
              <Text>statusline</Text>
            </Box>
          </Box>
        </Box>
      )
    }

    // 第 1 帧：较高浮层
    ink.render(<App tall={true} left={20} />)
    const lines1 = getScreenLines(ink)
    expect(countChar(lines1, '╭')).toBe(1)
    expect(countChar(lines1, '╮')).toBe(1)

    // 第 2 帧：切换为较矮浮层（同一位置、未卸载）
    ink.render(<App tall={false} left={20} />)
    const lines2 = getScreenLines(ink)
    const text2 = lines2.join('\n')
    expect(countChar(lines2, '╭')).toBe(1)
    expect(countChar(lines2, '╮')).toBe(1)
    expect(text2).not.toContain('会话明细第1行')
    expect(text2).toContain('Token明细第1行')
    // 原本被较高浮层遮挡的顶部行应完全恢复底层中文文本，无空白破洞或半截字符
    expect(text2).toContain('第5行：中文测试内容跨越左右边界ABCDEFGHIJKLMN5')
    expect(text2).toContain('第6行：中文测试内容跨越左右边界ABCDEFGHIJKLMN6')

    ink.unmount()
  })

  test('浮层连续横向移动 3 个位置后仅保留当前窗口，不留前两次窗口残影', () => {
    const stdout = makeStdout(80, 12)
    const ink = new Ink({
      stdout,
      stderr: stdout,
      stdin: process.stdin,
      exitOnCtrlC: false,
      patchConsole: false,
    })
    ink.setAltScreenActive(true, false)

    const chatLines = Array.from(
      { length: 8 },
      (_, i) => `0123456789012345678901234567890123456789012345678901234567890123456789_ROW${i}`,
    )

    function App({ title, left }: { title: string; left: number }) {
      return (
        <Box height={12} flexDirection="column">
          <Box flexGrow={1} flexDirection="column" overflow="hidden">
            <ScrollBox flexGrow={1} flexDirection="column" stickyScroll={true}>
              {chatLines.map((line) => (
                <Text key={line}>{line}</Text>
              ))}
            </ScrollBox>
          </Box>
          <Box flexDirection="column" flexShrink={0} width="100%" height={2}>
            <Box position="absolute" bottom="100%" left={left} width={20} opaque={true}>
              <Box flexDirection="column" borderStyle="round" paddingX={1} width={20}>
                <Text>{title}</Text>
              </Box>
            </Box>
            <Box flexDirection="column" width="100%" flexGrow={1} overflowY="hidden">
              <Text>footer</Text>
            </Box>
          </Box>
        </Box>
      )
    }

    ink.render(<App title="CARD_ALPHA" left={4} />)
    ink.render(<App title="CARD_BETA" left={26} />)
    ink.render(<App title="CARD_GAMMA" left={48} />)

    const lines = getScreenLines(ink)
    const text = lines.join('\n')
    expect(countChar(lines, '╭')).toBe(1)
    expect(countChar(lines, '╮')).toBe(1)
    expect(text).not.toContain('CARD_ALPHA')
    expect(text).not.toContain('CARD_BETA')
    expect(text).toContain('CARD_GAMMA')
    // 前两次卡片占用的列区间恢复为原始 ScrollBox 内容
    for (let i = 3; i < 8; i++) {
      const rowText = lines.find((l) => l.includes(`ROW${i}`))
      expect(rowText).toBeDefined()
      expect(rowText!.slice(0, 48)).toBe(chatLines[i]!.slice(0, 48))
    }

    ink.unmount()
  })

  test('浮层从矮变高以及通过 height={0} 隐藏时均正确刷新区域', () => {
    const stdout = makeStdout(80, 12)
    const ink = new Ink({
      stdout,
      stderr: stdout,
      stdin: process.stdin,
      exitOnCtrlC: false,
      patchConsole: false,
    })
    ink.setAltScreenActive(true, false)

    const chatLines = Array.from({ length: 8 }, (_, i) => `BACKGROUND_LINE_${i}_FILLER_TEXT`)

    function App({ visible, tall }: { visible: boolean; tall: boolean }) {
      return (
        <Box height={12} flexDirection="column">
          <Box flexGrow={1} flexDirection="column" overflow="hidden">
            <ScrollBox flexGrow={1} flexDirection="column" stickyScroll={true}>
              {chatLines.map((line) => (
                <Text key={line}>{line}</Text>
              ))}
            </ScrollBox>
          </Box>
          <Box flexDirection="column" flexShrink={0} width="100%" height={2}>
            <Box
              position="absolute"
              bottom="100%"
              left={20}
              width={24}
              height={visible ? undefined : 0}
              overflow="hidden"
              opaque={true}
            >
              <Box flexDirection="column" borderStyle="round" paddingX={1} width={24}>
                <Text>HEAD</Text>
                {tall && <Text>EXTRA_1</Text>}
                {tall && <Text>EXTRA_2</Text>}
              </Box>
            </Box>
            <Box flexDirection="column" width="100%" flexGrow={1} overflowY="hidden">
              <Text>footer</Text>
            </Box>
          </Box>
        </Box>
      )
    }

    ink.render(<App visible={true} tall={false} />)
    ink.render(<App visible={true} tall={true} />)
    const grownLines = getScreenLines(ink)
    expect(countChar(grownLines, '╭')).toBe(1)
    expect(grownLines.join('\n')).toContain('EXTRA_2')

    ink.render(<App visible={false} tall={true} />)
    const hiddenLines = getScreenLines(ink)
    expect(countChar(hiddenLines, '╭')).toBe(0)
    expect(hiddenLines.join('\n')).not.toContain('EXTRA_2')
    expect(hiddenLines.join('\n')).toContain('BACKGROUND_LINE_7_FILLER_TEXT')

    ink.unmount()
  })

  test('BuiltInStatusBar 依次点击 3 个状态栏胶囊时同一时刻只显示 1 个浮层且无残影', async () => {
    resetCostState()
    addToTotalSessionCost(
      0.12,
      {
        inputTokens: 500,
        outputTokens: 120,
        cacheReadInputTokens: 200,
        cacheCreationInputTokens: 50,
      },
      'claude-sonnet-4-5',
      'USD',
    )

    setFullscreenRuntimeOverride('fullscreen')
    const streams = createTerminalStreams()
    streams.stdout.columns = 100
    streams.stdout.rows = 18
    streams.stdout.isTTY = true
    const ink = new Ink({
      stdout: streams.stdout,
      stderr: streams.stdout,
      stdin: streams.stdin,
      exitOnCtrlC: false,
      patchConsole: false,
    })
    ink.setAltScreenActive(true, false)

    function PopoverPortalHost() {
      const popover = useStatusbarPopover()
      if (!popover) {
        return null
      }
      const left = Math.max(0, Math.min(popover.anchorX, Math.max(0, 100 - popover.width)))
      return (
        <Box position="absolute" bottom="100%" left={left} width={popover.width} opaque={true}>
          {popover.node}
        </Box>
      )
    }

    const messages = [
      createTestUserMessage('hello'),
      createTestAssistantMessage([{ type: 'text', text: 'world' }]),
    ]
    const chatLines = Array.from({ length: 12 }, (_, i) => `TRANSCRIPT_ROW_${i}_${'x'.repeat(70)}`)

    try {
      ink.render(
        <AppStateProvider>
          <PromptOverlayProvider>
            <Box height={18} flexDirection="column">
              <Box flexGrow={1} flexDirection="column" overflow="hidden">
                <ScrollBox flexGrow={1} flexDirection="column" stickyScroll={true}>
                  {chatLines.map((line) => (
                    <Text key={line}>{line}</Text>
                  ))}
                </ScrollBox>
              </Box>
              <Box flexDirection="column" flexShrink={0} width="100%" height={2}>
                <PopoverPortalHost />
                <Box flexDirection="column" width="100%" flexGrow={1} overflowY="hidden">
                  <BuiltInStatusBar
                    messages={messages}
                    isLoading={false}
                    mainLoopModel={'claude-sonnet-4-5' as never}
                  />
                </Box>
              </Box>
            </Box>
          </PromptOverlayProvider>
        </AppStateProvider>,
      )

      const locateStatusPills = () => {
        const lines = getScreenLines(ink)
        const row = lines.findIndex((line) => line.includes('⛁') && line.includes('%'))
        expect(row).toBeGreaterThanOrEqual(0)
        const sessionCol = findCellCol(ink, row, '⟳')
        const tokensCol = findCellCol(ink, row, '⛁')
        const contextCol = findCellCol(ink, row, '%', true)
        expect(sessionCol).toBeGreaterThanOrEqual(0)
        expect(tokensCol).toBeGreaterThan(sessionCol)
        expect(contextCol).toBeGreaterThan(tokensCol)
        return { row, sessionCol, tokensCol, contextCol }
      }

      // 依次点击 3 个胶囊，等待 React useEffect 同步 portal（每次重新定位避免异步 git 分支刷新导致列偏移）
      for (const key of ['sessionCol', 'tokensCol', 'contextCol'] as const) {
        const pills = locateStatusPills()
        expect(ink.dispatchClick(pills[key], pills.row)).toBe(true)
        await new Promise((resolve) => setTimeout(resolve, 30))
        ink.onRender()
        const linesAfterClick = getScreenLines(ink)
        expect(countChar(linesAfterClick, '╭')).toBe(1)
        expect(countChar(linesAfterClick, '╮')).toBe(1)
        expect(linesAfterClick.join('\n')).toContain('TRANSCRIPT_ROW_11_')
      }

      // 通过 ← / → 方向键在卡片间切换（高度变化时不应残留顶部边框）
      for (const seq of ['\x1b[D', '\x1b[C']) {
        streams.input.push(seq)
        await new Promise((resolve) => setTimeout(resolve, 30))
        ink.onRender()
        const linesAfterArrow = getScreenLines(ink)
        expect(countChar(linesAfterArrow, '╭')).toBe(1)
        expect(countChar(linesAfterArrow, '╮')).toBe(1)
        expect(linesAfterArrow.join('\n')).toContain('TRANSCRIPT_ROW_11_')
      }

      // 按 Esc 关闭浮层（等待 > App.NORMAL_TIMEOUT=50ms 以刷新独立 ESC）
      streams.input.push('\x1b')
      await new Promise((resolve) => setTimeout(resolve, 90))
      ink.onRender()
      const closedByEscLines = getScreenLines(ink)
      expect(countChar(closedByEscLines, '╭')).toBe(0)
      expect(closedByEscLines.join('\n')).toContain('TRANSCRIPT_ROW_11_')

      // 再次点击胶囊打开后再点击同一胶囊切换关闭
      const reopenPills = locateStatusPills()
      expect(ink.dispatchClick(reopenPills.contextCol, reopenPills.row)).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 30))
      ink.onRender()
      expect(countChar(getScreenLines(ink), '╭')).toBe(1)

      const closePills = locateStatusPills()
      expect(ink.dispatchClick(closePills.contextCol, closePills.row)).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 30))
      ink.onRender()
      const closedLines = getScreenLines(ink)
      expect(countChar(closedLines, '╭')).toBe(0)
      expect(closedLines.join('\n')).toContain('TRANSCRIPT_ROW_11_')
    } finally {
      ink.unmount()
      streams.input.destroy()
      setFullscreenRuntimeOverride(null)
      resetCostState()
    }
  })
})
