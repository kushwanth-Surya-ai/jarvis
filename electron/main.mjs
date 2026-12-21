import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  Tray,
  nativeImage,
  screen,
  session,
  shell,
  systemPreferences,
} from 'electron'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { deflateSync } from 'node:zlib'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(__dirname)

app.setName('J.A.R.V.I.S.')
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

let backendProc = null
let mainWindow = null
let tray = null
let isQuitting = false
let jarvisEnabled = true
let pinnedOnTop = true

/** Build a crisp 36x36 (2x Retina 18pt) monochrome Arc-Reactor PNG for macOS menu bar. */
function makeTrayIcon() {
  const size = 36
  const raw = Buffer.alloc(size * (1 + size * 4))
  const cx = (size - 1) / 2
  const cy = (size - 1) / 2

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4)
    raw[rowStart] = 0 // PNG filter: None
    for (let x = 0; x < size; x++) {
      const dx = x - cx
      const dy = y - cy
      const r = Math.hypot(dx, dy)
      // Outer ring + inner ring + core dot
      const ring1 = Math.max(0, 1 - Math.abs(r - 13.2) / 1.8)
      const ring2 = Math.max(0, 1 - Math.abs(r - 7.5) / 1.4)
      const core = r <= 2.6 ? 1 : Math.max(0, 1 - (r - 2.6) / 1.1)
      const alpha = Math.round(Math.min(1, Math.max(ring1, ring2, core)) * 255)
      const px = rowStart + 1 + x * 4
      raw[px] = 0
      raw[px + 1] = 0
      raw[px + 2] = 0
      raw[px + 3] = alpha
    }
  }

  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crcTable[n] = c
  }
  const crc32 = (buf) => {
    let c = 0xffffffff
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const t = Buffer.from(type, 'ascii')
    const crcBuf = Buffer.alloc(4)
    crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0)
    return Buffer.concat([len, t, data, crcBuf])
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])

  const img = nativeImage.createFromBuffer(png, { scaleFactor: 2 })
  img.setTemplateImage(true)
  return img
}

async function isUp(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1000) })
    return res.ok
  } catch {
    return false
  }
}

async function ensureBackend() {
  const bridgeUp = await isUp('http://127.0.0.1:8787/health')
  const faceUp = await isUp('http://127.0.0.1:5173')
  if (bridgeUp && faceUp) return

  backendProc = spawn(
    'node',
    ['scripts/start.mjs', '--antigravity', '--writes'],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        PATH: `/Users/kushwanth/.nvm/versions/node/v24.16.0/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH || ''}`,
      },
      stdio: 'ignore',
    },
  )

  for (let i = 0; i < 40; i++) {
    if (
      (await isUp('http://127.0.0.1:8787/health')) &&
      (await isUp('http://127.0.0.1:5173'))
    ) {
      return
    }
    await new Promise((r) => setTimeout(r, 500))
  }
}

function positionNearTray() {
  if (!mainWindow || !tray) return
  const trayBounds = tray.getBounds()
  const winBounds = mainWindow.getBounds()
  const display = screen.getDisplayNearestPoint({
    x: trayBounds.x,
    y: trayBounds.y,
  })
  const work = display.workArea
  const x = Math.min(
    Math.max(work.x + 12, Math.round(trayBounds.x + trayBounds.width / 2 - winBounds.width / 2)),
    work.x + work.width - winBounds.width - 12,
  )
  const y = Math.max(work.y + 6, trayBounds.y + trayBounds.height + 6)
  mainWindow.setPosition(x, y, false)
}

/** Show on whatever Space/screen the user is on and steal focus for Wispr. */
function summonWindow() {
  if (!mainWindow) return
  if (!mainWindow.isVisible()) positionNearTray()
  // app.hide() in hideToTray() hides the whole app; a window shown while the
  // app is hidden stays off screen, so unhide the app first.
  if (process.platform === 'darwin') app.show()
  mainWindow.show()
  mainWindow.moveTop()
  app.focus({ steal: true })
  mainWindow.focus()
  mainWindow.webContents.focus()
  refreshTrayMenu()
}

/** Hide to the menu bar and hand focus back to the app the user was in. */
function hideToTray() {
  if (!mainWindow) return
  mainWindow.hide()
  if (process.platform === 'darwin') app.hide()
  refreshTrayMenu()
}

ipcMain.on('jarvis:summon', () => summonWindow())
ipcMain.on('jarvis:hide', () => hideToTray())

const trayTitle = () => (jarvisEnabled ? ' JARVIS' : ' OFF')

function toggleWindow() {
  if (!mainWindow) return
  if (mainWindow.isVisible()) hideToTray()
  else summonWindow()
}

async function setJarvisActive(next) {
  jarvisEnabled = next
  if (tray) tray.setTitle(trayTitle())
  if (!mainWindow) return
  if (jarvisEnabled) {
    await ensureBackend()
    await mainWindow.loadURL('http://localhost:5173/?autostart=1')
  } else {
    await mainWindow.loadURL('about:blank')
    mainWindow.hide()
  }
  refreshTrayMenu()
}

function buildTrayMenu() {
  const visible = Boolean(mainWindow?.isVisible())
  return Menu.buildFromTemplate([
    {
      label: jarvisEnabled
        ? 'J.A.R.V.I.S. · Listening ("Hey Jarvis")'
        : 'J.A.R.V.I.S. · Turned Off',
      enabled: false,
    },
    { type: 'separator' },
    {
      label: jarvisEnabled ? 'Turn Jarvis OFF' : 'Turn Jarvis ON',
      click: () => void setJarvisActive(!jarvisEnabled),
    },
    {
      label: visible ? 'Hide Widget (Keep Listening)' : 'Show Widget',
      click: () => toggleWindow(),
    },
    {
      label: 'Pin Widget Above Windows',
      type: 'checkbox',
      checked: pinnedOnTop,
      click: (item) => {
        pinnedOnTop = item.checked
        mainWindow?.setAlwaysOnTop(pinnedOnTop, 'floating')
      },
    },
    { type: 'separator' },
    {
      label: 'Open in Google Chrome',
      click: () => void shell.openExternal('http://localhost:5173/'),
    },
    {
      label: 'Quit J.A.R.V.I.S.',
      click: () => {
        isQuitting = true
        app.quit()
      },
    },
  ])
}

function refreshTrayMenu() {
  if (!tray) return
  tray.setToolTip(
    jarvisEnabled
      ? 'J.A.R.V.I.S. (ON) — Left-click: show/hide · Right-click: menu'
      : 'J.A.R.V.I.S. (OFF) — Right-click to turn ON',
  )
}

async function createWindow() {
  if (process.platform === 'darwin') {
    await systemPreferences.askForMediaAccess('microphone').catch(() => {})
    app.dock?.hide()
  }

  session.defaultSession.setPermissionRequestHandler(
    (_wc, permission, callback) => {
      callback(
        permission === 'media' ||
          permission === 'microphone' ||
          permission === 'audioCapture' ||
          permission === 'notifications',
      )
    },
  )

  session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
    return (
      permission === 'media' ||
      permission === 'microphone' ||
      permission === 'audioCapture'
    )
  })

  await ensureBackend()

  mainWindow = new BrowserWindow({
    width: 620,
    height: 700,
    minWidth: 440,
    minHeight: 500,
    show: false,
    title: 'J.A.R.V.I.S.',
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#020810',
    alwaysOnTop: pinnedOnTop,
    skipTaskbar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      preload: join(__dirname, 'preload.cjs'),
    },
  })

  // skipTransformProcessType: without it this call flips the process type and
  // briefly undoes app.dock.hide() (menu-bar-only accessory mode).
  mainWindow.setVisibleOnAllWorkspaces(true, {
    visibleOnFullScreen: true,
    skipTransformProcessType: true,
  })

  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault()
      hideToTray()
    }
  })

  tray = new Tray(makeTrayIcon())
  tray.setTitle(trayTitle())
  tray.on('click', () => toggleWindow())
  tray.on('right-click', () => tray.popUpContextMenu(buildTrayMenu()))
  refreshTrayMenu()

  await mainWindow.loadURL('http://localhost:5173/?autostart=1')
  positionNearTray()
  mainWindow.show()
}

app.whenReady().then(() => {
  void createWindow()
  app.on('activate', () => {
    if (!mainWindow) void createWindow()
    else {
      positionNearTray()
      mainWindow.show()
    }
  })
})

app.on('before-quit', () => {
  isQuitting = true
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('will-quit', () => {
  if (backendProc) {
    try {
      backendProc.kill('SIGTERM')
    } catch {
      /* already exited */
    }
    backendProc = null
  }
})
