const { app, BrowserWindow, clipboard, dialog, ipcMain, shell, Menu, Tray, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { startLocalEngine } = require('./localEngine.cjs');
const { createWhisperManager } = require('./whisperManager.cjs');

let mainWindow = null;
let tray = null;
let localEngine = null;
let whisperManager = null;
let isQuitting = false;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function getDefaultDownloadsDir() {
  try {
    return app.getPath('downloads');
  } catch {
    return path.join(os.homedir(), 'Downloads');
  }
}

function resolveTrayIcon() {
  const candidates = [
    path.join(__dirname, '..', 'build', 'icon.png'),
    path.join(__dirname, '..', 'whisper-engine', 'frontend', 'favicon.png'),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const img = nativeImage.createFromPath(p);
        if (!img.isEmpty()) return img;
      }
    } catch {}
  }
  return nativeImage.createEmpty();
}

function showOrRestoreMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  if (tray) return;
  try {
    tray = new Tray(resolveTrayIcon());
    tray.setToolTip('Joel Desk Pro');
    const contextMenu = Menu.buildFromTemplate([
      {
        label: '显示 / 恢复窗口',
        click: () => showOrRestoreMainWindow(),
      },
      {
        label: '最小化到托盘',
        click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.hide();
          }
        },
      },
      { type: 'separator' },
      {
        label: '退出 Joel Desk Pro',
        click: () => {
          app.quit();
        },
      },
    ]);
    tray.setContextMenu(contextMenu);
    tray.on('click', () => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        createWindow();
        return;
      }
      if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
        mainWindow.hide();
      } else {
        showOrRestoreMainWindow();
      }
    });
  } catch {}
}

function createWindow() {
  const iconPath = path.join(__dirname, '..', 'build', 'icon.png');

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: 'Joel Desk Pro',
    backgroundColor: '#F8F9FA',
    icon: iconPath,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  Menu.setApplicationMenu(null);

  // Open external links (Colab, Kaggle, GitHub Releases) in system browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const isLocalApp =
      url.startsWith('file://') ||
      url.startsWith('http://127.0.0.1:3000') ||
      url.startsWith('http://localhost:3000');
    if (!isLocalApp && /^https?:\/\//i.test(url)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerWhisperIpcHandlers() {
  ipcMain.handle('whisper:status', () =>
    whisperManager ? whisperManager.getStatus() : { supported: false }
  );
  ipcMain.handle('whisper:start', () =>
    whisperManager ? whisperManager.start() : { ok: false }
  );
  ipcMain.handle('whisper:stop', () =>
    whisperManager ? whisperManager.stop() : { ok: false }
  );
  ipcMain.handle('whisper:restart', () =>
    whisperManager ? whisperManager.restart() : { ok: false }
  );
  ipcMain.handle('whisper:pick-dir', () =>
    whisperManager ? whisperManager.pickDir() : { ok: false, canceled: true }
  );
  ipcMain.handle('whisper:save-settings', (_e, patch) =>
    whisperManager ? whisperManager.saveSettings(patch) : { ok: false }
  );
  ipcMain.handle('whisper:save-transcript', (_e, itemId, fmt) =>
    whisperManager ? whisperManager.saveTranscriptDialog(itemId, fmt) : { ok: false }
  );
  ipcMain.handle('whisper:save-kaggle-nb', () =>
    whisperManager ? whisperManager.saveKaggleNotebookDialog() : { ok: false }
  );
  ipcMain.handle('whisper:copy-text', (_e, text) =>
    whisperManager ? whisperManager.copyText(text) : { ok: false }
  );
  ipcMain.handle('whisper:open-standalone', () =>
    whisperManager ? whisperManager.openStandalone() : { ok: false }
  );
  ipcMain.handle('whisper:open-outputs', () =>
    whisperManager ? whisperManager.openOutputsFolder() : { ok: false }
  );
}

app.whenReady().then(() => {
  // Start local health & GitHub self-updater backend (127.0.0.1:17890)
  localEngine = startLocalEngine({
    port: 17890,
    isPackaged: app.isPackaged,
    downloadsDir: getDefaultDownloadsDir(),
    onLaunchInstaller: async (installerPath, isPortable) => {
      if (isPortable) {
        shell.showItemInFolder(installerPath);
      } else {
        const openErr = await shell.openPath(installerPath);
        if (openErr) {
          shell.showItemInFolder(installerPath);
        }
      }
    },
  });

  createWindow();
  createTray();
  registerWhisperIpcHandlers();

  whisperManager = createWhisperManager({
    mainWindow,
    dialog,
    shell,
    clipboard,
    isPackaged: app.isPackaged,
  });

  whisperManager
    .getStatus()
    .then((st) => {
      if (st?.settings?.whisper_auto_start && st.projectExists && !st.running) {
        whisperManager.start().catch(() => {});
      }
    })
    .catch(() => {});

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', async (event) => {
  if (isQuitting) return;
  isQuitting = true;
  event.preventDefault();

  if (tray) {
    try {
      tray.destroy();
    } catch {}
    tray = null;
  }
  if (whisperManager) {
    try {
      await whisperManager.shutdown();
    } catch {}
    whisperManager = null;
  }
  if (localEngine) {
    try {
      localEngine.close();
    } catch {}
    localEngine = null;
  }
  app.exit(0);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
