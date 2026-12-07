import * as React from 'react'
import { useEffect, useRef, useState } from 'react'
import { CLOCKWISE_ARROWS } from '../../constants/figures.js'
import { getUiLanguage, tSync } from '../../i18n/index.js'
import { Box, Text } from '../../ink/index.js'
import {
  analyzeContextUsageLocal,
  type LocalContextBreakdown,
} from '../../services/compact/analyzeContext.js'
import type { Theme } from '../../services/environment/theme.js'
import type { ToolUseContext } from '../../tools/tool.js'
import { formatDuration, formatDurationZh, formatTokens } from '../../utils/format.js'
import { stringWidth } from '../../utils/stringWidth.js'
import { truncateToWidth } from '../../utils/truncate.js'
import {
  collectContextSummary,
  collectSessionStatsSummary,
  collectTokenUsageSummary,
  type StatusbarContext,
  type StatusbarPopoverId,
} from './renderSegments.js'

/** 详情浮层卡片的推荐总宽度（含左右边框 2 格与内边距 2 格） */
export const POPOVER_CARD_WIDTH = 44

/** 缓存最近一次纯本地上下文估算，避免同一消息快照下重复计算 */
let cachedBreakdown: { key: string; data: LocalContextBreakdown } | null = null

type Props = {
  popoverId: StatusbarPopoverId
  width: number
  sessionCtx: StatusbarContext
  threadCtx: StatusbarContext
  showMemory: boolean
  getToolUseContext?: () => ToolUseContext
  availableTabs: readonly StatusbarPopoverId[]
}

function formatPopoverDuration(ms: number, isZh: boolean): string {
  if (ms <= 0) {
    return isZh ? '0秒' : '0s'
  }
  if (ms < 10_000) {
    const sec = (ms / 1000).toFixed(1).replace(/\.0$/, '')
    return `${sec}${isZh ? '秒' : 's'}`
  }
  if (ms < 60_000) {
    return `${Math.round(ms / 1000)}${isZh ? '秒' : 's'}`
  }
  if (isZh) {
    return formatDurationZh(ms, { hideTrailingZeros: true }).replace(/ /g, '')
  }
  return formatDuration(ms, { hideTrailingZeros: true })
}

function formatExactTokens(tokens: number): string {
  return `${Math.round(tokens).toLocaleString('en-US')} tok`
}

function formatPopoverCost(amount: number, symbol: string): string {
  return amount >= 0.01 ? `${symbol}${amount.toFixed(2)}` : `${symbol}${amount.toFixed(4)}`
}

function formatMemoryRss(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
  }
  return `${Math.round(bytes / (1024 * 1024))} MB`
}

function PopoverRow({
  label,
  value,
  valueColor,
  swatchColor,
  innerWidth,
  dimLabel = true,
  boldValue = false,
}: {
  label: string
  value: string
  valueColor?: keyof Theme
  swatchColor?: keyof Theme
  innerWidth: number
  dimLabel?: boolean
  boldValue?: boolean
}): React.ReactNode {
  const prefixWidth = swatchColor ? 2 : 0
  const valueWidth = stringWidth(value)
  const maxLabelWidth = Math.max(4, innerWidth - prefixWidth - valueWidth - 2)
  const trimmedLabel = truncateToWidth(label, maxLabelWidth)
  const gap = Math.max(1, innerWidth - prefixWidth - stringWidth(trimmedLabel) - valueWidth)

  return (
    <Box>
      <Text>
        {swatchColor && <Text color={swatchColor}>■ </Text>}
        <Text dimColor={dimLabel}>{trimmedLabel}</Text>
        {' '.repeat(gap)}
        <Text color={valueColor} bold={boldValue}>
          {value}
        </Text>
      </Text>
    </Box>
  )
}

function SessionPopoverBody({
  sessionCtx,
  showMemory,
  innerWidth,
}: {
  sessionCtx: StatusbarContext
  showMemory: boolean
  innerWidth: number
}): React.ReactNode {
  const isZh = getUiLanguage() === 'zh-CN'
  const summary = collectSessionStatsSummary(sessionCtx)

  let headerRight = '—'
  if (summary.turns > 0 && summary.steps > 0) {
    headerRight = tSync('statusline.pill.turnsAndSteps', {
      turns: summary.turns,
      steps: summary.steps,
    })
  } else if (summary.turns > 0) {
    headerRight = tSync('statusline.pill.turnsOnly', { turns: summary.turns })
  } else if (summary.steps > 0) {
    headerRight = tSync('statusline.pill.stepsOnly', { steps: summary.steps })
  }

  const tpsText =
    summary.tokensPerSecond !== null ? `${Math.round(summary.tokensPerSecond)} tok/s` : '—'
  const ttftText = summary.avgTTFTMs !== null ? formatPopoverDuration(summary.avgTTFTMs, isZh) : '—'

  return (
    <Box flexDirection="column">
      <PopoverRow
        label={`${CLOCKWISE_ARROWS} ${tSync('statusline.popover.sessionTitle')}`}
        value={headerRight}
        innerWidth={innerWidth}
        dimLabel={false}
        boldValue={true}
      />
      <Text dimColor>{'─'.repeat(innerWidth)}</Text>
      <PopoverRow
        label={tSync('statusline.popover.modelTime')}
        value={formatPopoverDuration(summary.apiDurationMs, isZh)}
        innerWidth={innerWidth}
      />
      <PopoverRow
        label={tSync('statusline.popover.toolTime')}
        value={formatPopoverDuration(summary.toolDurationMs, isZh)}
        innerWidth={innerWidth}
      />
      <PopoverRow
        label={tSync('statusline.popover.avgTtft')}
        value={ttftText}
        innerWidth={innerWidth}
      />
      <PopoverRow
        label={tSync('statusline.popover.outputSpeed')}
        value={tpsText}
        valueColor={summary.tokensPerSecond !== null ? 'suggestion' : undefined}
        innerWidth={innerWidth}
      />
      {showMemory && summary.memoryRss > 0 && (
        <PopoverRow
          label={tSync('statusline.popover.memory')}
          value={formatMemoryRss(summary.memoryRss)}
          innerWidth={innerWidth}
        />
      )}
    </Box>
  )
}

function TokensPopoverBody({ innerWidth }: { innerWidth: number }): React.ReactNode {
  const summary = collectTokenUsageSummary()
  const cacheHitText = summary.cacheHitRate !== null ? `${summary.cacheHitRate}%` : '—'
  const cacheHitColor: keyof Theme | undefined =
    summary.cacheHitRate !== null && summary.cacheHitRate >= 50 ? 'success' : undefined
  const costText =
    summary.costsByCurrency.length > 0
      ? summary.costsByCurrency.map((c) => formatPopoverCost(c.amount, c.symbol)).join(' + ')
      : null

  return (
    <Box flexDirection="column">
      <PopoverRow
        label={`⛁ ${tSync('statusline.popover.tokensTitle')}`}
        value={formatExactTokens(summary.totalTokens)}
        innerWidth={innerWidth}
        dimLabel={false}
        boldValue={true}
      />
      <Text dimColor>{'─'.repeat(innerWidth)}</Text>
      <PopoverRow
        label={tSync('statusline.popover.cacheHit')}
        value={cacheHitText}
        valueColor={cacheHitColor}
        innerWidth={innerWidth}
      />
      <PopoverRow
        label={tSync('statusline.popover.uncachedInput')}
        value={formatExactTokens(summary.uncachedInput)}
        innerWidth={innerWidth}
      />
      <PopoverRow
        label={tSync('statusline.popover.cacheRead')}
        value={formatExactTokens(summary.cacheRead)}
        innerWidth={innerWidth}
      />
      <PopoverRow
        label={tSync('statusline.popover.cacheWrite')}
        value={formatExactTokens(summary.cacheCreation)}
        innerWidth={innerWidth}
      />
      <PopoverRow
        label={tSync('statusline.popover.output')}
        value={formatExactTokens(summary.output)}
        innerWidth={innerWidth}
      />
      {costText && (
        <PopoverRow
          label={tSync('statusline.popover.cost')}
          value={costText}
          valueColor="warning"
          innerWidth={innerWidth}
        />
      )}
    </Box>
  )
}

/** 构造彩色分段进度条，保证每个非零分类至少占 1 格且总长不超过可用宽度 */
function SegmentedContextBar({
  breakdown,
  innerWidth,
}: {
  breakdown: LocalContextBreakdown | null
  innerWidth: number
}): React.ReactNode {
  if (!breakdown || breakdown.maxTokens <= 0 || breakdown.categories.length === 0) {
    return <Text dimColor>{'─'.repeat(innerWidth)}</Text>
  }

  let usedCells = 0
  const segments: Array<{ key: string; cells: number; color: keyof Theme }> = []
  for (const cat of breakdown.categories) {
    const remaining = innerWidth - usedCells
    if (remaining <= 0) {
      break
    }
    const rawCells = Math.round((cat.tokens / breakdown.maxTokens) * innerWidth)
    const cells = Math.min(remaining, Math.max(1, rawCells))
    usedCells += cells
    segments.push({ key: cat.id, cells, color: cat.color })
  }
  const freeCells = Math.max(0, innerWidth - usedCells)

  return (
    <Box>
      <Text>
        {segments.map((seg) => (
          <Text key={seg.key} color={seg.color}>
            {'█'.repeat(seg.cells)}
          </Text>
        ))}
        {freeCells > 0 && <Text dimColor>{'─'.repeat(freeCells)}</Text>}
      </Text>
    </Box>
  )
}

function ContextPopoverBody({
  threadCtx,
  getToolUseContext,
  innerWidth,
}: {
  threadCtx: StatusbarContext
  getToolUseContext?: () => ToolUseContext
  innerWidth: number
}): React.ReactNode {
  const summary = collectContextSummary(threadCtx)
  const [breakdown, setBreakdown] = useState<LocalContextBreakdown | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const getToolUseContextRef = useRef(getToolUseContext)
  getToolUseContextRef.current = getToolUseContext
  const hasToolUseContext = getToolUseContext !== undefined

  const lastMessage = threadCtx.messages.at(-1)
  const lastUuid = lastMessage && 'uuid' in lastMessage ? String(lastMessage.uuid) : ''
  const model = threadCtx.mainLoopModel

  useEffect(() => {
    const contextFactory = getToolUseContextRef.current
    if (!model || !contextFactory) {
      setBreakdown(null)
      setLoadFailed(false)
      return
    }
    const toolUseContext = contextFactory()
    const tools = toolUseContext.options.tools
    const cacheKey = `${model}|${threadCtx.messages.length}|${lastUuid}|${tools.length}`
    if (cachedBreakdown?.key === cacheKey) {
      setBreakdown(cachedBreakdown.data)
      setLoadFailed(false)
      return
    }

    let cancelled = false
    setLoadFailed(false)
    const appState = toolUseContext.getAppState()
    void analyzeContextUsageLocal({
      messages: threadCtx.messages,
      model,
      getToolPermissionContext: async () => appState.toolPermissionContext,
      tools,
      agentDefinitions: appState.agentDefinitions,
      toolUseContext,
    })
      .then((result) => {
        if (cancelled) {
          return
        }
        cachedBreakdown = { key: cacheKey, data: result }
        setBreakdown(result)
      })
      .catch(() => {
        if (!cancelled) {
          setLoadFailed(true)
        }
      })

    return () => {
      cancelled = true
    }
  }, [model, threadCtx.messages, lastUuid, hasToolUseContext])

  const maxTokens = summary?.maxTokens ?? breakdown?.maxTokens ?? 0
  const displayUsedTokens = summary?.hasUsage
    ? summary.usedTokens
    : (breakdown?.estimatedTotalTokens ?? 0)
  const displayPct =
    summary?.hasUsage || maxTokens <= 0
      ? (summary?.usedPct ?? 0)
      : Math.round((displayUsedTokens / maxTokens) * 100)
  const pctColor: keyof Theme | undefined =
    displayPct >= 75 ? 'error' : displayPct >= 50 ? 'warning' : undefined
  const headerPrefix = summary?.hasUsage ? '' : '~'
  const headerRight =
    maxTokens > 0
      ? `${headerPrefix}${formatTokens(displayUsedTokens)} / ${formatTokens(maxTokens)}`
      : '—'

  return (
    <Box flexDirection="column">
      <PopoverRow
        label={tSync('statusline.popover.contextTitle', { pct: displayPct })}
        value={headerRight}
        valueColor={pctColor}
        innerWidth={innerWidth}
        dimLabel={false}
        boldValue={true}
      />
      <SegmentedContextBar breakdown={breakdown} innerWidth={innerWidth} />
      {breakdown === null && !loadFailed && getToolUseContext && (
        <Text dimColor>{tSync('statusline.popover.estimating')}</Text>
      )}
      {breakdown?.categories.map((cat) => (
        <PopoverRow
          key={cat.id}
          label={tSync(cat.labelKey as never)}
          value={`~${formatTokens(cat.tokens)}`}
          swatchColor={cat.color}
          innerWidth={innerWidth}
        />
      ))}
      {breakdown && breakdown.reservedTokens > 0 && breakdown.reservedLabelKey && (
        <PopoverRow
          label={tSync(breakdown.reservedLabelKey as never)}
          value={`~${formatTokens(breakdown.reservedTokens)}`}
          swatchColor="promptBorder"
          innerWidth={innerWidth}
        />
      )}
    </Box>
  )
}

/**
 * 状态栏胶囊点击展开的圆角浮层卡片：展示会话统计、Token 用量或上下文分布。
 */
export function StatusbarPopover({
  popoverId,
  width,
  sessionCtx,
  threadCtx,
  showMemory,
  getToolUseContext,
  availableTabs,
}: Props): React.ReactNode {
  // borderStyle="round" 占 2 列，paddingX={1} 占 2 列
  const innerWidth = Math.max(16, width - 4)
  const canSwitch = availableTabs.length > 1
  const footerHint =
    popoverId === 'context' && canSwitch
      ? tSync('statusline.popover.hintContextClose')
      : canSwitch
        ? tSync('statusline.popover.hintSwitchClose')
        : tSync('statusline.popover.hintCloseOnly')

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="promptBorder"
      paddingX={1}
      width={width}
    >
      {popoverId === 'session' && (
        <SessionPopoverBody
          sessionCtx={sessionCtx}
          showMemory={showMemory}
          innerWidth={innerWidth}
        />
      )}
      {popoverId === 'tokens' && <TokensPopoverBody innerWidth={innerWidth} />}
      {popoverId === 'context' && (
        <ContextPopoverBody
          threadCtx={threadCtx}
          getToolUseContext={getToolUseContext}
          innerWidth={innerWidth}
        />
      )}
      <Box marginTop={1}>
        <Text dimColor wrap="truncate">
          {footerHint}
        </Text>
      </Box>
    </Box>
  )
}
