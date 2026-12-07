import * as React from 'react'
import { useCallback, useMemo, useState } from 'react'
import { Select } from '../../components/CustomSelect/select.js'
import { Pane } from '../../components/design-system/Pane.js'
import {
  renderCompactStatusbarRows,
  renderStatusbarRows,
  type StatusbarContext,
} from '../../components/statusbar/renderSegments.js'
import {
  COLOR_TOKENS,
  DEFAULT_MODULES,
  effectiveColor,
  effectiveIcon,
  effectivePathMode,
  effectiveTtftSymbol,
  ICON_LIBRARY,
  type ModuleConfig,
  type ModuleId,
  mergeWithDefaults,
  TTFT_SYMBOL_LIBRARY,
} from '../../components/statusbar/statusbarModuleDefaults.js'
import {
  STATUSLINE_PATH_MODES,
  type StatuslinePathMode,
  type StatuslineStyle,
} from '../../services/settings/statuslineTypes.js'
import { BALLOT_BOX, CHECKBOX_CHECKED } from '../../constants/figures.js'
import { useMainLoopModel } from '../../hooks/useMainLoopModel.js'
import { useSettings } from '../../hooks/useSettings.js'
import { useTerminalSize } from '../../hooks/useTerminalSize.js'
import { tSync } from '../../i18n/index.js'
import { stringWidth } from '../../utils/stringWidth.js'
import { padVisual } from '../../utils/truncate.js'
import { Box, Text, useInput } from '../../ink/index.js'
import { useAppState } from '../../state/AppState.js'
import type { LocalJSXCommandOnDone } from '../types.js'
import { getGlobalConfig } from '../../services/config/config.js'
import { getEffectiveStatuslineConfig } from '../../services/settings/statuslineConfig.js'
import { resolveThemeSetting } from '../../services/environment/systemTheme.js'
import { getTheme, type Theme } from '../../services/environment/theme.js'

type Mode = 'main' | 'icon' | 'color' | 'path' | 'ttft'

type Props = {
  initial: readonly ModuleConfig[]
  initialStyle: StatuslineStyle
  onSave: (result: { style: StatuslineStyle; modules: ModuleConfig[] }) => void
  onCancel: () => void
}

/**
 * Interactive `/statusline` configuration dialog.
 *
 * Shows a live preview of the configured status bar at the top, then a
 * selectable list of modules below. Each row can be toggled (visible/hidden),
 * have its icon or color overridden, and be reordered. Changes are staged
 * locally — only persisted when the user presses Enter.
 */
export function StatuslineConfigDialog({
  initial,
  initialStyle,
  onSave,
  onCancel,
}: Props): React.ReactNode {
  const [modules, setModules] = useState<ModuleConfig[]>(() => initial.map((m) => ({ ...m })))
  const [style, setStyle] = useState<StatuslineStyle>(initialStyle)
  const [focusedId, setFocusedId] = useState<ModuleId>(initial[0]?.id ?? 'directory')
  const [mode, setMode] = useState<Mode>('main')

  const focusedIndex = modules.findIndex((m) => m.id === focusedId)

  // ─── Mutators (staged state only) ─────────────────────────────────────
  const toggleVisible = useCallback(() => {
    setModules((prev) => prev.map((m) => (m.id === focusedId ? { ...m, visible: !m.visible } : m)))
  }, [focusedId])

  const moveFocused = useCallback(
    (direction: -1 | 1) => {
      setModules((prev) => {
        const idx = prev.findIndex((m) => m.id === focusedId)
        const target = idx + direction
        if (idx < 0 || target < 0 || target >= prev.length) {
          return prev
        }
        const next = prev.slice()
        ;[next[idx], next[target]] = [next[target]!, next[idx]!]
        return next
      })
    },
    [focusedId],
  )

  const moveFocusedToTop = useCallback(() => {
    setModules((prev) => {
      const idx = prev.findIndex((m) => m.id === focusedId)
      if (idx <= 0) return prev
      const next = prev.slice()
      const [item] = next.splice(idx, 1)
      next.unshift(item!)
      return next
    })
  }, [focusedId])

  const moveFocusedToBottom = useCallback(() => {
    setModules((prev) => {
      const idx = prev.findIndex((m) => m.id === focusedId)
      if (idx < 0 || idx === prev.length - 1) return prev
      const next = prev.slice()
      const [item] = next.splice(idx, 1)
      next.push(item!)
      return next
    })
  }, [focusedId])

  const resetFocused = useCallback(() => {
    setModules((prev) =>
      prev.map((m) => {
        if (m.id !== focusedId) {
          return m
        }
        const def = DEFAULT_MODULES.find((d) => d.id === m.id)
        return def ? { ...def } : m
      }),
    )
  }, [focusedId])

  const setIcon = useCallback(
    (icon: string) => {
      setModules((prev) => prev.map((m) => (m.id === focusedId ? { ...m, icon } : m)))
      setMode('main')
    },
    [focusedId],
  )

  const setColor = useCallback(
    (color: string) => {
      setModules((prev) => prev.map((m) => (m.id === focusedId ? { ...m, color } : m)))
      setMode('main')
    },
    [focusedId],
  )

  const setPathMode = useCallback(
    (pathMode: StatuslinePathMode) => {
      setModules((prev) => prev.map((m) => (m.id === focusedId ? { ...m, pathMode } : m)))
      setMode('main')
    },
    [focusedId],
  )

  const setTtftSymbol = useCallback(
    (ttftSymbol: string) => {
      setModules((prev) => prev.map((m) => (m.id === focusedId ? { ...m, ttftSymbol } : m)))
      setMode('main')
    },
    [focusedId],
  )

  // ─── Custom keybindings (only active on main view) ────────────────────
  useInput(
    (input, key) => {
      if (mode !== 'main') {
        return
      }
      if (key.return) {
        onSave({ style, modules })
        return
      }
      if (input === 's') {
        setStyle((prev) => (prev === 'compact' ? 'classic' : 'compact'))
        return
      }
      if (key.escape) {
        onCancel()
        return
      }
      if (input === ' ') {
        toggleVisible()
        return
      }
      if (input === 'i') {
        setMode('icon')
        return
      }
      if (input === 'c') {
        setMode('color')
        return
      }
      // p / t 只对特定模块有意义：p 仅 directory（路径显示方式），t 仅 speed（TTFT 符号）
      if (input === 'p' && focusedId === 'directory') {
        setMode('path')
        return
      }
      if (input === 't' && focusedId === 'speed') {
        setMode('ttft')
        return
      }
      if (input === 'r') {
        resetFocused()
        return
      }
      if (input === 'J' || (key.shift && key.downArrow)) {
        moveFocused(1)
        return
      }
      if (input === 'K' || (key.shift && key.upArrow)) {
        moveFocused(-1)
        return
      }
      if (input === 'g') {
        moveFocusedToTop()
        return
      }
      if (input === 'G') {
        moveFocusedToBottom()
        return
      }
    },
    { isActive: mode === 'main' },
  )

  // ─── Render ────────────────────────────────────────────────────────────
  return (
    <Pane color="permission">
      <Box flexDirection="column" gap={1}>
        <Text color="remember" bold>
          {tSync('statusline.dialog.title')}
        </Text>

        <Text dimColor>
          {tSync('statusline.dialog.styleLine', {
            style: tSync(`statusline.style.${style}` as never),
          })}
        </Text>

        <StatusbarPreview modules={modules} style={style} />

        {mode === 'main' && (
          <MainView
            modules={modules}
            focusedId={focusedId}
            onFocusChange={setFocusedId}
            onCancel={onCancel}
          />
        )}
        {mode === 'icon' && focusedIndex >= 0 && (
          <IconPickerView
            module={modules[focusedIndex]!}
            onPick={setIcon}
            onCancel={() => setMode('main')}
          />
        )}
        {mode === 'color' && focusedIndex >= 0 && (
          <ColorPickerView
            module={modules[focusedIndex]!}
            onPick={setColor}
            onCancel={() => setMode('main')}
          />
        )}
        {mode === 'path' && focusedIndex >= 0 && (
          <PathModePickerView
            module={modules[focusedIndex]!}
            onPick={setPathMode}
            onCancel={() => setMode('main')}
          />
        )}
        {mode === 'ttft' && focusedIndex >= 0 && (
          <TtftSymbolPickerView
            module={modules[focusedIndex]!}
            onPick={setTtftSymbol}
            onCancel={() => setMode('main')}
          />
        )}
      </Box>
    </Pane>
  )
}

// ─── Sub-components ────────────────────────────────────────────────────────

function StatusbarPreview({
  modules,
  style,
}: {
  modules: readonly ModuleConfig[]
  style: StatuslineStyle
}): React.ReactNode {
  const mainLoopModel = useMainLoopModel()
  const effortValue = useAppState((s) => s.effortValue)
  const thinkingEnabled = useAppState((s) => s.thinkingEnabled)
  const { columns } = useTerminalSize()
  const theme = getTheme(resolveThemeSetting(getGlobalConfig().theme))

  // Preview uses mock-but-plausible context values so users can see the
  // effect of icon/color/order changes without depending on live REPL state.
  const ctx: StatusbarContext = {
    messages: [],
    mainLoopModel,
    effortValue,
    thinkingEnabled: thinkingEnabled ?? false,
    branch: 'main',
    gitClean: true,
    memoryRss: 312 * 1024 * 1024,
    // speed/turns 无真实会话数据，用代表值让预览可见可配置
    tokensPerSecond: 42,
    avgTTFTMs: 850,
  }
  const availableColumns = Math.max(10, columns - 6)
  const rows =
    style === 'compact'
      ? renderCompactStatusbarRows(modules, ctx, availableColumns)
      : renderStatusbarRows(modules, ctx, availableColumns)

  return (
    <Box flexDirection="column">
      <Text dimColor>{tSync('statusline.dialog.previewLabel')}</Text>
      {rows.length === 0 ? (
        <Text dimColor>{tSync('statusline.dialog.previewEmpty')}</Text>
      ) : (
        rows.map((row, rowIndex) => (
          <Box key={rowIndex}>
            <Text wrap="truncate">
              {row.map((seg, i) => (
                <React.Fragment key={i}>
                  {i > 0 && <Text dimColor> │ </Text>}
                  <Text color={resolveColor(theme, seg.colorToken) as never}>{seg.text}</Text>
                </React.Fragment>
              ))}
            </Text>
          </Box>
        ))
      )}
    </Box>
  )
}

function MainView({
  modules,
  focusedId,
  onFocusChange,
  onCancel,
}: {
  modules: readonly ModuleConfig[]
  focusedId: ModuleId
  onFocusChange: (id: ModuleId) => void
  onCancel: () => void
}): React.ReactNode {
  const theme = getTheme(resolveThemeSetting(getGlobalConfig().theme))
  const options = useMemo(
    () =>
      modules.map((m, index) => ({
        value: m.id,
        label: <ModuleRow module={m} theme={theme} index={index} total={modules.length} />,
      })),
    [modules, theme],
  )

  return (
    <Box flexDirection="column" gap={1}>
      <Select
        options={options}
        defaultFocusValue={focusedId}
        onFocus={(v: string) => onFocusChange(v as ModuleId)}
        onCancel={onCancel}
        disableSelection
        hideIndexes
      />
      <Text dimColor>{tSync('statusline.dialog.hints')}</Text>
      <Text dimColor>{tSync('statusline.dialog.hintsConfirm')}</Text>
    </Box>
  )
}

/**
 * Single-row label for the module list. Returned as Select option `label`,
 * which Select wraps in a <Text> — so this MUST be Text-only (no <Box>),
 * otherwise Ink throws "<Box> can't be nested inside <Text>". Column
 * alignment is done via space-padding instead of Box widths.
 */
function ModuleRow({
  module,
  theme,
  index,
  total,
}: {
  module: ModuleConfig
  theme: Theme
  index: number
  total: number
}): React.ReactNode {
  const visible = module.visible
  const icon = effectiveIcon(module)
  const color = effectiveColor(module)
  const checkbox = visible ? CHECKBOX_CHECKED : BALLOT_BOX
  const iconCell = icon || '·'
  const name = tSync(`statusline.module.${module.id}` as never)
  // 位置编号（3 字符宽，如 "1. "）
  const posLabel = `${index + 1}.`
  const posPadded = padVisual(posLabel, stringWidth(posLabel), 3)
  // 方向箭头（2 字符宽）
  const arrows = index === 0 ? '↓' : index === total - 1 ? '↑' : '↕'
  // Column widths in terminal cells: name=14, icon=3 (with trailing space).
  const namePadded = padVisual(name, stringWidth(name), 14)
  const iconPadded = padVisual(iconCell, stringWidth(iconCell), 3)
  return (
    <Text>
      {checkbox} <Text dimColor>{posPadded}</Text>
      <Text bold={visible} dimColor={!visible}>
        {namePadded}
      </Text>
      <Text dimColor={!visible}>{iconPadded}</Text>
      <Text color={resolveColor(theme, color) as never}>■</Text>
      <Text dimColor> {color}</Text>
      <Text dimColor> {arrows}</Text>
    </Text>
  )
}

function IconPickerView({
  module,
  onPick,
  onCancel,
}: {
  module: ModuleConfig
  onPick: (icon: string) => void
  onCancel: () => void
}): React.ReactNode {
  const library = ICON_LIBRARY[module.id]
  const options = library.map((ic) => ({
    value: ic === '' ? '__none__' : ic,
    // Text-only label (Select wraps in <Text>); pad icon to fixed cell width.
    label: (
      <Text>
        {padVisual(ic || ' ', stringWidth(ic || ' '), 3)}
        <Text dimColor>{ic === '' ? tSync('statusline.icon.none') : ic}</Text>
      </Text>
    ),
  }))
  const current = effectiveIcon(module)
  const defaultFocus = current === '' ? '__none__' : current
  return (
    <Box flexDirection="column" gap={1}>
      <Text bold>
        {tSync('statusline.iconPicker.title', {
          module: tSync(`statusline.module.${module.id}` as never),
        })}
      </Text>
      <Select
        options={options}
        defaultFocusValue={defaultFocus}
        onChange={(v: string) => onPick(v === '__none__' ? '' : v)}
        onCancel={onCancel}
        hideIndexes
      />
      <Text dimColor>{tSync('statusline.dialog.pickHints')}</Text>
    </Box>
  )
}

function ColorPickerView({
  module,
  onPick,
  onCancel,
}: {
  module: ModuleConfig
  onPick: (color: string) => void
  onCancel: () => void
}): React.ReactNode {
  const theme = getTheme(resolveThemeSetting(getGlobalConfig().theme))
  const options = COLOR_TOKENS.map((c) => ({
    value: c.token,
    // Text-only label (Select wraps in <Text>); inline color swatch is a
    // nested <Text color>, which is legal — only <Box> is forbidden here.
    label: (
      <Text>
        <Text color={resolveColor(theme, c.token) as never}>■ </Text>
        {tSync(c.labelKey as never)}
        <Text dimColor> · {c.token}</Text>
      </Text>
    ),
  }))
  const current = effectiveColor(module)
  return (
    <Box flexDirection="column" gap={1}>
      <Text bold>
        {tSync('statusline.colorPicker.title', {
          module: tSync(`statusline.module.${module.id}` as never),
        })}
      </Text>
      <Select
        options={options}
        defaultFocusValue={current}
        onChange={(v: string) => onPick(v)}
        onCancel={onCancel}
        hideIndexes
      />
      <Text dimColor>{tSync('statusline.dialog.pickHints')}</Text>
    </Box>
  )
}

function resolveColor(theme: Theme, token: string): string {
  const value = (theme as unknown as Record<string, string>)[token]
  return value ?? token
}

/**
 * directory 模块的路径显示方式选择器：项目名（basename）或全路径。
 * 默认 'name' 与历史行为一致。
 */
function PathModePickerView({
  module,
  onPick,
  onCancel,
}: {
  module: ModuleConfig
  onPick: (mode: StatuslinePathMode) => void
  onCancel: () => void
}): React.ReactNode {
  const options = STATUSLINE_PATH_MODES.map((mode) => ({
    value: mode,
    // Text-only label（Select 外层包 <Text>，此处不能再嵌 Box）
    label: <Text>{tSync(`statusline.pathMode.${mode}` as never)}</Text>,
  }))
  const current = effectivePathMode(module)
  return (
    <Box flexDirection="column" gap={1}>
      <Text bold>
        {tSync('statusline.pathPicker.title', {
          module: tSync(`statusline.module.${module.id}` as never),
        })}
      </Text>
      <Select
        options={options}
        defaultFocusValue={current}
        onChange={(v: string) => onPick(v as StatuslinePathMode)}
        onCancel={onCancel}
        hideIndexes
      />
      <Text dimColor>{tSync('statusline.dialog.pickHints')}</Text>
    </Box>
  )
}

/**
 * speed 模块的 TTFT 前缀符号选择器（τ 默认，'' 表示不显示符号）。
 * 与 IconPickerView 同款「符号 + 说明」两列标签，保持视觉一致。
 */
function TtftSymbolPickerView({
  module,
  onPick,
  onCancel,
}: {
  module: ModuleConfig
  onPick: (symbol: string) => void
  onCancel: () => void
}): React.ReactNode {
  const options = TTFT_SYMBOL_LIBRARY.map((sym) => ({
    value: sym === '' ? '__none__' : sym,
    label: (
      <Text>
        {padVisual(sym || ' ', stringWidth(sym || ' '), 3)}
        <Text dimColor>{sym === '' ? tSync('statusline.ttftSymbol.none') : sym}</Text>
      </Text>
    ),
  }))
  const current = effectiveTtftSymbol(module)
  const defaultFocus = current === '' ? '__none__' : current
  return (
    <Box flexDirection="column" gap={1}>
      <Text bold>
        {tSync('statusline.ttftSymbolPicker.title', {
          module: tSync(`statusline.module.${module.id}` as never),
        })}
      </Text>
      <Select
        options={options}
        defaultFocusValue={defaultFocus}
        onChange={(v: string) => onPick(v === '__none__' ? '' : v)}
        onCancel={onCancel}
        hideIndexes
      />
      <Text dimColor>{tSync('statusline.dialog.pickHints')}</Text>
    </Box>
  )
}

// ─── Public helper to wire into the slash command ──────────────────────────

export function createStatuslineDialog(
  onDone: LocalJSXCommandOnDone,
  saveAndApply: (result: { style: StatuslineStyle; modules: ModuleConfig[] }) => void,
): React.ReactNode {
  // Wrapper to read current settings at mount time. Hooks must run inside
  // the component, so we expose a small wrapper here.
  function Wrapper(): React.ReactNode {
    const settings = useSettings()
    const initial = useMemo(
      () => mergeWithDefaults(settings?.builtInStatusBar?.modules),
      [settings?.builtInStatusBar?.modules],
    )
    const initialStyle: StatuslineStyle = settings?.builtInStatusBar?.style ?? 'compact'
    return (
      <StatuslineConfigDialog
        initial={initial}
        initialStyle={initialStyle}
        onSave={(result) => {
          saveAndApply(result)
          onDone(tSync('statusline.saved'), { display: 'system' })
        }}
        onCancel={() => onDone(undefined, { display: 'skip' })}
      />
    )
  }
  return <Wrapper />
}
