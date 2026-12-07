import type { ThemeName } from '../../services/environment/theme.js'
import type { FileStateCache } from '../../services/file-persistence/fileStateCache.js'

export type TipContext = {
  theme: ThemeName
  readFileState?: FileStateCache
  bashTools?: ReadonlySet<string>
}

export type Tip = {
  id: string
  content: (context: TipContext) => Promise<string>
  cooldownSessions: number
  isRelevant: (context?: TipContext) => Promise<boolean>
}
