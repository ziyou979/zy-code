import { formatDuration, formatDurationZh, formatFileSize } from '../utils/format.js'
import { getRelativeTimeFormat } from '../utils/intl.js'
import { getUiLanguage } from './index.js'

/**
 * 根据当前 UI 语言返回对应的时长格式化函数。
 * 集中管理语言到格式化器的映射，后续新增语言只需在此扩展。
 */
export function getLocalizedDurationFormatter(): typeof formatDuration {
  switch (getUiLanguage()) {
    case 'zh-CN':
      return formatDurationZh
    default:
      return formatDuration
  }
}

type RelativeTimeStyle = 'long' | 'short' | 'narrow'

type RelativeTimeOptions = {
  style?: RelativeTimeStyle
  numeric?: 'always' | 'auto'
}

export function formatRelativeTime(
  date: Date,
  options: RelativeTimeOptions & { now?: Date } = {},
): string {
  const { style = 'narrow', numeric = 'always', now = new Date() } = options
  const diffInMs = date.getTime() - now.getTime()
  // 使用 Math.trunc 对正值和负值均向零截断
  const diffInSeconds = Math.trunc(diffInMs / 1000)

  // 按 UI 语言选择 Intl locale；英文保持下方自定义窄格式（紧凑，避免行宽变化）
  const locale = getUiLanguage() === 'zh-CN' ? 'zh-CN' : 'en'

  // 定义带自定义短单位的时间区间
  const intervals = [
    { unit: 'year', seconds: 31536000, shortUnit: 'y' },
    { unit: 'month', seconds: 2592000, shortUnit: 'mo' },
    { unit: 'week', seconds: 604800, shortUnit: 'w' },
    { unit: 'day', seconds: 86400, shortUnit: 'd' },
    { unit: 'hour', seconds: 3600, shortUnit: 'h' },
    { unit: 'minute', seconds: 60, shortUnit: 'm' },
    { unit: 'second', seconds: 1, shortUnit: 's' },
  ] as const

  // 查找合适的时间单位
  for (const { unit, seconds: intervalSeconds, shortUnit } of intervals) {
    if (Math.abs(diffInSeconds) >= intervalSeconds) {
      const value = Math.trunc(diffInSeconds / intervalSeconds)
      // 对 narrow 风格使用自定义格式；非英文（如中文 "18分钟前"）交给 Intl 本地化
      if (style === 'narrow') {
        if (locale !== 'en') {
          return getRelativeTimeFormat('narrow', numeric, locale).format(value, unit)
        }
        return diffInSeconds < 0 ? `${Math.abs(value)}${shortUnit} ago` : `in ${value}${shortUnit}`
      }
      // 对天及更长的单位，无论 style 参数如何都使用 long 风格
      return getRelativeTimeFormat('long', numeric, locale).format(value, unit)
    }
  }

  // 不足 1 秒的情况（zh-CN 的 Intl 对 0 秒会输出 "0秒后"，方向与过去时刻不符，故手写）
  if (style === 'narrow') {
    if (locale !== 'en') {
      return diffInSeconds <= 0 ? '0秒前' : '0秒后'
    }
    return diffInSeconds <= 0 ? '0s ago' : 'in 0s'
  }
  return getRelativeTimeFormat(style, numeric, locale).format(0, 'second')
}

export function formatRelativeTimeAgo(
  date: Date,
  options: RelativeTimeOptions & { now?: Date } = {},
): string {
  const { now = new Date(), ...restOptions } = options
  if (date > now) {
    // 对未来日期，直接返回相对时间（不带 "ago"）
    return formatRelativeTime(date, { ...restOptions, now })
  }

  // 对过去日期，强制 numeric: 'always' 以确保输出 "X units ago" 格式
  return formatRelativeTime(date, { ...restOptions, numeric: 'always', now })
}

/**
 * 格式化日志元数据用于展示（时间、大小或消息数、分支、标签、PR）
 */
export function formatLogMetadata(log: {
  modified: Date
  messageCount: number
  fileSize?: number
  gitBranch?: string
  tag?: string
  agentSetting?: string
  prNumber?: number
  prRepository?: string
}): string {
  const sizeOrCount =
    log.fileSize !== undefined ? formatFileSize(log.fileSize) : `${log.messageCount} messages`
  const parts = [
    formatRelativeTimeAgo(log.modified, { style: 'short' }),
    ...(log.gitBranch ? [log.gitBranch] : []),
    sizeOrCount,
  ]
  if (log.tag) {
    parts.push(`#${log.tag}`)
  }
  if (log.agentSetting) {
    parts.push(`@${log.agentSetting}`)
  }
  if (log.prNumber) {
    parts.push(log.prRepository ? `${log.prRepository}#${log.prNumber}` : `#${log.prNumber}`)
  }
  return parts.join(' · ')
}
