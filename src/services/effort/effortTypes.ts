export const PERSISTABLE_EFFORT_LEVELS = [
  'off',
  'on',
  'quick',
  'light',
  'balanced',
  'thorough',
  'extreme',
  'ultra',
] as const

export type PersistableEffortLevel = (typeof PERSISTABLE_EFFORT_LEVELS)[number]
export type EffortLevel = PersistableEffortLevel | 'orchestrate'

/** 明确表达思考强度的档位；与纯开关 'on' 互斥。 */
export const EXPLICIT_THINKING_EFFORT_LEVELS = [
  'quick',
  'light',
  'balanced',
  'thorough',
  'extreme',
  'ultra',
] as const

const EXPLICIT_THINKING_SET = new Set<EffortLevel>(EXPLICIT_THINKING_EFFORT_LEVELS)

/** 判断档位列表中是否包含任意具体思考强度档位。 */
export function hasExplicitThinkingEffortLevel(levels: readonly EffortLevel[]): boolean {
  return levels.some((level) => EXPLICIT_THINKING_SET.has(level))
}

/**
 * 对档位列表做保序去重，并保证互斥规则：
 * 一旦存在具体思考强度档位（quick/light/balanced/thorough/extreme/ultra），自动剔除泛化开关 'on'。
 */
export function normalizeEffortLevels<T extends EffortLevel>(levels: readonly T[]): T[] {
  const deduped: T[] = []
  for (const level of levels) {
    if (!deduped.includes(level)) {
      deduped.push(level)
    }
  }
  return hasExplicitThinkingEffortLevel(deduped)
    ? deduped.filter((level) => level !== 'on')
    : deduped
}
