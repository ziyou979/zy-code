import { getIsNonInteractiveSession } from '../../bootstrap/runtime/runtimeContext.js'
import type { Command } from '../index.js'

const command: Command = {
  name: 'chrome',
  description: 'Claude in Chrome (Beta) settings',
  availability: ['zy-ai'],
  isEnabled: () => !getIsNonInteractiveSession(),
  type: 'local-jsx',
  load: () => import('./chrome.js'),
}

export default command
