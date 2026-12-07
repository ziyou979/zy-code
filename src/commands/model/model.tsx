import chalk from 'chalk'
import * as React from 'react'
import type { CommandResultDisplay } from '../index.js'
import { ModelPicker } from '../../components/ModelPicker.js'
import { ModelTierConfigFlow } from '../../components/ModelTierConfigDialog.js'
import { COMMON_HELP_ARGS, COMMON_INFO_ARGS } from '../../constants/xml.js'
import { tSync } from '../../i18n/index.js'
import { Box } from '../../ink/index.js'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from '../../services/analytics/index.js'
import { isKnownModelAlias } from '../../services/model/aliases.js'
import {
  getDefaultMainLoopModelSetting,
  renderDefaultModelSetting,
} from '../../services/model/model.js'
import { isModelAllowed } from '../../services/model/modelAllowlist.js'
import { validateModel } from '../../services/model/validateModel.js'
import { useAppState, useSetAppState } from '../../state/AppState.js'
import type { LocalJSXCommandCall, LocalJSXCommandOnDone } from '../types.js'
import type { EffortLevel } from '../../services/effort/effortTypes.js'
import type { SessionModelSelection } from '../../services/model/model.js'
import { selectSessionModel } from '../../services/model/sessionModel.js'
import { renderModelLabel } from './performModelChange.js'

function ModelPickerWrapper({ onDone }: { onDone: LocalJSXCommandOnDone }) {
  const [isConfiguringTiers, setIsConfiguringTiers] = React.useState(false)
  const mainLoopModel = useAppState((s) => s.mainLoopModel)
  const mainLoopModelForSession = useAppState((state) => state.mainLoopModelForSession)
  const setAppState = useSetAppState()

  if (isConfiguringTiers) {
    return (
      <ModelTierConfigFlow
        onDone={(msg) => onDone(msg ?? tSync('settings.modelConfigUpdated'))}
        onCancel={() => setIsConfiguringTiers(false)}
      />
    )
  }
  const handleCancel = function handleCancel() {
    logEvent('zy_model_command_menu', {
      action: 'cancel' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })
    const displayModel = renderModelLabel(mainLoopModelForSession ?? mainLoopModel)
    onDone(tSync('modelCommand.kept', { model: chalk.bold(displayModel) }), {
      display: 'system',
    })
  }
  const handleSelect = function handleSelect(
    model: string | null,
    effort?: EffortLevel,
    reference?: SessionModelSelection,
  ) {
    logEvent('zy_model_command_menu', {
      action: model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      from_model: (mainLoopModelForSession ??
        mainLoopModel) as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      to_model: model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })
    setAppState((prev) => selectSessionModel(prev, model, effort, reference))
    let message = tSync('modelCommand.set', { model: chalk.bold(renderModelLabel(model)) })
    if (effort !== undefined) {
      const effortDisplay = tSync(`effort.${effort}`) || effort
      message = tSync('modelCommand.setWithEffort', {
        model: chalk.bold(renderModelLabel(model)),
        effort: chalk.bold(effortDisplay),
      })
    }
    onDone(message)
  }
  return (
    <Box flexDirection="column">
      <ModelPicker
        initial={mainLoopModelForSession ?? mainLoopModel}
        sessionScoped
        headerText={tSync('modelCommand.sessionPickerHint')}
        onSelect={handleSelect}
        onCancel={handleCancel}
        onConfigureTiers={() => setIsConfiguringTiers(true)}
        isStandaloneCommand={true}
      />
    </Box>
  )
}
function SetModelAndClose({
  args,
  onDone,
}: {
  args: string
  onDone: (
    result?: string,
    options?: {
      display?: CommandResultDisplay
    },
  ) => void
}): React.ReactNode {
  const setAppState = useSetAppState()
  const model = args === 'default' ? null : args
  React.useEffect(() => {
    async function handleModelChange(): Promise<void> {
      if (model && !isModelAllowed(model)) {
        onDone(tSync('modelCommand.notAvailable', { model }), {
          display: 'system',
        })
        return
      }

      // Skip validation for default model
      if (!model) {
        setModel(null)
        return
      }

      // Skip validation for known aliases - they're predefined and should work
      if (isKnownModelAlias(model)) {
        setModel(model)
        return
      }

      // Validate and set custom model
      try {
        // Don't use parseUserSpecifiedModel for non-aliases since it lowercases the input
        // and model names are case-sensitive
        const { valid, error: error_0 } = await validateModel(model)
        if (valid) {
          setModel(model)
        } else {
          onDone(error_0 || tSync('modelCommand.notFound', { model }), {
            display: 'system',
          })
        }
      } catch (error) {
        onDone(tSync('modelCommand.validateFailed', { error: (error as Error).message }), {
          display: 'system',
        })
      }
    }
    function setModel(modelValue: string | null): void {
      setAppState((prev) => selectSessionModel(prev, modelValue))
      const message = tSync('modelCommand.set', {
        model: chalk.bold(renderModelLabel(modelValue)),
      })
      onDone(message)
    }
    void handleModelChange()
  }, [model, onDone, setAppState])
  return null
}
function ShowModelAndClose(props: { onDone: LocalJSXCommandOnDone }) {
  const { onDone } = props
  const mainLoopModel = useAppState((state) => state.mainLoopModel)
  const mainLoopModelForSession = useAppState((state) => state.mainLoopModelForSession)
  const effortValue = useAppState((state) => state.effortValue)
  const displayModel = renderModelLabel(mainLoopModel)
  const effortInfo = effortValue !== undefined ? ` (effort: ${effortValue})` : ''
  if (mainLoopModelForSession) {
    onDone(
      tSync('modelCommand.currentSessionOverride', {
        model: chalk.bold(renderModelLabel(mainLoopModelForSession)),
        base: displayModel,
        effort: effortInfo,
      }),
    )
  } else {
    onDone(tSync('modelCommand.current', { model: displayModel }) + effortInfo)
  }
  return null
}
export const call: LocalJSXCommandCall = async (onDone, _context, args) => {
  args = args?.trim() || ''
  if (COMMON_INFO_ARGS.includes(args)) {
    logEvent('zy_model_command_inline_help', {
      args: args as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })
    return <ShowModelAndClose onDone={onDone} />
  }
  if (COMMON_HELP_ARGS.includes(args)) {
    onDone(tSync('modelCommand.help'), {
      display: 'system',
    })
    return
  }
  if (args) {
    logEvent('zy_model_command_inline', {
      args: args as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })
    return <SetModelAndClose args={args} onDone={onDone} />
  }
  return <ModelPickerWrapper onDone={onDone} />
}
