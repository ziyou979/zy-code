/**
 * effort 测试：effort 档位体系的纯函数部分。
 *
 * 重点关注：
 * - isEffortLevel 类型守卫
 * - parseEffortValue 解析验证
 * - clampEffort 向下/向上搜索逻辑
 * - toPersistableEffort 过滤 orchestrate
 * - isOrchestrateEffort
 * - resolvePickerEffortPersistence 持久化决策
 * - getEffortLevelDescription 每个档位都有描述
 */
import { describe, expect, test } from 'bun:test'
import {
  clampEffort,
  EFFORT_LEVELS,
  type EffortLevel,
  getDefaultThinkingEffortFromLevels,
  getEffortLevelDescription,
  getModelEffortLevels,
  isEffortLevel,
  isOrchestrateEffort,
  type PersistableEffortLevel,
  parseEffortValue,
  resolveAppliedEffort,
  resolveEffortForSupportedLevels,
  resolveInitialEffortSetting,
  resolvePickerEffortPersistence,
  toPersistableEffort,
} from '../../src/services/effort/effort.js'
import { normalizeEffortLevels } from '../../src/services/effort/effortTypes.js'

describe('effort', () => {
  describe('isEffortLevel', () => {
    test('所有有效档位返回 true', () => {
      for (const level of EFFORT_LEVELS) {
        expect(isEffortLevel(level)).toBe(true)
      }
    })

    test('无效值返回 false', () => {
      expect(isEffortLevel('invalid')).toBe(false)
      expect(isEffortLevel('')).toBe(false)
      expect(isEffortLevel('medium')).toBe(false) // 旧值不再支持
    })
  })

  describe('parseEffortValue', () => {
    test('有效值直接返回', () => {
      expect(parseEffortValue('balanced')).toBe('balanced')
      expect(parseEffortValue('quick')).toBe('quick')
      expect(parseEffortValue('orchestrate')).toBe('orchestrate')
    })

    test('大小写不敏感', () => {
      expect(parseEffortValue('BALANCED')).toBe('balanced')
      expect(parseEffortValue('Quick')).toBe('quick')
    })

    test('旧值返回 undefined', () => {
      expect(parseEffortValue('medium')).toBeUndefined()
      expect(parseEffortValue('high')).toBeUndefined()
      expect(parseEffortValue('max')).toBeUndefined()
      expect(parseEffortValue('low')).toBeUndefined()
      expect(parseEffortValue('minimal')).toBeUndefined()
    })

    test('null/undefined/空字符串返回 undefined', () => {
      expect(parseEffortValue(null)).toBeUndefined()
      expect(parseEffortValue(undefined)).toBeUndefined()
      expect(parseEffortValue('')).toBeUndefined()
    })

    test('完全无效值返回 undefined', () => {
      expect(parseEffortValue('garbage')).toBeUndefined()
    })
  })

  describe('clampEffort', () => {
    const allLevels: EffortLevel[] = ['off', 'quick', 'light', 'balanced', 'thorough', 'extreme']

    test('请求的档位在支持列表中直接返回', () => {
      expect(clampEffort('balanced', allLevels)).toBe('balanced')
    })

    test('支持列表为空返回 undefined', () => {
      expect(clampEffort('balanced', [])).toBeUndefined()
    })

    test('请求的档位不在支持列表中向下搜索', () => {
      expect(clampEffort('extreme', ['quick', 'balanced'])).toBe('balanced')
    })

    test('向下搜索无结果则向上搜索', () => {
      expect(clampEffort('off', ['balanced', 'thorough'])).toBe('balanced')
    })

    test('只有一个支持档位', () => {
      expect(clampEffort('extreme', ['balanced'])).toBe('balanced')
    })
  })

  describe('toPersistableEffort', () => {
    test('可持久化档位原样返回', () => {
      const persistable: PersistableEffortLevel[] = [
        'off',
        'on',
        'quick',
        'light',
        'balanced',
        'thorough',
        'extreme',
        'ultra',
      ]
      for (const level of persistable) {
        expect(toPersistableEffort(level)).toBe(level)
      }
    })

    test('orchestrate 不可持久化', () => {
      expect(toPersistableEffort('orchestrate')).toBeUndefined()
    })

    test('undefined 返回 undefined', () => {
      expect(toPersistableEffort(undefined)).toBeUndefined()
    })
  })

  describe('getDefaultThinkingEffortFromLevels', () => {
    test('支持 balanced 时默认开启为 balanced 而不是 off', () => {
      expect(getDefaultThinkingEffortFromLevels(['off', 'balanced', 'extreme'])).toBe('balanced')
    })

    test('仅支持 on 开启档时默认返回 on', () => {
      expect(getDefaultThinkingEffortFromLevels(['off', 'on'])).toBe('on')
    })

    test('没有推荐档位时选择第一个非关闭档', () => {
      expect(getDefaultThinkingEffortFromLevels(['off', 'thorough'])).toBe('thorough')
    })

    test('只有 off 时返回 off', () => {
      expect(getDefaultThinkingEffortFromLevels(['off'])).toBe('off')
    })
  })

  describe('resolveInitialEffortSetting', () => {
    test('CLI 显式 off 会被尊重', () => {
      expect(resolveInitialEffortSetting('off')).toBe('off')
    })

    test('CLI 显式档位优先于 settings', () => {
      expect(resolveInitialEffortSetting('balanced')).toBe('balanced')
    })
  })

  describe('isOrchestrateEffort', () => {
    test('orchestrate → true', () => {
      expect(isOrchestrateEffort('orchestrate')).toBe(true)
    })

    test('其他值 → false', () => {
      expect(isOrchestrateEffort('extreme')).toBe(false)
      expect(isOrchestrateEffort(undefined)).toBe(false)
    })
  })

  describe('resolvePickerEffortPersistence', () => {
    test('与模型默认相同且无显式切换 → undefined（不持久化）', () => {
      expect(
        resolvePickerEffortPersistence('balanced', 'balanced', undefined, false),
      ).toBeUndefined()
    })

    test('与模型默认不同 → 持久化', () => {
      expect(resolvePickerEffortPersistence('thorough', 'balanced', undefined, false)).toBe(
        'thorough',
      )
    })

    test('有先前持久化值 → 持久化', () => {
      expect(resolvePickerEffortPersistence('balanced', 'balanced', 'thorough', false)).toBe(
        'balanced',
      )
    })

    test('picker 中发生过切换 → 持久化', () => {
      expect(resolvePickerEffortPersistence('balanced', 'balanced', undefined, true)).toBe(
        'balanced',
      )
    })
  })

  describe('resolveEffortForSupportedLevels', () => {
    test('隐藏 on 后，旧设置映射到等价强度而非最低档', () => {
      expect(
        resolveEffortForSupportedLevels(
          ['quick', 'light', 'balanced', 'thorough', 'extreme'],
          'on',
          'balanced',
          {
            on: 'max',
            quick: 'low',
            light: 'medium',
            balanced: 'high',
            thorough: 'xhigh',
            extreme: 'max',
          },
        ),
      ).toBe('extreme')
    })

    test('切到不支持旧档位的模型时夹取到可用档位', () => {
      expect(resolveEffortForSupportedLevels(['off', 'balanced'], 'extreme', 'balanced')).toBe(
        'balanced',
      )
    })

    test('旧 on 缺少等价映射时保持思考开启，优先使用模型的有效默认档', () => {
      const levels = normalizeEffortLevels(['off', 'on', 'light', 'balanced', 'thorough'])
      expect(resolveEffortForSupportedLevels(levels, 'on', 'balanced', { light: 'low' })).toBe(
        'balanced',
      )
      expect(resolveEffortForSupportedLevels(levels, 'on', 'off', { on: 'unknown' })).toBe(
        'balanced',
      )
      expect(resolveEffortForSupportedLevels(['off', 'on'], 'on', 'off')).toBe('on')
      expect(resolveEffortForSupportedLevels(['off'], 'on', 'off')).toBe('off')
    })

    test('没有显式档位时使用当前模型默认档位', () => {
      expect(resolveEffortForSupportedLevels(['off', 'balanced'], undefined, 'balanced')).toBe(
        'balanced',
      )
    })

    test('模型不支持 effort 时返回 undefined', () => {
      expect(resolveEffortForSupportedLevels([], 'extreme', 'balanced')).toBeUndefined()
    })
  })

  describe('getEffortLevelDescription', () => {
    test('每个档位都有非空描述', () => {
      for (const level of EFFORT_LEVELS) {
        const desc = getEffortLevelDescription(level)
        expect(typeof desc).toBe('string')
        expect(desc.length).toBeGreaterThan(0)
      }
    })
  })

  describe('normalizeEffortLevels & ZY_CODE_ALWAYS_ENABLE_EFFORT', () => {
    test('有具体思考档位时剔除泛化开关 on，仅纯开关模式保留 on', () => {
      expect(normalizeEffortLevels(['on', 'light', 'balanced', 'thorough'])).toEqual([
        'light',
        'balanced',
        'thorough',
      ])
      expect(normalizeEffortLevels(['off', 'on', 'balanced', 'on'])).toEqual(['off', 'balanced'])
      expect(normalizeEffortLevels(['off', 'on', 'on'])).toEqual(['off', 'on'])
    })

    test('ZY_CODE_ALWAYS_ENABLE_EFFORT 开启时不混入 on', () => {
      const prev = process.env.ZY_CODE_ALWAYS_ENABLE_EFFORT
      const prevEffort = process.env.ZY_CODE_EFFORT_LEVEL
      process.env.ZY_CODE_ALWAYS_ENABLE_EFFORT = '1'
      try {
        const levels = getModelEffortLevels('unknown-always-effort-model')
        expect(levels).toEqual([
          'off',
          'quick',
          'light',
          'balanced',
          'thorough',
          'extreme',
          'ultra',
        ])
        expect(levels).not.toContain('on')
        process.env.ZY_CODE_EFFORT_LEVEL = 'on'
        expect(resolveAppliedEffort('unknown-always-effort-model', 'off')).toBe('balanced')
      } finally {
        if (prevEffort === undefined) {
          delete process.env.ZY_CODE_EFFORT_LEVEL
        } else {
          process.env.ZY_CODE_EFFORT_LEVEL = prevEffort
        }
        if (prev === undefined) {
          delete process.env.ZY_CODE_ALWAYS_ENABLE_EFFORT
        } else {
          process.env.ZY_CODE_ALWAYS_ENABLE_EFFORT = prev
        }
      }
    })
  })
})
