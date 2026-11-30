const { app, BrowserWindow, Menu, protocol, net, ipcMain, dialog, shell } = require('electron')
const { join, resolve, sep } = require('node:path')
const { pathToFileURL } = require('node:url')

app.setName('Pepe')
app.setPath('userData', process.env.PEPE_DATA_DIR || join(app.getPath('appData'), 'Pepe'))
let services
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'pepe',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
])

function send(command) {
  BrowserWindow.getFocusedWindow()?.webContents.send('reader:command', command)
}

function createWindow() {
  const window = new BrowserWindow({
    title: 'Pepe',
    width: 1440,
    height: 960,
    minWidth: 560,
    minHeight: 480,
    backgroundColor: '#f3f2ef',
    frame: false,
    titleBarStyle: 'hidden',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  if (process.platform === 'darwin') window.setWindowButtonVisibility(false)
  // Logi Options+ delivers its macOS Back/Forward actions as native window swipes.
  window.on('swipe', (_event, direction) => {
    if (direction === 'left') window.webContents.send('reader:command', 'go-back')
    if (direction === 'right') window.webContents.send('reader:command', 'go-forward')
  })
  window.on('app-command', (event, command) => {
    if (command === 'browser-backward') {
      event.preventDefault()
      window.webContents.send('reader:command', 'go-back')
    }
    if (command === 'browser-forward') {
      event.preventDefault()
      window.webContents.send('reader:command', 'go-forward')
    }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('will-attach-webview', (event) => event.preventDefault())
  window.webContents.on('before-input-event', (event, input) => {
    if (
      input.type === 'keyDown' &&
      (input.key === 'BrowserBack' ||
        (process.platform === 'darwin' &&
          input.meta &&
          !input.alt &&
          !input.shift &&
          input.key === '[') ||
        (input.alt && !input.meta && !input.control && input.key === 'ArrowLeft'))
    ) {
      event.preventDefault()
      if (!input.isAutoRepeat) window.webContents.send('reader:command', 'go-back')
      return
    }
    if (
      input.type === 'keyDown' &&
      (input.key === 'BrowserForward' ||
        (process.platform === 'darwin' &&
          input.meta &&
          !input.alt &&
          !input.shift &&
          input.key === ']') ||
        (input.alt && !input.meta && !input.control && input.key === 'ArrowRight'))
    ) {
      event.preventDefault()
      if (!input.isAutoRepeat) window.webContents.send('reader:command', 'go-forward')
      return
    }
    const controlZoom = input.control && ['+', '=', '-', '0'].includes(input.key)
    if (
      input.type !== 'keyDown' ||
      !(process.platform === 'darwin' ? input.meta || controlZoom : input.control)
    )
      return
    const key = input.key.toLowerCase()
    const command =
      key === 'n'
        ? 'new-chat'
        : key === 'w'
          ? 'close-tab'
          : input.alt && key === 'arrowright'
            ? 'next-tab'
            : input.alt && key === 'arrowleft'
              ? 'previous-tab'
              : key === 'f' && input.shift
                ? 'toggle-focus'
                : key === 'f'
                  ? 'find-paper'
                  : key === 'h' && input.shift
                    ? 'go-home'
                    : key === 'l'
                      ? input.shift
                        ? 'toggle-paper'
                        : 'toggle-chat'
                      : key === 'o'
                        ? 'open-paper'
                        : key === '+' || key === '='
                          ? 'zoom-in'
                          : key === '-'
                            ? 'zoom-out'
                            : key === '0'
                              ? 'reset-zoom'
                              : null
    if (command) {
      // Consume the event once, before either Chromium or the native menu can handle it.
      event.preventDefault()
      if (!input.isAutoRepeat) window.webContents.send('reader:command', command)
    }
  })
  window.once('ready-to-show', () => window.show())
  if (process.env.PEPE_DEV_URL) {
    const url = new URL(process.env.PEPE_DEV_URL)
    if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:')
      throw new Error('Use a local development server.')
    window.loadURL(url.href)
  } else {
    window.loadURL('pepe://reader/index.html')
  }
}

app.whenReady().then(async () => {
  const dist = resolve(__dirname, '../dist')
  const { createServices } = await import('./services.mjs')
  services = await createServices({
    dataDir: app.getPath('userData'),
    root: process.env.PEPE_LIBRARY_DIR || join(app.getPath('documents'), 'Pepe'),
    sample: join(dist, 'attention-is-all-you-need.pdf'),
    dialog,
    shell,
    getWindow: () => BrowserWindow.getFocusedWindow(),
    publish: (event) => {
      for (const window of BrowserWindow.getAllWindows())
        if (!window.isDestroyed()) window.webContents.send('pepe:event', event)
    },
  })
  const trusted = (event) => {
    const source = event.senderFrame?.url || ''
    return (
      event.senderFrame === event.sender.mainFrame &&
      (source.startsWith('pepe://reader/') ||
        (process.env.PEPE_DEV_URL &&
          new URL(source).origin === new URL(process.env.PEPE_DEV_URL).origin))
    )
  }
  ipcMain.handle('pepe:invoke', async (event, method, data) => {
    if (!trusted(event)) throw new Error('Untrusted reader request.')
    return services.invoke(method, data)
  })
  ipcMain.handle('pepe:open-file', async (event, path) => {
    if (!trusted(event) || typeof path !== 'string' || !/\.pdf$/i.test(path))
      throw new Error('Choose a PDF file.')
    return services.library.register(path)
  })
  protocol.handle('pepe', async (request) => {
    const url = new URL(request.url)
    if (url.host === 'paper' || url.host === 'translated') {
      try {
        const id = decodeURIComponent(url.pathname.slice(1))
        const path =
          url.host === 'translated'
            ? await services.pdfTranslations.file(id, url.searchParams.get('v'))
            : services.library.record(id).path
        const response = await net.fetch(pathToFileURL(path).toString())
        const headers = new Headers(response.headers)
        headers.set('Content-Type', 'application/pdf')
        headers.set(
          'Access-Control-Allow-Origin',
          process.env.PEPE_DEV_URL ? new URL(process.env.PEPE_DEV_URL).origin : 'pepe://reader',
        )
        return new Response(response.body, { headers, status: response.status })
      } catch {
        return new Response('Paper unavailable', { status: 404 })
      }
    }
    if (url.host !== 'reader') return new Response('Not found', { status: 404 })
    let file
    try {
      file = resolve(dist, '.' + decodeURIComponent(url.pathname))
    } catch {
      return new Response('Invalid path', { status: 400 })
    }
    if (!file.startsWith(dist + sep)) return new Response('Not found', { status: 404 })
    return net.fetch(pathToFileURL(file).toString())
  })
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin'
        ? [
            {
              label: 'Pepe',
              submenu: [
                { role: 'about' },
                { type: 'separator' },
                { role: 'hide' },
                { role: 'hideOthers' },
                { role: 'unhide' },
                { type: 'separator' },
                { role: 'quit' },
              ],
            },
          ]
        : []),
      {
        label: 'File',
        submenu: [
          { label: 'Find in paper…', accelerator: 'CmdOrCtrl+F', click: () => send('find-paper') },
          {
            label: 'Back',
            accelerator: process.platform === 'darwin' ? 'Cmd+[' : 'Alt+Left',
            click: () => send('go-back'),
          },
          {
            label: 'Forward',
            accelerator: process.platform === 'darwin' ? 'Cmd+]' : 'Alt+Right',
            click: () => send('go-forward'),
          },
          { label: 'Open paper…', accelerator: 'CmdOrCtrl+O', click: () => send('open-paper') },
          {
            label: 'Home / library',
            accelerator: 'CmdOrCtrl+Shift+H',
            click: () => send('go-home'),
          },
          { type: 'separator' },
          { label: 'Close paper tab', accelerator: 'CmdOrCtrl+W', click: () => send('close-tab') },
          { label: 'Next tab', accelerator: 'CmdOrCtrl+Alt+Right', click: () => send('next-tab') },
          {
            label: 'Previous tab',
            accelerator: 'CmdOrCtrl+Alt+Left',
            click: () => send('previous-tab'),
          },
        ],
      },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          {
            label: 'New AI conversation',
            accelerator: 'CmdOrCtrl+N',
            click: () => send('new-chat'),
          },
          {
            label: 'Toggle assistant',
            accelerator: 'CmdOrCtrl+L',
            click: () => send('toggle-chat'),
          },
          {
            label: 'Toggle reading controls',
            accelerator: 'CmdOrCtrl+Shift+L',
            click: () => send('toggle-paper'),
          },
          { type: 'separator' },
          { label: 'Larger paper', accelerator: 'CmdOrCtrl+Plus', click: () => send('zoom-in') },
          { label: 'Smaller paper', accelerator: 'CmdOrCtrl+-', click: () => send('zoom-out') },
          {
            label: 'Reset paper size',
            accelerator: 'CmdOrCtrl+0',
            click: () => send('reset-zoom'),
          },
          { type: 'separator' },
          {
            label: 'Toggle focus mode',
            accelerator: 'CmdOrCtrl+Shift+F',
            click: () => send('toggle-focus'),
          },
          { role: 'togglefullscreen' },
          ...(process.env.PEPE_DEV_URL ? [{ role: 'toggleDevTools' }] : []),
        ],
      },
      { role: 'windowMenu' },
    ]),
  )
  createWindow()
  services.research.resumeSummaries()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})
let shuttingDown = false
app.on('before-quit', (event) => {
  if (shuttingDown || !services) return
  event.preventDefault()
  shuttingDown = true
  void services.close().finally(() => app.quit())
})
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
