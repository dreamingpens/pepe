/// <reference types="vite/client" />

type ReaderCommand =
  | 'new-chat'
  | 'find-paper'
  | 'toggle-chat'
  | 'toggle-paper'
  | 'toggle-focus'
  | 'open-paper'
  | 'go-home'
  | 'go-back'
  | 'go-forward'
  | 'close-tab'
  | 'next-tab'
  | 'previous-tab'
  | 'zoom-in'
  | 'zoom-out'
  | 'reset-zoom'

interface Window {
  pepe?: {
    platform: string
    invoke: <T = unknown>(method: string, data?: unknown) => Promise<T>
    openFile: (file: File) => Promise<import('./types').PaperRecord>
    onEvent: (callback: (event: import('./types').ReaderEvent) => void) => () => void
    onCommand: (callback: (command: ReaderCommand) => void) => () => void
  }
}
