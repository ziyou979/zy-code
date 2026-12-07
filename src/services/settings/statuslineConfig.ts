/**
 * 状态栏配置文件加载器。
 *
 * 配置文件路径：~/.zy/statusline.json
 *
 * 独立于 settings.json 的 builtInStatusBar 字段，提供专注的状态栏配置管理。
 * 向后兼容：若 statusline.json 不存在但 settings.json 有 builtInStatusBar 配置，
 * 自动从 settings 迁移并创建 statusline.json。
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod/v4'
import { getZyConfigHomeDir } from '../infra/envUtils.js'
import { safeParseJSON } from '../infra/json.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { logError } from '../infra/log.js'
import { jsonStringify } from '../infra/slowOperations.js'
import {
  STATUSLINE_MODULE_IDS,
  STATUSLINE_PATH_MODES,
  STATUSLINE_STYLES,
  type StatuslineModuleConfig,
  type StatuslineStyle,
} from './statuslineTypes.js'

// ─── Schema ────────────────────────────────────────────────────────

const StatuslineModuleSchema = lazySchema(() =>
  z.object({
    id: z.enum(STATUSLINE_MODULE_IDS),
    visible: z.boolean().optional().default(true),
    icon: z.string().optional(),
    color: z.string().optional(),
    // directory 模块：路径显示方式（'name' | 'full'）。zod 默认 strip 未知键，
    // 新字段必须显式声明，否则保存 statusline.json 时会被丢掉。
    pathMode: z.enum(STATUSLINE_PATH_MODES).optional(),
    // speed 模块：TTFT 前缀符号，'' 表示不显示
    ttftSymbol: z.string().optional(),
  }),
)

const StatuslineConfigSchema = lazySchema(() =>
  z.object({
    enabled: z.boolean().optional().default(true),
    style: z.enum(STATUSLINE_STYLES).optional().default('compact'),
    modules: z.array(StatuslineModuleSchema()).optional(),
  }),
)

export type StatuslineFileConfig = z.infer<ReturnType<typeof StatuslineConfigSchema>>

// ─── Path ──────────────────────────────────────────────────────────

export function getStatuslineConfigPath(): string {
  return join(getZyConfigHomeDir(), 'statusline.json')
}

// ─── Load / Save ───────────────────────────────────────────────────

/**
 * 加载 statusline.json 配置文件。
 * 返回 null 表示文件不存在或解析失败。
 */
export function loadStatuslineConfig(): StatuslineFileConfig | null {
  try {
    const raw = readFileSync(getStatuslineConfigPath(), 'utf-8')
    const parsed = safeParseJSON(raw, false)
    const result = StatuslineConfigSchema().safeParse(parsed)
    return result.success ? result.data : null
  } catch {
    return null
  }
}

/**
 * 保存 statusline 配置到 statusline.json。
 */
export function saveStatuslineConfig(config: StatuslineFileConfig): void {
  const path = getStatuslineConfigPath()
  writeFileSync(path, `${jsonStringify(config, null, 2)}\n`)
}

// ─── 向后兼容 ──────────────────────────────────────────────────────

/**
 * 获取生效的 statusline 配置，含向后兼容迁移。
 *
 * 优先级：
 * 1. statusline.json（如存在且有效）
 * 2. settings.json 的 builtInStatusBar（如 statusline.json 不存在，自动迁移）
 * 3. 默认配置（如两者均不存在）
 */
export function getEffectiveStatuslineConfig(settingsBuiltInStatusBar?: {
  enabled?: boolean
  style?: StatuslineStyle
  modules?: StatuslineModuleConfig[]
}): StatuslineFileConfig {
  // 1. 优先读取 statusline.json
  const fileConfig = loadStatuslineConfig()
  if (fileConfig) {
    return fileConfig
  }

  // 2. 回退到 settings.json 的 builtInStatusBar，并自动迁移
  if (settingsBuiltInStatusBar) {
    const migrated: StatuslineFileConfig = {
      enabled: settingsBuiltInStatusBar.enabled ?? true,
      style: settingsBuiltInStatusBar.style ?? 'compact',
      modules: settingsBuiltInStatusBar.modules,
    }
    try {
      saveStatuslineConfig(migrated)
    } catch (e) {
      logError(e)
    }
    return migrated
  }

  // 3. 使用默认值
  return { enabled: true, style: 'compact' }
}
