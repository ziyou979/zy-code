import * as React from 'react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRegisterOverlay } from '../context/OverlayContext.js'
import {
  type StatusbarPopoverData,
  useSetStatusbarPopover,
} from '../context/PromptOverlayContext.js'
import { useSettings } from '../hooks/useSettings.js'
import { useTerminalSize } from '../hooks/useTerminalSize.js'
import { Box, type ClickEvent, Text, useInput } from '../ink/index.js'
import { getGlobalConfig } from '../services/config/config.js'
import { resolveThemeSetting } from '../services/environment/systemTheme.js'
import { getTheme, type Theme } from '../services/environment/theme.js'
import { getBranch, getIsClean } from '../services/infra/git.js'
import { type ModelName } from '../services/model/model.js'
import type { StatuslineStyle } from '../services/settings/statuslineTypes.js'
import { isFullscreenEnvEnabled } from '../services/terminal/fullscreen.js'
import { useAppState } from '../state/AppState.js'
import { isPanelAgentTask } from '../tasks/local-agent-task/LocalAgentTask.js'
import type { ToolUseContext } from '../tools/tool.js'
import type { Message } from '../types/message.js'
import { getAgentDisplayModel } from './CoordinatorAgentStatus.js'
import { POPOVER_CARD_WIDTH, StatusbarPopover } from './statusbar/StatusbarPopover.js'
import {
  collectTokenSpeed,
  renderCompactStatusbarRows,
  renderStatusbarRows,
  type Segment,
  type StatusbarContext,
  type StatusbarPopoverId,
} from './statusbar/renderSegments.js'
import { mergeWithDefaults } from './statusbar/statusbarModuleDefaults.js'

type Props = {
  messages: Message[]
  isLoading: boolean
  mainLoopModel: ModelName
  onOpenModelPicker?: () => void
  getToolUseContext?: () => ToolUseContext
  hasInput?: boolean
  suppressPopover?: boolean
}

type ActivePopoverState = {
  id: StatusbarPopoverId
  anchorX: number
}

/** 加载期间刷新间隔（ms），确保 token/费用实时更新 */
const LOADING_REFRESH_MS = 500

function ClickableSegment({
  seg,
  segKey,
  theme,
  isHovered,
  isActive,
  flexShrink,
  onHover,
  onClick,
}: {
  seg: Segment
  segKey: string
  theme: Theme
  isHovered: boolean
  isActive: boolean
  flexShrink: number
  onHover: (key: string | null) => void
  onClick: (seg: Segment, event: ClickEvent) => void
}): React.ReactNode {
  const color = resolveColor(theme, seg.colorToken) as import('../ink/styles.js').Color
  const bg: keyof Theme | undefined = isActive
    ? 'messageActionsBackground'
    : isHovered
      ? 'userMessageBackgroundHover'
      : undefined

  if (!seg.action) {
    return (
      <Box flexShrink={flexShrink}>
        <Text color={color} wrap="truncate">
          {seg.text}
        </Text>
      </Box>
    )
  }

  return (
    <Box
      flexShrink={flexShrink}
      noSelect={true}
      backgroundColor={bg}
      onClick={(event) => onClick(seg, event)}
      onMouseEnter={() => onHover(segKey)}
      onMouseLeave={() => onHover(null)}
    >
      <Text color={color} bold={isActive} wrap="truncate">
        {seg.text}
      </Text>
    </Box>
  )
}

function BuiltInStatusBarInner({
  messages,
  isLoading,
  mainLoopModel,
  onOpenModelPicker,
  getToolUseContext,
  hasInput = false,
  suppressPopover = false,
}: Props): React.ReactNode {
  const settings = useSettings()
  const effortValue = useAppState((s) => s.effortValue)
  const thinkingEnabled = useAppState((s) => s.thinkingEnabled)
  const viewedTask = useAppState((s) =>
    s.viewingAgentTaskId ? s.tasks[s.viewingAgentTaskId] : undefined,
  )
  const { columns } = useTerminalSize()
  const [branch, setBranch] = useState<string | null>(null)
  const [gitClean, setGitClean] = useState<boolean | null>(null)
  const [memoryRss, setMemoryRss] = useState<number>(0)
  const [tick, setTick] = useState(0)
  const [activePopover, setActivePopover] = useState<ActivePopoverState | null>(null)
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const intervalRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined)

  const enabled = settings?.builtInStatusBar?.enabled !== false
  const style: StatuslineStyle = settings?.builtInStatusBar?.style ?? 'compact'
  const isFullscreen = isFullscreenEnvEnabled()

  // 异步获取 git 分支名和仓库状态
  useEffect(() => {
    let cancelled = false
    Promise.all([getBranch().catch(() => null), getIsClean().catch(() => null)]).then(
      ([b, clean]) => {
        if (!cancelled) {
          setBranch(b)
          setGitClean(clean)
        }
      },
    )
    return () => {
      cancelled = true
    }
  }, [])

  // 定时采样内存占用
  useEffect(() => {
    setMemoryRss(process.memoryUsage().rss)
    intervalRef.current = setInterval(() => {
      setMemoryRss(process.memoryUsage().rss)
    }, 5000)
    return () => {
      if (intervalRef.current !== undefined) {
        clearInterval(intervalRef.current)
      }
    }
  }, [])

  // 加载期间定时刷新，确保 token/费用/耗时实时更新
  useEffect(() => {
    if (!isLoading) {
      return
    }
    const id = setInterval(() => setTick((n) => n + 1), LOADING_REFRESH_MS)
    return () => clearInterval(id)
  }, [isLoading])

  // 强制引用 tick 以避免 unused variable 警告（其值仅用于触发重渲染）
  void tick

  // 状态栏被关闭或补全/弹窗激活时收起浮层，避免叠层遮挡
  useEffect(() => {
    if (!enabled || suppressPopover) {
      setActivePopover(null)
    }
  }, [enabled, suppressPopover])

  const modules = useMemo(
    () => mergeWithDefaults(settings?.builtInStatusBar?.modules),
    [settings?.builtInStatusBar?.modules],
  )
  const showMemory = useMemo(() => modules.some((m) => m.id === 'memory' && m.visible), [modules])

  const theme = getTheme(resolveThemeSetting(getGlobalConfig().theme))

  const sessionCtx: StatusbarContext = {
    messages,
    mainLoopModel,
    effortValue,
    thinkingEnabled: thinkingEnabled ?? false,
    branch,
    gitClean,
    memoryRss,
    ...collectTokenSpeed(),
  }
  const threadCtx: StatusbarContext = isPanelAgentTask(viewedTask)
    ? {
        ...sessionCtx,
        threadLabel: viewedTask.description,
        isAgentThread: true,
        mainLoopModel: getAgentDisplayModel(viewedTask) ?? '',
        messages: viewedTask.messages ?? [],
      }
    : sessionCtx

  const availableColumns = Math.max(1, columns - 4)
  const rows =
    style === 'compact'
      ? renderCompactStatusbarRows(modules, sessionCtx, availableColumns, threadCtx)
      : renderStatusbarRows(modules, sessionCtx, availableColumns, threadCtx)

  const availableTabs: StatusbarPopoverId[] = []
  for (const seg of rows.flat()) {
    if (seg.action?.kind === 'popover' && !availableTabs.includes(seg.action.popoverId)) {
      availableTabs.push(seg.action.popoverId)
    }
  }

  const resolvedPopover =
    enabled && !suppressPopover && activePopover && availableTabs.includes(activePopover.id)
      ? activePopover
      : null

  useRegisterOverlay('statusbar-popover', resolvedPopover !== null)

  // 浮层展开时：Esc 关闭；输入框为空时 ←/→ 在各详情卡片间循环切换
  useInput(
    (_input, key) => {
      if (key.escape) {
        setActivePopover(null)
        return
      }
      if (hasInput || availableTabs.length <= 1) {
        return
      }
      if (!key.leftArrow && !key.rightArrow) {
        return
      }
      setActivePopover((prev) => {
        if (!prev) {
          return null
        }
        const idx = availableTabs.indexOf(prev.id)
        const baseIdx = idx >= 0 ? idx : 0
        const delta = key.rightArrow ? 1 : -1
        const nextIdx = (baseIdx + delta + availableTabs.length) % availableTabs.length
        return { id: availableTabs[nextIdx]!, anchorX: prev.anchorX }
      })
    },
    { isActive: resolvedPopover !== null },
  )

  const handleSegmentClick = useCallback(
    (seg: Segment, event: ClickEvent) => {
      if (event.cellIsBlank) {
        return
      }
      event.stopImmediatePropagation()
      if (!seg.action) {
        return
      }
      if (seg.action.kind === 'model') {
        setActivePopover(null)
        onOpenModelPicker?.()
        return
      }
      const nextId = seg.action.popoverId
      const anchorX = Math.max(0, event.col - event.localCol)
      setActivePopover((prev) => (prev?.id === nextId ? null : { id: nextId, anchorX }))
    },
    [onOpenModelPicker],
  )

  const popoverWidth = Math.min(POPOVER_CARD_WIDTH, Math.max(24, columns - 4))
  const activePopoverId = resolvedPopover?.id ?? null
  const activeAnchorX = resolvedPopover?.anchorX ?? 0
  const availableTabsKey = availableTabs.join(',')

  const popoverNode = useMemo(() => {
    if (!activePopoverId) {
      return null
    }
    return (
      <StatusbarPopover
        popoverId={activePopoverId}
        width={popoverWidth}
        sessionCtx={sessionCtx}
        threadCtx={threadCtx}
        showMemory={showMemory}
        getToolUseContext={getToolUseContext}
        availableTabs={availableTabs}
      />
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activePopoverId,
    popoverWidth,
    messages,
    mainLoopModel,
    effortValue,
    thinkingEnabled,
    branch,
    gitClean,
    memoryRss,
    tick,
    viewedTask,
    showMemory,
    getToolUseContext,
    availableTabsKey,
  ])

  const portalData: StatusbarPopoverData | null = useMemo(
    () =>
      isFullscreen && popoverNode
        ? {
            anchorX: activeAnchorX,
            width: popoverWidth,
            node: popoverNode,
          }
        : null,
    [isFullscreen, popoverNode, activeAnchorX, popoverWidth],
  )
  useSetStatusbarPopover(portalData)

  if (!enabled) {
    return null
  }

  const isSegActive = (seg: Segment): boolean =>
    seg.action?.kind === 'popover' && activePopoverId === seg.action.popoverId

  return (
    <Box flexDirection="column">
      {!isFullscreen && popoverNode}
      {rows.map((row, rowIndex) => (
        <Box key={rowIndex} flexDirection="row" overflow="hidden">
          {row.map((seg, i) => {
            const segKey = `${style}-${rowIndex}-${seg.id ?? i}`
            return (
              <React.Fragment key={segKey}>
                {i > 0 && (
                  <Box flexShrink={0}>
                    <Text dimColor> │ </Text>
                  </Box>
                )}
                <ClickableSegment
                  seg={seg}
                  segKey={segKey}
                  theme={theme}
                  isHovered={hoveredKey === segKey}
                  isActive={isSegActive(seg)}
                  flexShrink={i === 0 ? 0 : 1}
                  onHover={setHoveredKey}
                  onClick={handleSegmentClick}
                />
              </React.Fragment>
            )
          })}
        </Box>
      ))}
    </Box>
  )
}

/**
 * Resolve a theme token name (e.g. "success", "rainbow_blue_shimmer") to its
 * actual color string. Falls back to the token itself if the name isn't in
 * the theme — Ink accepts named colors like 'blue' as a last resort.
 */
function resolveColor(theme: Theme, token: string): string {
  const value = (theme as unknown as Record<string, string>)[token]
  return value ?? token
}

export const BuiltInStatusBar = memo(BuiltInStatusBarInner)
