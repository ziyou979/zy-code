// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
import type { Task } from '../../services/tasks-service/tasks.js'
import { feature } from 'bun:bundle'
// Dead code elimination: conditional import for COORDINATOR_MODE
/* eslint-disable @typescript-eslint/no-require-imports */
const coordinatorModule = feature('COORDINATOR_MODE')
  ? (require('../../coordinator/coordinatorMode.js') as typeof import('../../coordinator/coordinatorMode.js'))
  : undefined
/* eslint-enable @typescript-eslint/no-require-imports */
import { Box, type ClickEvent, Link, Text } from '../../ink/index.js'
import { stringWidth } from '../../utils/stringWidth.js'
import * as React from 'react'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { VimMode, PromptInputMode } from '../../types/textInputTypes.js'
import type { ToolPermissionContext } from '../../tools/tool.js'
import { isVimModeEnabled } from './utils.js'
import { useShortcutDisplay } from '../../keybindings/useShortcutDisplay.js'
import {
  permissionModeSymbol,
  permissionModeIndicator,
  getModeColor,
} from '../../services/permissions/permissionMode.js'
import { BackgroundTaskStatus } from '../tasks/BackgroundTaskStatus.js'
import { isBackgroundTask } from '../../tasks/types.js'
import { isPanelAgentTask } from '../../tasks/local-agent-task/LocalAgentTask.js'
import { tSync } from '../../i18n/index.js'
import { getVisibleAgentTasks } from '../CoordinatorAgentStatus.js'
import { count } from '../../utils/array.js'
import { shouldHideTasksFooter } from '../tasks/TaskStatusUtils.js'
import { isAgentSwarmsEnabled } from '../../services/swarm/agentSwarmsEnabled.js'
import { TeamStatus } from '../teams/TeamStatus.js'
import { isInProcessEnabled } from '../../services/swarm/backends/registry.js'
import { useAppState, useAppStateStore } from '../../state/AppState.js'
import HistorySearchInput from './HistorySearchInput.js'
import { usePrStatus } from '../../hooks/usePrStatus.js'
import type { KeyboardShortcutAction } from '../design-system/KeyboardShortcutHint.js'
import { KeyboardShortcutHint } from '../design-system/KeyboardShortcutHint.js'
import { Byline } from '../design-system/Byline.js'
import { useTerminalSize } from '../../hooks/useTerminalSize.js'
import { useTasks } from '../../hooks/useTasks.js'
import { formatDuration } from '../../utils/format.js'
import { VoiceWarmupHint } from './VoiceIndicator.js'
import { useVoiceEnabled } from '../../hooks/useVoiceEnabled.js'
import { useVoiceState } from '../../context/voice.js'
import { isFullscreenEnvEnabled } from '../../services/terminal/fullscreen.js'
import { isXtermJs } from '../../ink/terminal.js'
import { useHasSelection, useSelection } from '../../ink/hooks/useSelection.js'
import { getGlobalConfig, saveGlobalConfig } from '../../services/config/config.js'
import { getPlatform } from '../../services/shell/platform.js'
import { isInternalBuild } from '../../services/infra/envUtils.js'
import { PrBadge } from '../PrBadge.js'
import { TungstenPill } from '../TungstenPill.js'

// Dead code elimination: conditional import for proactive mode
/* eslint-disable @typescript-eslint/no-require-imports */
const proactiveModule =
  feature('PROACTIVE') || feature('KAIROS') ? require('../../proactive/index.js') : null
/* eslint-enable @typescript-eslint/no-require-imports */
const NO_OP_SUBSCRIBE = (_cb: () => void) => () => {}
const NULL = () => null
const MAX_VOICE_HINT_SHOWS = 3
type Props = {
  exitMessage: {
    show: boolean
    key?: string
  }
  vimMode: VimMode | undefined
  mode: PromptInputMode
  toolPermissionContext: ToolPermissionContext
  suppressHint: boolean
  isLoading: boolean
  showMemoryTypeSelector?: boolean
  tasksSelected: boolean
  teamsSelected: boolean
  tmuxSelected: boolean
  teammateFooterIndex?: number
  isPasting?: boolean
  isSearching: boolean
  historyQuery: string
  setHistoryQuery: (query: string) => void
  historyFailedMatch: boolean
  onOpenTasksDialog?: (taskId?: string) => void
  onCycleMode?: () => void
}
function ProactiveCountdown() {
  const nextTickAt = useSyncExternalStore(
    proactiveModule?.subscribeToProactiveChanges ?? NO_OP_SUBSCRIBE,
    proactiveModule?.getNextTickAt ?? NULL,
    NULL,
  )
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null)
  useEffect(() => {
    if (nextTickAt === null) {
      setRemainingSeconds(null)
      return
    }
    const update = function update() {
      const remaining = Math.max(0, Math.ceil((nextTickAt - Date.now()) / 1000))
      setRemainingSeconds(remaining)
    }
    update()
    const interval = setInterval(update, 1000)
    return () => clearInterval(interval)
  }, [nextTickAt])
  if (remainingSeconds === null) {
    return null
  }
  const formattedDuration = formatDuration(remainingSeconds * 1000, {
    mostSignificantOnly: true,
  })
  return (
    <Text dimColor={true}>{tSync('promptInput.waiting', { duration: formattedDuration })}</Text>
  )
}
export function PromptInputFooterLeftSide({
  exitMessage,
  vimMode,
  mode,
  toolPermissionContext,
  suppressHint,
  isLoading,
  tasksSelected,
  teamsSelected,
  tmuxSelected,
  teammateFooterIndex,
  isPasting,
  isSearching,
  historyQuery,
  setHistoryQuery,
  historyFailedMatch,
  onOpenTasksDialog,
  onCycleMode,
}: Props) {
  if (exitMessage.show) {
    return (
      <Text dimColor={true} key="exit-message">
        {tSync('help.pressAgainToExit', { keyName: exitMessage.key ?? '' })}
      </Text>
    )
  }
  if (isPasting) {
    return (
      <Text dimColor={true} key="pasting-message">
        {tSync('promptInput.pasting')}
      </Text>
    )
  }
  const showVimInsert = isVimModeEnabled() && vimMode === 'INSERT' && !isSearching
  const showVimVisual = isVimModeEnabled() && vimMode === 'VISUAL' && !isSearching
  return (
    <Box justifyContent="flex-start" gap={1}>
      {isSearching && (
        <HistorySearchInput
          value={historyQuery}
          onChange={setHistoryQuery}
          historyFailedMatch={historyFailedMatch}
        />
      )}
      {showVimInsert ? (
        <Text dimColor={true} key="vim-insert">
          {tSync('promptInput.vimInsert')}
        </Text>
      ) : showVimVisual ? (
        <Text dimColor={true} key="vim-visual">
          {tSync('promptInput.vimVisual')}
        </Text>
      ) : null}
      {
        <ModeIndicator
          mode={mode}
          toolPermissionContext={toolPermissionContext}
          showHint={!suppressHint && !showVimInsert && !showVimVisual}
          isLoading={isLoading}
          tasksSelected={tasksSelected}
          teamsSelected={teamsSelected}
          teammateFooterIndex={teammateFooterIndex}
          tmuxSelected={tmuxSelected}
          onOpenTasksDialog={onOpenTasksDialog}
          onCycleMode={onCycleMode}
        />
      }
    </Box>
  )
}
type ModeIndicatorProps = {
  mode: PromptInputMode
  toolPermissionContext: ToolPermissionContext
  showHint: boolean
  isLoading: boolean
  tasksSelected: boolean
  teamsSelected: boolean
  tmuxSelected: boolean
  teammateFooterIndex?: number
  onOpenTasksDialog?: (taskId?: string) => void
  onCycleMode?: () => void
}
function ModeIndicator({
  mode,
  toolPermissionContext,
  showHint,
  isLoading,
  tasksSelected,
  teamsSelected,
  tmuxSelected,
  teammateFooterIndex,
  onOpenTasksDialog,
  onCycleMode,
}: ModeIndicatorProps): React.ReactNode {
  const { columns } = useTerminalSize()
  const [modeHovered, setModeHovered] = useState(false)
  const modeCycleShortcut = useShortcutDisplay('chat:cycleMode', 'Chat', 'shift+tab')
  const tasks = useAppState((s) => s.tasks)
  const teamContext = useAppState((s_0) => s_0.teamContext)
  const viewSelectionMode = useAppState((s_1) => s_1.viewSelectionMode)
  const viewingAgentTaskId = useAppState((s_2) => s_2.viewingAgentTaskId)
  const expandedView = useAppState((s_3) => s_3.expandedView)
  const showSpinnerTree = expandedView === 'teammates'
  const prStatus = usePrStatus(isLoading, isPrStatusEnabled())
  const hasTmuxSession = useAppState(
    (s_4) => isInternalBuild() && s_4.tungstenActiveSession !== undefined,
  )
  const nextTickAt = useSyncExternalStore(
    proactiveModule?.subscribeToProactiveChanges ?? NO_OP_SUBSCRIBE,
    proactiveModule?.getNextTickAt ?? NULL,
    NULL,
  )
  // biome-ignore lint/correctness/useHookAtTopLevel: feature() is a compile-time constant
  const voiceEnabled = feature('VOICE_MODE') ? useVoiceEnabled() : false
  const voiceState = feature('VOICE_MODE')
    ? // biome-ignore lint/correctness/useHookAtTopLevel: feature() is a compile-time constant
      useVoiceState((s_5) => s_5.voiceState)
    : ('idle' as const)
  const voiceWarmingUp = feature('VOICE_MODE')
    ? // biome-ignore lint/correctness/useHookAtTopLevel: feature() is a compile-time constant
      useVoiceState((s_6) => s_6.voiceWarmingUp)
    : false
  const hasSelection = useHasSelection()
  const selGetState = useSelection().getState
  const hasNextTick = nextTickAt !== null
  const isCoordinator = feature('COORDINATOR_MODE')
    ? coordinatorModule?.isCoordinatorMode() === true
    : false
  const runningTaskCount = useMemo(
    () =>
      count(
        Object.values(tasks),
        (t) => isBackgroundTask(t) && !(isInternalBuild() && isPanelAgentTask(t)),
      ),
    [tasks],
  )
  const todoTasks = useTasks()
  const hasTaskItems = todoTasks !== undefined && todoTasks.length > 0
  const escShortcut = useShortcutDisplay('chat:cancel', 'Chat', 'esc').toLowerCase()
  const todosShortcut = useShortcutDisplay('app:toggleTodos', 'Global', 'ctrl+t')
  const killAgentsShortcut = useShortcutDisplay('chat:killAgents', 'Chat', 'ctrl+x ctrl+k')
  const voiceKeyShortcut = feature('VOICE_MODE')
    ? // biome-ignore lint/correctness/useHookAtTopLevel: feature() is a compile-time constant
      useShortcutDisplay('voice:pushToTalk', 'Chat', 'Space')
    : ''
  // Captured at mount so the hint doesn't flicker mid-session if another
  // CC instance increments the counter. Incremented once via useEffect the
  // first time voice is enabled in this session — approximates "hint was
  // shown" without tracking the exact render-time condition (which depends
  // on parts/hintParts computed after the early-return hooks boundary).
  const [voiceHintUnderCap] = feature('VOICE_MODE')
    ? // biome-ignore lint/correctness/useHookAtTopLevel: feature() is a compile-time constant
      useState(() => (getGlobalConfig().voiceFooterHintSeenCount ?? 0) < MAX_VOICE_HINT_SHOWS)
    : [false]
  // biome-ignore lint/correctness/useHookAtTopLevel: feature() is a compile-time constant
  const voiceHintIncrementedRef = feature('VOICE_MODE') ? useRef(false) : null
  useEffect(() => {
    if (feature('VOICE_MODE')) {
      if (!voiceEnabled || !voiceHintUnderCap) {
        return
      }
      if (voiceHintIncrementedRef?.current) {
        return
      }
      if (voiceHintIncrementedRef) {
        voiceHintIncrementedRef.current = true
      }
      const newCount = (getGlobalConfig().voiceFooterHintSeenCount ?? 0) + 1
      saveGlobalConfig((prev) => {
        if ((prev.voiceFooterHintSeenCount ?? 0) >= newCount) {
          return prev
        }
        return {
          ...prev,
          voiceFooterHintSeenCount: newCount,
        }
      })
    }
  }, [voiceEnabled, voiceHintUnderCap, voiceHintIncrementedRef?.current, voiceHintIncrementedRef])
  const isKillAgentsConfirmShowing = useAppState(
    (state) => state.notifications.current?.key === 'kill-agents-confirm',
  )

  // Derive team info from teamContext (no filesystem I/O needed)
  // Match the same logic as TeamStatus to avoid trailing separator
  // In-process mode uses Shift+Down/Up navigation, not footer teams menu
  const hasTeams =
    isAgentSwarmsEnabled() &&
    !isInProcessEnabled() &&
    teamContext !== undefined &&
    (Object.values(teamContext.teammates) as { name: string }[]).filter(
      (t) => t.name !== 'team-lead',
    ).length > 0
  if (mode === 'bash') {
    return <Text color="bashBorder">{tSync('help.bashMode')}</Text>
  }
  const currentMode = toolPermissionContext?.mode
  const hasActiveMode = currentMode !== undefined
  const viewedTask = viewingAgentTaskId ? tasks[viewingAgentTaskId] : undefined
  const isViewingTeammate =
    viewSelectionMode === 'viewing-agent' && viewedTask?.type === 'in_process_teammate'
  const isViewingCompletedTeammate =
    isViewingTeammate && viewedTask != null && viewedTask.status !== 'running'
  const hasBackgroundTasks = runningTaskCount > 0 || isViewingTeammate

  // Count primary items (permission mode or coordinator mode, background tasks, and teams)
  const primaryItemCount =
    (isCoordinator || hasActiveMode ? 1 : 0) + (hasBackgroundTasks ? 1 : 0) + (hasTeams ? 1 : 0)

  // PR indicator is short (~10 chars) — unlike the old diff indicator the
  // >=100 threshold was tuned for. Now that auto mode is effectively the
  // baseline, primaryItemCount is ≥1 for most sessions; keep the threshold
  // low enough to show PR status on standard 80-col terminals.
  const shouldShowPrStatus =
    isPrStatusEnabled() &&
    prStatus.number !== null &&
    prStatus.reviewState !== null &&
    prStatus.url !== null &&
    primaryItemCount < 2 &&
    (primaryItemCount === 0 || columns >= 80)

  // Hide the shift+tab hint when there are 2 primary items
  const shouldShowModeHint = primaryItemCount < 2

  // Check if we have in-process teammates (showing pills)
  // In spinner-tree mode, pills are disabled - teammates appear in the spinner tree instead
  const hasInProcessTeammates =
    !showSpinnerTree &&
    hasBackgroundTasks &&
    // biome-ignore lint/suspicious/noExplicitAny: UI 组件动态类型兼容
    (Object.values(tasks) as { type?: string }[]).some(
      (task) => task.type === 'in_process_teammate',
    )
  const hasTeammatePills = hasInProcessTeammates || (!showSpinnerTree && isViewingTeammate)

  // In remote mode (`zy assistant`, --teleport) the agent runs elsewhere;
  // the local permission mode shown here doesn't reflect the agent's state.
  // Rendered before the tasks pill so a long pill label (e.g. ultraplan URL)
  // doesn't push the mode indicator off-screen.
  // 按渲染器列宽补齐图标区域，保持图标和模式名称的逻辑列起点一致。
  // 字体的实际字形宽度可能与列宽不同，此处不能保证跨字体的视觉间距相同。
  const modeSymbol = currentMode ? permissionModeSymbol(currentMode) : ''
  const modeSymbolPadding = ' '.repeat(Math.max(0, 2 - stringWidth(modeSymbol)))
  const modeText =
    currentMode && hasActiveMode ? (
      <Text color={getModeColor(currentMode)} key="mode">
        {modeSymbol}
        {modeSymbolPadding} {permissionModeIndicator(currentMode)}
      </Text>
    ) : null
  const modeHint =
    currentMode && hasActiveMode && shouldShowModeHint ? (
      <Text dimColor>
        {' '}
        <KeyboardShortcutHint shortcut={modeCycleShortcut} action="cycle" parens />
      </Text>
    ) : null
  const modeBox = modeText ? (
    onCycleMode ? (
      <Box
        flexShrink={0}
        noSelect={true}
        backgroundColor={modeHovered ? 'userMessageBackgroundHover' : undefined}
        onClick={(event: ClickEvent) => {
          if (event.cellIsBlank) {
            return
          }
          event.stopImmediatePropagation()
          onCycleMode()
        }}
        onMouseEnter={() => setModeHovered(true)}
        onMouseLeave={() => setModeHovered(false)}
      >
        {modeText}
      </Box>
    ) : (
      <Box flexShrink={0}>{modeText}</Box>
    )
  ) : null

  // Build parts array - exclude BackgroundTaskStatus when we have teammate pills
  // (teammate pills get their own row)
  const parts = [
    // BackgroundTaskStatus is NOT in parts — it renders as a Box sibling so
    // its click-target Box isn't nested inside the <Text wrap="truncate">
    // wrapper (reconciler throws on Box-in-Text).
    // Tmux pill (ant-only) — appears right after tasks in nav order
    ...(isInternalBuild() && hasTmuxSession
      ? [<TungstenPill key="tmux" selected={tmuxSelected} />]
      : []),
    ...(isAgentSwarmsEnabled() && hasTeams
      ? [
          <TeamStatus
            key="teams"
            teamsSelected={teamsSelected}
            showHint={showHint && !hasBackgroundTasks}
          />,
        ]
      : []),
    ...(shouldShowPrStatus
      ? [
          <PrBadge
            key="pr-status"
            number={prStatus.number!}
            url={prStatus.url!}
            reviewState={prStatus.reviewState!}
          />,
        ]
      : []),
  ]

  // Check if any in-process teammates exist (for hint text cycling)
  const hasAnyInProcessTeammates = Object.values(tasks).some(
    (task) => task.type === 'in_process_teammate' && task.status === 'running',
  )
  const hasRunningAgentTasks = Object.values(tasks).some(
    (task) => task.type === 'local_agent' && task.status === 'running',
  )

  // ESC 中断提示始终显示（不受 showHint / builtInStatusBar 影响）
  if (isLoading) {
    parts.push(
      <Text dimColor key="esc">
        <KeyboardShortcutHint shortcut={escShortcut} action="interrupt" />
      </Text>,
    )
  }

  // Get hint parts separately for potential second-line rendering
  const hintParts = showHint
    ? getSpinnerHintParts(
        isLoading,
        escShortcut,
        todosShortcut,
        killAgentsShortcut,
        hasTaskItems,
        expandedView,
        hasAnyInProcessTeammates,
        hasRunningAgentTasks,
        isKillAgentsConfirmShowing,
      )
    : []
  if (isViewingCompletedTeammate) {
    parts.push(
      <Text dimColor key="esc-return">
        <KeyboardShortcutHint shortcut={escShortcut} action="return to team lead" />
      </Text>,
    )
  } else if ((feature('PROACTIVE') || feature('KAIROS')) && hasNextTick) {
    parts.push(<ProactiveCountdown key="proactive" />)
  } else if (!hasTeammatePills && showHint) {
    parts.push(...hintParts)
  }

  // When we have teammate pills, always render them on their own line above other parts
  if (hasTeammatePills) {
    // Don't append spinner hints when viewing a completed teammate —
    // the "esc to return to team lead" hint already replaces "esc to interrupt"
    const trailingParts = [...parts, ...(isViewingCompletedTeammate ? [] : hintParts)]
    return (
      <Box flexDirection="column">
        <Box>
          <BackgroundTaskStatus
            tasksSelected={tasksSelected}
            isViewingTeammate={isViewingTeammate}
            teammateFooterIndex={teammateFooterIndex}
            isLeaderIdle={!isLoading}
            onOpenDialog={onOpenTasksDialog}
          />
        </Box>
        {(modeBox || trailingParts.length > 0) && (
          <Box height={1} overflow="hidden">
            {modeBox && (
              <Box flexShrink={0}>
                {modeBox}
                {modeHint}
                {trailingParts.length > 0 && <Text dimColor> · </Text>}
              </Box>
            )}
            {trailingParts.length > 0 && (
              <Text wrap="truncate">
                <Byline>{trailingParts}</Byline>
              </Text>
            )}
          </Box>
        )}
      </Box>
    )
  }

  // Add "↓ to manage tasks" hint when panel has visible rows
  const hasCoordinatorTasks = isInternalBuild() && getVisibleAgentTasks(tasks).length > 0

  // Tasks pill renders as a Box sibling (not a parts entry) so its
  // click-target Box isn't nested inside <Text wrap="truncate"> — the
  // reconciler throws on Box-in-Text. Computed here so the empty-checks
  // below still treat "pill present" as non-empty.
  const tasksPart =
    hasBackgroundTasks && !hasTeammatePills && !shouldHideTasksFooter(tasks, showSpinnerTree) ? (
      <BackgroundTaskStatus
        tasksSelected={tasksSelected}
        isViewingTeammate={isViewingTeammate}
        teammateFooterIndex={teammateFooterIndex}
        isLeaderIdle={!isLoading}
        onOpenDialog={onOpenTasksDialog}
      />
    ) : null
  if (parts.length === 0 && !tasksPart && !modeBox && showHint) {
    parts.push(
      <Text dimColor key="shortcuts-hint">
        {tSync('shortcut.shortcutsHint')}
      </Text>,
    )
  }

  // Only replace the idle voice hint when there's something to say — otherwise
  // fall through instead of showing an empty Byline. "esc to clear" was removed
  // (looked like "esc to interrupt" when idle; esc-clears-selection is standard
  // UX) leaving only ctrl+c (copyOnSelect off) and the xterm.js native-select hint.
  const copyOnSelect = getGlobalConfig().copyOnSelect ?? true
  const selectionHintHasContent = hasSelection && (!copyOnSelect || isXtermJs())

  // Warmup hint takes priority — when the user is actively holding
  // the activation key, show feedback regardless of other hints.
  if (feature('VOICE_MODE') && voiceEnabled && voiceWarmingUp) {
    parts.push(<VoiceWarmupHint key="voice-warmup" />)
  } else if (isFullscreenEnvEnabled() && selectionHintHasContent) {
    // xterm.js (VS Code/Cursor/Windsurf) force-selection modifier is
    // platform-specific and gated on macOS (SelectionService.shouldForceSelection):
    //   macOS:     altKey && macOptionClickForcesSelection (VS Code default: false)
    //   non-macOS: shiftKey
    // On macOS, if we RECEIVED an alt+click (lastPressHadAlt), the VS Code
    // setting is off — xterm.js would have consumed the event otherwise.
    // Tell the user the exact setting to flip instead of repeating the
    // option+click hint they just tried.
    // Non-reactive getState() read is safe: lastPressHadAlt is immutable
    // while hasSelection is true (set pre-drag, cleared with selection).
    const isMac = getPlatform() === 'macos'
    const altClickFailed = isMac && (selGetState()?.lastPressHadAlt ?? false)
    parts.push(
      <Text dimColor key="selection-copy">
        <Byline>
          {!copyOnSelect && <KeyboardShortcutHint shortcut="ctrl+c" action="copy" />}
          {isXtermJs() &&
            (altClickFailed ? (
              <Text>{tSync('promptInput.selectionMacOption')}</Text>
            ) : (
              <KeyboardShortcutHint
                shortcut={isMac ? 'option+click' : 'shift+click'}
                action="native select"
              />
            ))}
        </Byline>
      </Text>,
    )
  } else if (
    feature('VOICE_MODE') &&
    parts.length > 0 &&
    showHint &&
    voiceEnabled &&
    voiceState === 'idle' &&
    hintParts.length === 0 &&
    voiceHintUnderCap
  ) {
    parts.push(
      <Text dimColor key="voice-hint">
        {tSync('promptInput.voiceHint', { shortcut: voiceKeyShortcut })}
      </Text>,
    )
  }
  if ((tasksPart || hasCoordinatorTasks) && showHint && !hasTeams) {
    parts.push(
      <Text dimColor key="manage-tasks">
        {tasksSelected ? (
          <KeyboardShortcutHint shortcut="Enter" action="view tasks" />
        ) : (
          <KeyboardShortcutHint shortcut="↓" action="manage" />
        )}
      </Text>,
    )
  }

  // In fullscreen the bottom section is flexShrink:0 — every row here
  // is a row stolen from the ScrollBox. This component must have a STABLE
  // height so the footer never grows/shrinks and shifts scroll content.
  // Returning null when parts is empty (e.g. StatusLine on → suppressHint
  // → showHint=false → no "? for shortcuts") would let a later-added
  // part (e.g. the selection copy/native-select hints) grow the column
  // from 0→1 row. Always render 1 row in fullscreen; return a space when
  // empty so Yoga reserves the row without painting anything visible.
  if (parts.length === 0 && !tasksPart && !modeBox) {
    return isFullscreenEnvEnabled() ? <Text> </Text> : null
  }

  // flexShrink=0 keeps mode + pill at natural width; the remaining parts
  // truncate at the tail as one string inside the Text wrapper.
  return (
    <Box height={1} overflow="hidden">
      {modeBox && (
        <Box flexShrink={0}>
          {modeBox}
          {modeHint}
          {(tasksPart || parts.length > 0) && <Text dimColor> · </Text>}
        </Box>
      )}
      {tasksPart && (
        <Box flexShrink={0}>
          {tasksPart}
          {parts.length > 0 && <Text dimColor> · </Text>}
        </Box>
      )}
      {parts.length > 0 && (
        <Text wrap="truncate">
          <Byline>{parts}</Byline>
        </Text>
      )}
    </Box>
  )
}
function getSpinnerHintParts(
  isLoading: boolean,
  _escShortcut: string,
  todosShortcut: string,
  killAgentsShortcut: string,
  hasTaskItems: boolean,
  expandedView: 'none' | 'tasks' | 'teammates',
  hasTeammates: boolean,
  hasRunningAgentTasks: boolean,
  isKillAgentsConfirmShowing: boolean,
): React.ReactElement[] {
  let toggleAction: string
  if (hasTeammates) {
    // Cycling: none → tasks → teammates → none
    switch (expandedView) {
      case 'none':
        toggleAction = 'show tasks'
        break
      case 'tasks':
        toggleAction = 'show teammates'
        break
      case 'teammates':
        toggleAction = 'hide'
        break
    }
  } else {
    toggleAction = expandedView === 'tasks' ? 'hide tasks' : 'show tasks'
  }

  // Show the toggle hint only when there are task items to display or
  // teammates to cycle to
  const showToggleHint = hasTaskItems || hasTeammates
  return [
    // ESC 中断提示已移至 ModeIndicator 中独立渲染（不受 showHint 影响）
    ...(!isLoading && hasRunningAgentTasks && !isKillAgentsConfirmShowing
      ? [
          <Text dimColor key="kill-agents">
            <KeyboardShortcutHint shortcut={killAgentsShortcut} action="stop agents" />
          </Text>,
        ]
      : []),
    ...(showToggleHint
      ? [
          <Text dimColor key="toggle-tasks">
            <KeyboardShortcutHint
              shortcut={todosShortcut}
              action={toggleAction as KeyboardShortcutAction}
            />
          </Text>,
        ]
      : []),
  ]
}
function isPrStatusEnabled(): boolean {
  return getGlobalConfig().prStatusFooterEnabled ?? true
}
