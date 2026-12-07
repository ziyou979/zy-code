import { createElement, type ReactNode } from 'react'
import { ThemeProvider } from '../components/design-system/ThemeProvider.js'
import inkRender, {
  type Instance,
  createRoot as inkCreateRoot,
  type RenderOptions,
  type Root,
} from './root.js'

export type { Instance, RenderOptions, Root }

// 用 ThemeProvider 包裹所有 CC render 调用，使 ThemedBox/ThemedText 正常工作，
// 无需每个调用点自行挂载。Ink 本身不感知主题。
function withTheme(node: ReactNode): ReactNode {
  return createElement(ThemeProvider, null, node)
}

export async function render(
  node: ReactNode,
  options?: NodeJS.WriteStream | RenderOptions,
): Promise<Instance> {
  return inkRender(withTheme(node), options)
}

export async function createRoot(options?: RenderOptions): Promise<Root> {
  const root = await inkCreateRoot(options)
  return {
    ...root,
    render: (node) => root.render(withTheme(node)),
  }
}

export { color } from '../components/design-system/color.js'
export type { Props as BoxProps } from '../components/design-system/ThemedBox.js'
export { default as Box } from '../components/design-system/ThemedBox.js'
export type { Props as TextProps } from '../components/design-system/ThemedText.js'
export { default as Text } from '../components/design-system/ThemedText.js'
export {
  ThemeProvider,
  usePreviewTheme,
  useTheme,
  useThemeSetting,
} from '../components/design-system/ThemeProvider.js'
export { Ansi } from './Ansi.js'
export type { Props as AppProps } from './components/AppContext.js'
export type { Props as BaseBoxProps } from './components/Box.js'
export { default as BaseBox } from './components/Box.js'
export type {
  ButtonState,
  Props as ButtonProps,
} from './components/Button.js'
export { default as Button } from './components/Button.js'
export type { Props as LinkProps } from './components/Link.js'
export { default as Link } from './components/Link.js'
export type { Props as NewlineProps } from './components/Newline.js'
export { default as Newline } from './components/Newline.js'
export { NoSelect } from './components/NoSelect.js'
export { RawAnsi } from './components/RawAnsi.js'
export { default as Spacer } from './components/Spacer.js'
export type { Props as StdinProps } from './components/StdinContext.js'
export type { Props as BaseTextProps } from './components/Text.js'
export { default as BaseText } from './components/Text.js'
export type { DOMElement } from './dom.js'
export { ClickEvent } from './events/clickEvent.js'
export { EventEmitter } from './events/emitter.js'
export { Event } from './events/event.js'
export type { Key } from './events/inputEvent.js'
export { InputEvent } from './events/inputEvent.js'
export type { TerminalFocusEventType } from './events/terminalFocusEvent.js'
export { TerminalFocusEvent } from './events/terminalFocusEvent.js'
export { FocusManager } from './focus.js'
export type { FlickerReason } from './frame.js'
export { useAnimationFrame } from './hooks/useAnimationFrame.js'
export { default as useApp } from './hooks/useApp.js'
export { default as useInput } from './hooks/useInput.js'
export { useAnimationTimer, useInterval } from './hooks/useInterval.js'
export { useSelection } from './hooks/useSelection.js'
export { default as useStdin } from './hooks/useStdin.js'
export { useTabStatus } from './hooks/useTabStatus.js'
export { useTerminalFocus } from './hooks/useTerminalFocus.js'
export { useTerminalTitle } from './hooks/useTerminalTitle.js'
export { useTerminalViewport } from './hooks/useTerminalViewport.js'
export { default as measureElement } from './measureElement.js'
export { supportsTabStatus } from './termio/osc.js'
export { default as wrapText } from './wrapText.js'
