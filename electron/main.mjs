import { app, BrowserWindow, session, systemPreferences } from 'electron'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(__dirname)

app.setName('J.A.R.V.I.S.')
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

let backendProc = null
let mainWindow = null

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

async function createWindow() {
  if (process.platform === 'darwin') {
    await systemPreferences.askForMediaAccess('microphone').catch(() => {})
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
    width: 1080,
    height: 760,
    minWidth: 720,
    minHeight: 560,
    title: 'J.A.R.V.I.S.',
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#020810',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  await mainWindow.loadURL('http://localhost:5173/?autostart=1')
}

app.whenReady().then(() => {
  void createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow()
  })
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
