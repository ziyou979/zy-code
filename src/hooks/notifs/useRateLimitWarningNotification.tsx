import { useEffect, useRef, useState } from 'react'
import { useNotifications } from '../../context/notifications.js'
import { Text } from '../../ink/index.js'
import { getRateLimitWarning, getUsingOverageText } from '../../services/zyAiLimits.js'
import { useZyAiLimits } from '../../services/zyAiLimitsHook.js'
import { hasZyAiBillingAccess } from '../../services/billing/billing.js'
export function useRateLimitWarningNotification(model: string) {
  const { addNotification } = useNotifications()
  const zyAiLimits = useZyAiLimits()
  const rateLimitWarning = getRateLimitWarning(zyAiLimits, model)
  const usingOverageText = getUsingOverageText(zyAiLimits)
  const shownWarningRef = useRef<string | null>(null)
  const hasBillingAccess = hasZyAiBillingAccess()
  const isTeamOrEnterprise = false
  const [hasShownOverageNotification, setHasShownOverageNotification] = useState(false)
  useEffect(() => {
    if (
      zyAiLimits.isUsingOverage &&
      !hasShownOverageNotification &&
      (!isTeamOrEnterprise || hasBillingAccess)
    ) {
      addNotification({
        key: 'limit-reached',
        text: usingOverageText,
        priority: 'immediate',
      })
      setHasShownOverageNotification(true)
    } else {
      if (!zyAiLimits.isUsingOverage && hasShownOverageNotification) {
        setHasShownOverageNotification(false)
      }
    }
  }, [
    zyAiLimits.isUsingOverage,
    usingOverageText,
    hasShownOverageNotification,
    addNotification,
    hasBillingAccess,
  ])
  useEffect(() => {
    if (rateLimitWarning && rateLimitWarning !== shownWarningRef.current) {
      shownWarningRef.current = rateLimitWarning
      addNotification({
        key: 'rate-limit-warning',
        jsx: (
          <Text>
            <Text color="warning">{rateLimitWarning}</Text>
          </Text>
        ),
        priority: 'high',
      })
    }
  }, [rateLimitWarning, addNotification])
}
