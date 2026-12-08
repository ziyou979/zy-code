import { useEffect, useRef } from 'react'
import { tSync } from '../../i18n/index.js'
import { useNotifications } from '../../context/notifications.js'
import { Text } from '../../ink/index.js'
import type { MCPServerConnection } from '../../services/mcp/types.js'
import { getGlobalConfig, saveGlobalConfig } from '../../services/config/config.js'
import { isJetBrainsIde, isSupportedTerminal } from '../../services/ide/ideCatalog.js'
import { detectIDEs, type IDEExtensionInstallationStatus } from '../../services/ide/ide.js'
import { useIdeConnectionStatus } from '../useIdeConnectionStatus.js'
import type { IDESelection } from '../useIdeSelection.js'

const MAX_IDE_HINT_SHOW_COUNT = 5
type Props = {
  ideInstallationStatus: IDEExtensionInstallationStatus | null
  ideSelection: IDESelection | undefined
  mcpClients: MCPServerConnection[]
}
export function useIDEStatusIndicator({ ideSelection, mcpClients, ideInstallationStatus }: Props) {
  const { addNotification, removeNotification } = useNotifications()
  const { status: ideStatus, ideName } = useIdeConnectionStatus(mcpClients)
  const hasShownHintRef = useRef(false)
  const isJetBrains = ideInstallationStatus ? isJetBrainsIde(ideInstallationStatus?.ideType) : false
  const showIDEInstallErrorOrJetBrainsInfo = ideInstallationStatus?.error || isJetBrains
  const shouldShowIdeSelection =
    ideStatus === 'connected' &&
    (ideSelection?.filePath || (ideSelection?.text && ideSelection.lineCount > 0))
  const shouldShowConnected = ideStatus === 'connected' && !shouldShowIdeSelection
  const showIDEInstallError =
    showIDEInstallErrorOrJetBrainsInfo &&
    !isJetBrains &&
    !shouldShowConnected &&
    !shouldShowIdeSelection
  const showJetBrainsInfo =
    showIDEInstallErrorOrJetBrainsInfo &&
    isJetBrains &&
    !shouldShowConnected &&
    !shouldShowIdeSelection
  useEffect(() => {
    if (isSupportedTerminal() || ideStatus !== null || showJetBrainsInfo) {
      removeNotification('ide-status-hint')
      return
    }
    if (
      hasShownHintRef.current ||
      (getGlobalConfig().ideHintShownCount ?? 0) >= MAX_IDE_HINT_SHOW_COUNT
    ) {
      return
    }
    const timeoutId = setTimeout(
      (hasShownHintRefParam, addNotificationParam) => {
        detectIDEs(true).then((infos) => {
          const detectedIdeName = infos[0]?.name
          if (detectedIdeName && !hasShownHintRefParam.current) {
            hasShownHintRefParam.current = true
            saveGlobalConfig((current) => ({
              ...current,
              ideHintShownCount: (current.ideHintShownCount ?? 0) + 1,
            }))
            addNotificationParam({
              key: 'ide-status-hint',
              jsx: (
                <Text dimColor={true}>
                  /ide for <Text color="ide">{detectedIdeName}</Text>
                </Text>
              ),
              priority: 'low',
            })
          }
        })
      },
      3000,
      hasShownHintRef,
      addNotification,
    )
    return () => clearTimeout(timeoutId)
  }, [addNotification, removeNotification, ideStatus, showJetBrainsInfo])
  useEffect(() => {
    if (showIDEInstallError || showJetBrainsInfo || ideStatus !== 'disconnected' || !ideName) {
      removeNotification('ide-status-disconnected')
      return
    }
    addNotification({
      key: 'ide-status-disconnected',
      text: `${ideName} disconnected`,
      color: 'error',
      priority: 'medium',
    })
  }, [
    addNotification,
    removeNotification,
    ideStatus,
    ideName,
    showIDEInstallError,
    showJetBrainsInfo,
  ])
  useEffect(() => {
    if (!showJetBrainsInfo) {
      removeNotification('ide-status-jetbrains-disconnected')
      return
    }
    addNotification({
      key: 'ide-status-jetbrains-disconnected',
      text: tSync('notif.idePluginNotConnected'),
      priority: 'medium',
    })
  }, [addNotification, removeNotification, showJetBrainsInfo])
  useEffect(() => {
    if (!showIDEInstallError) {
      removeNotification('ide-status-install-error')
      return
    }
    addNotification({
      key: 'ide-status-install-error',
      text: tSync('notif.ideExtensionInstallFailed'),
      color: 'error',
      priority: 'medium',
    })
  }, [addNotification, removeNotification, showIDEInstallError])
}
