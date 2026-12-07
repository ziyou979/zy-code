import { useState } from 'react'
import { useExitOnCtrlCDWithKeybindings } from '../hooks/useExitOnCtrlCDWithKeybindings.js'
import { logEvent } from '../services/analytics/index.js'
import { tSync } from '../i18n/index.js'
import { Box, Text } from '../ink/index.js'
import { useKeybindings } from '../keybindings/useKeybinding.js'
import {
  getDefaultMainLoopModel,
  type ModelSetting,
  type SessionModelSelection,
  modelDisplayString,
  parseUserSpecifiedModel,
} from '../services/model/model.js'
import {
  applyModelOptionSelection,
  findSessionModelOption,
  getModelOptions,
  type ModelOption,
} from '../services/model/modelOptions.js'
import { useAppState, useSetAppState } from '../state/AppState.js'
import { isModelAllowed } from '../services/model/modelAllowlist.js'
import { getAPIProvider } from '../services/model/providers.js'
import {
  clampEffort,
  type EffortLevel,
  getDefaultEffortForModel,
  getModelEffortLevels,
  isEffortLevel,
  modelSupportsEffort,
  resolveEffortForModel,
  resolvePickerEffortPersistence,
  toPersistableEffort,
} from '../services/effort/effort.js'
import { getSettingsForSource, updateSettingsForSource } from '../services/settings/settings.js'
import { ConfigurableShortcutHint } from './ConfigurableShortcutHint.js'
import { Select } from './CustomSelect/index.js'
import { Byline } from './design-system/Byline.js'
import { KeyboardShortcutHint } from './design-system/KeyboardShortcutHint.js'
import { Pane } from './design-system/Pane.js'
import { effortLevelToSymbol } from './EffortIndicator.js'
export type Props = {
  initial: string | null
  onSelect: (
    model: string | null,
    effort: EffortLevel | undefined,
    reference?: SessionModelSelection,
  ) => void
  sessionScoped?: boolean
  onCancel?: () => void
  isStandaloneCommand?: boolean
  /** Overrides the dim header line below "Select model". */
  headerText?: string
  /**
   * When true, skip writing effortLevel to userSettings on selection.
   * Used by the assistant installer wizard where the model choice is
   * project-scoped (written to the assistant's .zy/settings.json via
   * install.ts) and should not leak to the user's global ~/.zy/settings.
   */
  skipSettingsWrite?: boolean
  /**
   * Optional callback to launch the model tiers configuration flow.
   */
  onConfigureTiers?: () => void
}
const NO_PREFERENCE = '__NO_PREFERENCE__'
const CURRENT_SESSION_MODEL = '__CURRENT_SESSION_MODEL__'
type PickerOption = {
  value: string
  label: string
  description: string
  modelOption?: ModelOption
}

export function ModelPicker({
  initial,
  onSelect,
  onCancel,
  isStandaloneCommand,
  headerText,
  skipSettingsWrite,
  sessionScoped = false,
  onConfigureTiers,
}: Props) {
  const setAppState = useSetAppState()
  const exitState = useExitOnCtrlCDWithKeybindings()
  const sessionModel = useAppState((state) =>
    sessionScoped && state.sessionModel && isModelAllowed(state.sessionModel.model)
      ? state.sessionModel
      : undefined,
  )
  const [hasToggledEffort, setHasToggledEffort] = useState(false)
  const effortValue = useAppState((s) => s.effortValue)
  const initialEffort =
    effortValue !== undefined && isEffortLevel(effortValue) ? effortValue : undefined
  const [effort, setEffort] = useState(initialEffort)
  const modelOptions = getModelOptions().filter(
    (option) => !skipSettingsWrite || !option.pickerValue || option.pickerValue === option.value,
  )
  const fallbackModel = sessionModel?.model ?? (initial && isModelAllowed(initial) ? initial : null)
  const initialOption = sessionModel
    ? findSessionModelOption(modelOptions, sessionModel)
    : modelOptions.find((option) => option.value === fallbackModel)
  const fallbackOption =
    !initialOption && fallbackModel !== null
      ? {
          value: fallbackModel,
          pickerValue: sessionModel ? CURRENT_SESSION_MODEL : undefined,
          label: modelDisplayString(fallbackModel),
          description: tSync('modelPicker.currentModel'),
        }
      : undefined
  const optionsWithInitial = fallbackOption ? [...modelOptions, fallbackOption] : modelOptions
  const initialValue =
    initialOption?.pickerValue ??
    initialOption?.value ??
    fallbackOption?.pickerValue ??
    fallbackModel ??
    NO_PREFERENCE
  const [focusedValue, setFocusedValue] = useState(initialValue)
  const selectOptions: PickerOption[] = optionsWithInitial.map((modelOption) => ({
    ...modelOption,
    value: modelOption.pickerValue ?? modelOption.value ?? NO_PREFERENCE,
    // 同名候选和会话兜底项可使用独立的选项键，模型解析和提交仍使用原始选项。
    modelOption,
  }))
  if (onConfigureTiers) {
    selectOptions.push({
      value: '__configure_tiers__',
      label: `⚙️  ${tSync('settings.configureModelTiersOption')}`,
      description: tSync('settings.configureModelTiersOptionDesc'),
    })
  }
  const initialFocusValue = selectOptions.some((_) => _.value === initialValue)
    ? initialValue
    : (selectOptions[0]?.value ?? undefined)
  const visibleCount = Math.min(10, selectOptions.length)
  const hiddenCount = Math.max(0, selectOptions.length - visibleCount)
  const focusedModelName = selectOptions.find((option) => option.value === focusedValue)?.label
  const focusedModel = resolveOptionModel(focusedValue, selectOptions)
  const focusedLevels = focusedModel ? getModelEffortLevels(focusedModel) : []
  const focusedSupportsEffort = focusedLevels.length > 0
  const focusedDefaultEffort = getDefaultEffortLevelForOption(focusedValue, selectOptions)
  // 将当前选择 clamp 到聚焦模型支持的档位(例如从支持 max 的模型切到不支持的模型)。
  const displayEffort = focusedModel
    ? resolveEffortForModel(focusedModel, effort ?? focusedDefaultEffort)
    : undefined
  const handleFocus = (value: string) => {
    setFocusedValue(value)
    if (!hasToggledEffort && effortValue === undefined) {
      setEffort(getDefaultEffortLevelForOption(value, selectOptions))
    }
  }
  const handleCycleEffort = (direction: 'left' | 'right') => {
    if (!focusedSupportsEffort) {
      return
    }
    setEffort((prev) => cycleEffortLevel(prev ?? focusedDefaultEffort, direction, focusedLevels))
    setHasToggledEffort(true)
  }
  useKeybindings(
    {
      'modelPicker:decreaseEffort': () => handleCycleEffort('left'),
      'modelPicker:increaseEffort': () => handleCycleEffort('right'),
    },
    {
      context: 'ModelPicker',
    },
  )
  const handleSelect = function handleSelect(selectedValue: string) {
    if (selectedValue === '__configure_tiers__') {
      onConfigureTiers?.()
      return
    }
    logEvent('zy_model_command_menu_effort', {
      effort: effort as unknown as number | boolean | undefined,
    })
    const selectedOption = selectOptions.find(
      (option) => option.value === selectedValue,
    )?.modelOption
    const selectedModel = resolveOptionModel(selectedValue, selectOptions)
    if (
      selectedValue !== NO_PREFERENCE &&
      (!selectedOption || (selectedModel && !isModelAllowed(selectedModel)))
    ) {
      return
    }
    const defaultEffort = getDefaultEffortLevelForOption(selectedValue, selectOptions)
    const effortLevel = resolvePickerEffortPersistence(
      selectedModel ? resolveEffortForModel(selectedModel, effort ?? defaultEffort) : undefined,
      defaultEffort,
      getSettingsForSource('userSettings')?.effortLevel as EffortLevel | undefined,
      hasToggledEffort,
    )
    if (!skipSettingsWrite && !sessionScoped) {
      const persistable = toPersistableEffort(effortLevel)
      if (persistable !== undefined) {
        updateSettingsForSource('userSettings', {
          effortLevel: persistable,
        })
      }
      setAppState((prev) => (prev.sessionModel ? prev : { ...prev, effortValue: effortLevel }))
    }
    const selectedEffort =
      selectedModel && modelSupportsEffort(selectedModel) ? effortLevel : undefined
    if (!selectedOption || selectedValue === NO_PREFERENCE) {
      onSelect(null, selectedEffort)
      return
    }
    if (sessionModel && selectedValue === initialValue) {
      onSelect(sessionModel.model, selectedEffort, sessionModel)
      return
    }
    const candidate = selectedOption.candidateSelection?.candidate
    if (sessionScoped && candidate) {
      onSelect(candidate.model, selectedEffort, {
        model: candidate.model,
        provider: candidate.provider ?? getAPIProvider(),
        authProfile: candidate.authProfile,
        tier: selectedOption.candidateSelection?.tier,
      })
      return
    }
    onSelect(applyModelOptionSelection(selectedOption), selectedEffort)
  }
  const content = (
    <Box flexDirection="column">
      {
        <Box flexDirection="column">
          {
            <Box marginBottom={1} flexDirection="column">
              {
                <Text color="remember" bold={true}>
                  {tSync('modelPicker.selectModel')}
                </Text>
              }
              {<Text dimColor={true}>{headerText ?? tSync('modelPicker.description')}</Text>}
              {sessionModel && (
                <Text dimColor={true}>
                  {tSync('modelPicker.currentlyUsing', {
                    model: modelDisplayString(sessionModel.model),
                  })}
                </Text>
              )}
            </Box>
          }
          {
            <Box flexDirection="column" marginBottom={1}>
              {
                <Box flexDirection="column">
                  <Select
                    defaultValue={initialValue}
                    defaultFocusValue={initialFocusValue}
                    options={selectOptions}
                    onChange={handleSelect}
                    onFocus={handleFocus}
                    onCancel={onCancel ?? _temp4}
                    visibleOptionCount={visibleCount}
                  />
                </Box>
              }
              {hiddenCount > 0 && (
                <Box paddingLeft={3}>
                  <Text dimColor={true}>
                    {tSync('modelPicker.andMore', { count: hiddenCount })}
                  </Text>
                </Box>
              )}
            </Box>
          }
          {
            <Box marginBottom={1} flexDirection="column">
              {focusedSupportsEffort ? (
                <Text dimColor={true}>
                  <EffortLevelIndicator effort={displayEffort} />{' '}
                  {tSync('modelPicker.effortLabel', {
                    effort: tSync(`effort.${displayEffort}`),
                  })}
                  {displayEffort === focusedDefaultEffort ? tSync('modelPicker.effortDefault') : ''}{' '}
                  <Text color="subtle">{tSync('modelPicker.adjustHint')}</Text>
                </Text>
              ) : (
                <Text color="subtle">
                  <EffortLevelIndicator effort={undefined} />{' '}
                  {tSync('modelPicker.effortNotSupported')}
                  {focusedModelName
                    ? tSync('modelPicker.effortNotSupportedFor', { modelName: focusedModelName })
                    : ''}
                </Text>
              )}
            </Box>
          }
        </Box>
      }
      {isStandaloneCommand && (
        <Text dimColor={true} italic={true}>
          {exitState.pending ? (
            <>{tSync('modelPicker.pressAgainToExit', { key: exitState.keyName ?? '' })}</>
          ) : (
            <Byline>
              <KeyboardShortcutHint shortcut="Enter" action="confirm" />
              <ConfigurableShortcutHint
                action="select:cancel"
                context="Select"
                fallback="Esc"
                description="exit"
              />
            </Byline>
          )}
        </Text>
      )}
    </Box>
  )
  if (!isStandaloneCommand) {
    return content
  }
  return <Pane color="permission">{content}</Pane>
}
function _temp4() {}
function resolveOptionModel(
  value: string | undefined,
  options: PickerOption[],
): string | undefined {
  if (!value) {
    return undefined
  }
  if (value === NO_PREFERENCE) {
    return getDefaultMainLoopModel()
  }
  const option = options.find((candidate) => candidate.value === value)?.modelOption
  if (!option?.value) {
    return undefined
  }
  if (value === CURRENT_SESSION_MODEL) {
    return option.value
  }
  return option.candidateSelection?.candidate.model ?? parseUserSpecifiedModel(option.value)
}
// biome-ignore lint/suspicious/noExplicitAny: UI 组件动态类型兼容
function EffortLevelIndicator({ effort }: { effort: any }) {
  const effortSymbol = effortLevelToSymbol(effort ?? 'low')
  return <Text color={effort ? 'zy' : 'subtle'}>{effortSymbol}</Text>
}
function cycleEffortLevel(
  current: EffortLevel,
  direction: 'left' | 'right',
  levels: readonly EffortLevel[],
): EffortLevel {
  if (levels.length === 0) {
    return current
  }
  // 如果当前级别不在该模型支持的档位中（例如切换模型后），钳位到最接近的合法档。
  const idx = levels.indexOf(current)
  const currentIndex = idx !== -1 ? idx : Math.max(0, levels.indexOf(clampEffort(current, levels)!))
  if (direction === 'right') {
    return levels[(currentIndex + 1) % levels.length]!
  } else {
    return levels[(currentIndex - 1 + levels.length) % levels.length]!
  }
}
function getDefaultEffortLevelForOption(
  value: string | undefined,
  options: PickerOption[],
): EffortLevel {
  const resolved = resolveOptionModel(value, options) ?? getDefaultMainLoopModel()!
  const defaultValue = getDefaultEffortForModel(resolved)
  return defaultValue !== undefined && isEffortLevel(defaultValue) ? defaultValue : 'thorough'
}
