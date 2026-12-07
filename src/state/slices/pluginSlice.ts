import type { AppState } from '../AppStateStore.js'

export type PluginSlice = Pick<AppState, 'plugins' | 'lspRecommendation'>

export function createPluginSlice(): PluginSlice {
  return {
    lspRecommendation: {},
    plugins: {
      enabled: [],
      disabled: [],
      commands: [],
      errors: [],
      installationStatus: { marketplaces: [], plugins: [] },
      needsRefresh: false,
    },
  }
}

export function markPluginStateForRefresh(state: AppState): AppState {
  return {
    ...state,
    plugins: { ...state.plugins, needsRefresh: true },
  }
}
