import type { Command } from '../index.js'

const memory: Command = {
  type: 'local-jsx',
  name: 'memory',
  description: 'Edit Zy memory files',
  load: () => import('./memory.js'),
}

export default memory
