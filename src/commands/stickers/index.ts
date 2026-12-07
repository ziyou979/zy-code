import type { Command } from '../index.js'

const stickers = {
  type: 'local',
  name: 'stickers',
  description: 'Order ZY Code stickers',
  supportsNonInteractive: false,
  load: () => import('./stickers.js'),
} satisfies Command

export default stickers
