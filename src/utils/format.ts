// 纯展示格式化函数 — 叶节点安全（不依赖 Ink）。宽度感知的截断逻辑位于 ./truncate.ts。

import { getLocale, getTimeZone, startOfDay } from './intl.js'

/**
 * 将字节数格式化为人类可读的字符串（KB、MB、GB）。
 * @example formatFileSize(1536) → "1.5KB"
 */
export function formatFileSize(sizeInBytes: number): string {
  const kb = sizeInBytes / 1024
  if (kb < 1) {
    return `${sizeInBytes} bytes`
  }
  if (kb < 1024) {
    return `${kb.toFixed(1).replace(/\.0$/, '')}KB`
  }
  const mb = kb / 1024
  if (mb < 1024) {
    return `${mb.toFixed(1).replace(/\.0$/, '')}MB`
  }
  const gb = mb / 1024
  return `${gb.toFixed(1).replace(/\.0$/, '')}GB`
}

/**
 * 将毫秒数格式化为带 1 位小数的秒数（例如 `1234` → `"1.2s"`）。
 * 与 formatDuration 不同，始终保留小数 — 适用于亚分钟级计时场景，
 * 其中小数秒有实际意义（TTFT、hook 耗时等）。
 */
export function formatSecondsShort(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`
}

/**
 * 将毫秒数格式化为人类可读的时长字符串。
 * 英文风格："1m 8s"、"48s"
 */
export function formatDuration(
  ms: number,
  options?: { hideTrailingZeros?: boolean; mostSignificantOnly?: boolean },
): string {
  if (ms < 60000) {
    // 特殊情况：值为 0
    if (ms === 0) {
      return '0s'
    }
    // 时长 < 1s 时，显示 1 位小数（例如 0.5s）
    if (ms < 1) {
      const s = (ms / 1000).toFixed(1)
      return `${s}s`
    }
    const s = Math.floor(ms / 1000).toString()
    return `${s}s`
  }

  let days = Math.floor(ms / 86400000)
  let hours = Math.floor((ms % 86400000) / 3600000)
  let minutes = Math.floor((ms % 3600000) / 60000)
  let seconds = Math.round((ms % 60000) / 1000)

  // 处理四舍五入进位（例如 59.5s 进位为 60s）
  if (seconds === 60) {
    seconds = 0
    minutes++
  }
  if (minutes === 60) {
    minutes = 0
    hours++
  }
  if (hours === 24) {
    hours = 0
    days++
  }

  const hide = options?.hideTrailingZeros

  if (options?.mostSignificantOnly) {
    if (days > 0) {
      return `${days}d`
    }
    if (hours > 0) {
      return `${hours}h`
    }
    if (minutes > 0) {
      return `${minutes}m`
    }
    return `${seconds}s`
  }

  if (days > 0) {
    if (hide && hours === 0 && minutes === 0) {
      return `${days}d`
    }
    if (hide && minutes === 0) {
      return `${days}d ${hours}h`
    }
    return `${days}d ${hours}h ${minutes}m`
  }
  if (hours > 0) {
    if (hide && minutes === 0 && seconds === 0) {
      return `${hours}h`
    }
    if (hide && seconds === 0) {
      return `${hours}h ${minutes}m`
    }
    return `${hours}h ${minutes}m ${seconds}s`
  }
  if (minutes > 0) {
    if (hide && seconds === 0) {
      return `${minutes}m`
    }
    return `${minutes}m ${seconds}s`
  }
  return `${seconds}s`
}

/**
 * 将毫秒数格式化为人类可读的中文风格时长字符串。
 * 中文风格："1分8秒"、"48秒"
 */
export function formatDurationZh(
  ms: number,
  options?: { hideTrailingZeros?: boolean; mostSignificantOnly?: boolean },
): string {
  if (ms < 60000) {
    if (ms === 0) {
      return '0 秒'
    }
    if (ms < 1) {
      const s = (ms / 1000).toFixed(1)
      return `${s} 秒`
    }
    const s = Math.floor(ms / 1000).toString()
    return `${s} 秒`
  }

  let days = Math.floor(ms / 86400000)
  let hours = Math.floor((ms % 86400000) / 3600000)
  let minutes = Math.floor((ms % 3600000) / 60000)
  let seconds = Math.round((ms % 60000) / 1000)

  if (seconds === 60) {
    seconds = 0
    minutes++
  }
  if (minutes === 60) {
    minutes = 0
    hours++
  }
  if (hours === 24) {
    hours = 0
    days++
  }

  const hide = options?.hideTrailingZeros

  if (options?.mostSignificantOnly) {
    if (days > 0) {
      return `${days} 天`
    }
    if (hours > 0) {
      return `${hours} 小时`
    }
    if (minutes > 0) {
      return `${minutes} 分`
    }
    return `${seconds} 秒`
  }

  if (days > 0) {
    if (hide && hours === 0 && minutes === 0) {
      return `${days} 天`
    }
    if (hide && minutes === 0) {
      return `${days} 天 ${hours} 小时`
    }
    return `${days} 天 ${hours} 小时 ${minutes} 分`
  }
  if (hours > 0) {
    if (hide && minutes === 0 && seconds === 0) {
      return `${hours} 小时`
    }
    if (hide && seconds === 0) {
      return `${hours} 小时 ${minutes} 分`
    }
    return `${hours} 小时 ${minutes} 分 ${seconds} 秒`
  }
  if (minutes > 0) {
    if (hide && seconds === 0) {
      return `${minutes} 分钟`
    }
    return `${minutes} 分 ${seconds} 秒`
  }
  return `${seconds} 秒`
}

// `new Intl.NumberFormat` 开销较大，因此缓存格式化器以复用
let numberFormatterForConsistentDecimals: Intl.NumberFormat | null = null
let numberFormatterForInconsistentDecimals: Intl.NumberFormat | null = null
const getNumberFormatter = (useConsistentDecimals: boolean): Intl.NumberFormat => {
  if (useConsistentDecimals) {
    if (!numberFormatterForConsistentDecimals) {
      numberFormatterForConsistentDecimals = new Intl.NumberFormat('en-US', {
        notation: 'compact',
        maximumFractionDigits: 1,
        minimumFractionDigits: 1,
      })
    }
    return numberFormatterForConsistentDecimals
  } else {
    if (!numberFormatterForInconsistentDecimals) {
      numberFormatterForInconsistentDecimals = new Intl.NumberFormat('en-US', {
        notation: 'compact',
        maximumFractionDigits: 1,
        minimumFractionDigits: 0,
      })
    }
    return numberFormatterForInconsistentDecimals
  }
}

export function formatNumber(number: number): string {
  // 仅对将以紧凑记数法显示的数字使用 minimumFractionDigits
  const shouldUseConsistentDecimals = number >= 1000

  return getNumberFormatter(shouldUseConsistentDecimals)
    .format(number) // 例如 "1321" => "1.3K", "900" => "900"
    .toLowerCase() // 例如 "1.3K" => "1.3k", "1.0K" => "1.0k"
}

export function formatTokens(count: number): string {
  return formatNumber(count).replace('.0', '')
}

/**
 * 口语化等待时长（对齐 CC 2.1.207 blocked peek：`waiting 3m`）。
 * 使用固定英文窄格式（与 formatDuration narrow 一致），避免 UI 行宽抖动。
 * @param sinceMs 等待开始的 epoch ms
 * @param nowMs 当前时间
 */
export function formatWaitingDuration(sinceMs: number, nowMs: number = Date.now()): string {
  const sec = Math.max(0, Math.floor((nowMs - sinceMs) / 1000))
  if (sec < 60) {
    return `waiting ${sec}s`
  }
  const min = Math.floor(sec / 60)
  if (min < 60) {
    return `waiting ${min}m`
  }
  const hr = Math.floor(min / 60)
  if (hr < 48) {
    return `waiting ${hr}h`
  }
  const day = Math.floor(hr / 24)
  return `waiting ${day}d`
}

export function formatResetTime(
  timestampInSeconds: number | undefined,
  showTimezone: boolean = false,
  showTime: boolean = true,
): string | undefined {
  if (!timestampInSeconds) {
    return undefined
  }

  const date = new Date(timestampInSeconds * 1000)
  const now = new Date()
  const minutes = date.getMinutes()

  // 计算距离重置还有多少小时
  const hoursUntilReset = (date.getTime() - now.getTime()) / (1000 * 60 * 60)

  // 如果重置时间超过 24 小时，同时显示日期
  if (hoursUntilReset > 24) {
    // 对超过一天的重置时间，显示日期和时间
    const dateOptions: Intl.DateTimeFormatOptions = {
      month: 'short',
      day: 'numeric',
      hour: showTime ? 'numeric' : undefined,
      minute: !showTime || minutes === 0 ? undefined : '2-digit',
      hour12: showTime ? true : undefined,
    }

    // 如果不是当前年份，添加年份显示
    if (date.getFullYear() !== now.getFullYear()) {
      dateOptions.year = 'numeric'
    }

    const dateString = date.toLocaleString('en-US', dateOptions)

    // 移除 AM/PM 前的空格并转为小写
    return (
      dateString.replace(/ ([AP]M)/i, (_match, ampm) => ampm.toLowerCase()) +
      (showTimezone ? ` (${getTimeZone()})` : '')
    )
  }

  // 24 小时内的重置，仅显示时间（保持已有行为）
  const timeString = date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: minutes === 0 ? undefined : '2-digit',
    hour12: true,
  })

  // 移除 AM/PM 前的空格并转为小写，然后添加时区
  return (
    timeString.replace(/ ([AP]M)/i, (_match, ampm) => ampm.toLowerCase()) +
    (showTimezone ? ` (${getTimeZone()})` : '')
  )
}

export function formatResetText(
  resetsAt: string,
  showTimezone: boolean = false,
  showTime: boolean = true,
): string {
  const dt = new Date(resetsAt)
  return `${formatResetTime(Math.floor(dt.getTime() / 1000), showTimezone, showTime)}`
}

/**
 * 智能时间戳：同一天显示时间，6天内显示星期+时间，更早显示完整日期。
 */
export function formatBriefTimestamp(isoString: string, now: Date = new Date()): string {
  const d = new Date(isoString)
  if (Number.isNaN(d.getTime())) {
    return ''
  }

  const locale = getLocale()
  const dayDiff = startOfDay(now) - startOfDay(d)
  const daysAgo = Math.round(dayDiff / 86_400_000)

  if (daysAgo === 0) {
    return d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
  }

  if (daysAgo > 0 && daysAgo < 7) {
    return d.toLocaleString(locale, { weekday: 'long', hour: 'numeric', minute: '2-digit' })
  }

  return d.toLocaleString(locale, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

/** 短日期：按 locale 显示为 "Jan 5" 或 "1月5日"。 */
export function formatShortDate(date: Date, locale?: string): string {
  const resolvedLocale = locale ?? getLocale() ?? 'en-US'
  return date.toLocaleDateString(resolvedLocale, { month: 'short', day: 'numeric' })
}

/** 短时间：按 locale 显示为 "3:45 PM" 或 "15:45"。 */
export function formatTimeShort(date: Date, locale?: string): string {
  const resolvedLocale = locale ?? getLocale() ?? 'en-US'
  return date.toLocaleTimeString(resolvedLocale, { hour: 'numeric', minute: '2-digit' })
}

/** 短日期+时间：按 locale 显示为 "Jan 5, 3:45 PM" 或 "1月5日 15:45"。 */
export function formatDateTimeShort(date: Date, locale?: string): string {
  const resolvedLocale = locale ?? getLocale() ?? 'en-US'
  return date.toLocaleString(resolvedLocale, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

/** 月份+年份：按 locale 显示为 "January 2026" 或 "2026年1月"。 */
export function formatMonthYear(date: Date, locale?: string): string {
  const resolvedLocale = locale ?? getLocale() ?? 'en-US'
  return date.toLocaleDateString(resolvedLocale, { year: 'numeric', month: 'long' })
}

/** 星期名称：按 locale 显示为 "Monday" 或 "星期一"。 */
export function formatWeekday(date: Date, locale?: string): string {
  const resolvedLocale = locale ?? getLocale() ?? 'en-US'
  return date.toLocaleDateString(resolvedLocale, { weekday: 'long' })
}
