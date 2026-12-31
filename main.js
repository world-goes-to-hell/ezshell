const electron = require('electron');
const { app, ipcMain, dialog, safeStorage, shell, Notification, Menu, clipboard, ClipboardItem, nativeImage, systemPreferences, protocol } = electron;
const { enabled: hiddenTestWindows, BrowserWindow } = require('./src/testWindows.js').createTestWindows(electron);
const path = require('path');
const fs = require('fs');
const userDataDir = require('./src/userDataDir.js');
const navigationGuard = require('./src/navigationGuard.js');
const { WORKSPACE_SCHEME } = require('./src/ipc/browserWorkspace.js');
protocol.registerSchemesAsPrivileged([{ scheme: WORKSPACE_SCHEME, privileges: { standard: true, secure: true, stream: true } }]);

// The app was renamed from my-ssh-client to ezshell. Keep the old user data folder (sessions,
// master password, settings, theme) when it exists. Must run before anything reads userData.
// An explicit --user-data-dir (separate test instances) always wins.
if (!app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', userDataDir.resolveUserDataDir({
    appDataDir: app.getPath('appData'),
    defaultDir: app.getPath('userData'),
    legacyNames: userDataDir.legacyDataDirNames(),
    exists: (dir) => fs.existsSync(dir)
  }));
}

const isWindows = process.platform === 'win32';
const explorerFile = isWindows ? app.commandLine.getSwitchValue('open-explorer-file') : '';
// Explorer starts another process for each file. Forward the request before starting any services.
if (isWindows && !app.requestSingleInstanceLock({ explorerFile })) process.exit(0);

// Windows groups taskbar buttons by AppUserModelID. The installer's shortcuts (pinned, Start menu)
// carry build.appId; the windows had no ID of their own, and a live-view window showed up as a second
// ezShell button (Electron can fall back to its own "electron.app.<name>" ID). Keep in sync with
// build.appId in package.json. Not in dev, so a dev run does not join the installed app's button.
const WINDOWS_APP_USER_MODEL_ID = 'com.sungkwan.ssh-client';
if (process.platform === 'win32' && app.isPackaged) {
  app.setAppUserModelId(WINDOWS_APP_USER_MODEL_ID);
}

const { Client } = require('ssh2');
const cryptoUtil = require('./src/crypto.js');
const sessionSecrets = require('./src/sessionSecrets.js');
const sharedConn = require('./src/sharedConn.js');
const { macMenuTemplate } = require('./src/macMenu.js');
const { registerContainerIpc } = require('./src/containers/ipc.js');
const { createContainerLogs } = require('./src/containers/logs.js');
const { createRemoteDocuments } = require('./src/remoteFiles/documents.js');
const localRead = require('./src/localFiles/localRead.js');
const localGit = require('./src/localFiles/git.js');
const { createLocalRoots } = require('./src/localFiles/roots.js');
const { createBackupStore } = require('./src/remoteFiles/backups.js');
const { registerRemoteFileIpc } = require('./src/remoteFiles/ipc.js');
const { registerDbIpc } = require('./src/dbClient/ipc.js');
const { createDbConnections } = require('./src/dbClient/connections.js');
const { createDiscoveryCache } = require('./src/dbClient/discovery.js');
const { createLocalShells } = require('./src/localShell.js');
const { privateBrowserCommand } = require('./src/ipc/browserImportSources.js');
const { isLocalFilePath } = require('./src/localKeyPath.js');
// Programs installed after the app started: their PATH folders are read from the registry before a local
// shell opens and on window focus (docs/plan/2026-11-30-fresh-path-for-shells.md)
// The screen tests' fake-agent app narrows the PATH on purpose (e2e/support/localAgentApp.js): the user's
// folders must not come back into it, the real Claude Code would start in place of the fake one
const freshPath = require('./src/windowsPath.js').createPathRefresher({ enabled: !process.env.EZSHELL_TEST_AGENT_PROFILE });
const FRESH_PATH_WAIT_MS = 1500;
// Back from an installer: run tasks and agents the app starts without a terminal see the new folders too
app.on('browser-window-focus', () => { void freshPath.refresh(); });
const windowState = require('./src/windowState.js');
const nativeBackdrop = require('./src/nativeBackdrop.js');

// Glass surface style (src/nativeBackdrop.js). A window gets acrylic only through its creation options,
// so each window that should have it spreads glassWindowOptions() into them and is then registered:
// the registry answers "does this window have the material" and holds its maximize replacement.
const glassWindows = new WeakMap();
function glassWindowOptions() {
  return nativeBackdrop.backdropOptions(nativeBackdrop.readAppearance(app.getPath('userData')), process.platform, require('os').release());
}
function registerGlassWindow(win, options) {
  if (!options.backgroundMaterial) return null;
  const fill = nativeBackdrop.createFillToggle(win, () => require('electron').screen.getDisplayMatching(win.getBounds()).workArea);
  glassWindows.set(win, fill);
  // The window is not maximizable (a maximized window loses the material), so double-clicking the title
  // bar does nothing by itself. Measured: the top-level window gets no WM_NCLBUTTONDBLCLK for a drag
  // region (the clicks go to Chromium's child window); what it does get is WM_PARENTNOTIFY for each
  // button press, with the point. Two presses close in time and place are passed to the page, which
  // knows whether that point is a drag region and, if so, asks for the same fill as the maximize button.
  if (process.platform === 'win32') {
    const WM_PARENTNOTIFY = 0x0210;
    const WM_LBUTTONDOWN = 0x0201;
    const DOUBLE_CLICK_MS = 500;
    const DOUBLE_CLICK_PX = 4;
    let last = null;
    win.hookWindowMessage(WM_PARENTNOTIFY, (wParam, lParam) => {
      if (win.isDestroyed() || wParam.readUInt16LE(0) !== WM_LBUTTONDOWN) return;
      const press = { x: lParam.readInt16LE(0), y: lParam.readInt16LE(2), at: Date.now() };
      const isSecond = last && press.at - last.at <= DOUBLE_CLICK_MS &&
        Math.abs(press.x - last.x) <= DOUBLE_CLICK_PX && Math.abs(press.y - last.y) <= DOUBLE_CLICK_PX;
      last = isSecond ? null : press;
      // Physical pixels inside the window; the page converts with its devicePixelRatio
      if (isSecond) win.webContents.send('window-caption-double-click', { x: press.x, y: press.y });
    });
  }
  return fill;
}
const sessionImport = require('./src/sessionImport/ipc.js');
const { createMcpController } = require('./src/mcp/controller.js');
const { registerMcpIpc } = require('./src/mcp/ipc.js');
const { approvalNoticeTitle } = require('./src/mcp/approvalNotice.js');
const { createSessionLogger } = require('./src/sessionLog/sessionLogger.js');
const { createHostKeyStore } = require('./src/hostKeys/hostKeyStore.js');
const { withHostKeyCheck, hostKeyMessage } = require('./src/hostKeys/hostKeyCheck.js');
const { createHostKeyPrompter } = require('./src/hostKeys/hostKeyPrompt.js');

let mainWindow;
let mainWindowRevealed = false;

// Window / taskbar icon, copied next to the bundle at build time (electron.vite.config.ts). Set on every window so
// the taskbar shows it even where the exe still carries Electron's icon (`npm run dev` runs electron.exe).
const WINDOW_ICON = path.join(__dirname, 'icon.ico');

// Renderer dev server when electron-vite did not pass ELECTRON_RENDERER_URL (`electron . --dev`).
// Same port as renderer.server.port in electron.vite.config.ts.
const DEV_RENDERER_URL = 'http://localhost:15173';

// 터미널 전용 창 저장소
const terminalWindows = new Map();

// 세션에 해당하는 윈도우 반환 (터미널 창 우선, 없으면 메인 창)
function getWindowForSession(sessionId) {
  // 터미널 전용 창이 있으면 해당 창으로 전송
  if (terminalWindows.has(sessionId)) {
    const terminalWindow = terminalWindows.get(sessionId);
    if (!terminalWindow.isDestroyed()) {
      return terminalWindow;
    }
  }
  // 없으면 메인 창으로 전송
  if (mainWindow && !mainWindow.isDestroyed()) {
    return mainWindow;
  }
  return null;
}

// Master password state
let masterPasswordVerification = null; // { hash, salt }
let currentMasterPassword = null; // In-memory only, cleared on lock
let isAppLocked = true;
let mcpController = null; // Local MCP server for Claude Code (src/mcp), created once the window exists
// File records paired with their decrypted sessions. Reuse their encrypted secrets on metadata edits.
// Cleared on lock, password changes and file replacements.
let savedSessionRecords = null;
const sshConnections = new Map();
const sshStreams = new Map(); // sessionId:streamId -> stream (for split terminals)
// streamId -> the listeners a split shell was opened with, so they can be taken off when the shell
// becomes a tab of its own (ssh-adopt-split)
const splitStreamHandlers = new Map();
// Port forwarding (-L, -R, -D): src/ipc/portForward.js
const { setupRemoteForwardHandler, cleanupPortForwards, portForwardCount } = require('./src/ipc/portForward.js').registerPortForwardIpc({
  ipcMain, sshConnections, getWindowForSession
});

// Connection state management
const ConnectionState = {
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  DISCONNECTED: 'disconnected',
  RECONNECTING: 'reconnecting'
};

const connectionStates = new Map(); // sessionId -> { state, config, retryCount, autoReconnect }
let remoteTabOutput = null;

function updateConnectionState(sessionId, state) {
  const connState = connectionStates.get(sessionId);
  if (connState) {
    connState.state = state;
    // A phone following the tab is told its connection was lost (a reconnect continues under the same id).
    if (state === ConnectionState.DISCONNECTED || state === ConnectionState.RECONNECTING) remoteTabOutput?.ended(sessionId, 'disconnected');
    const targetWindow = getWindowForSession(sessionId);
    if (targetWindow) {
      targetWindow.webContents.send('ssh-state-changed', { sessionId, state });
    }
  }
}

// 세션 저장 경로
const userDataPath = app.getPath('userData');
// Errors nothing else keeps, for the diagnostics (docs/plan/2026-11-28-diagnostics.md): it only watches
const errorLog = require('./src/ipc/errorLog.js').createErrorLog({ directory: path.join(userDataPath, 'logs') });
errorLog.watchProcess();
errorLog.watchApp(app);
const sessionsFilePath = path.join(userDataPath, 'sessions.json');
const foldersFilePath = path.join(userDataPath, 'folders.json');
const settingsFilePath = path.join(userDataPath, 'settings.json');

// SSH host keys (src/hostKeys): every connection checks the server's key against the saved one.
// Terminal connections and the connection test ask in the main window; reconnects and MCP never ask.
const hostKeyStore = createHostKeyStore({ filePath: path.join(userDataPath, 'known-hosts.json') });
const hostKeyPrompter = createHostKeyPrompter({
  send: (request) => sendToMainWindow('host-key-prompt', request),
  onDismiss: (id) => sendToMainWindow('host-key-dismiss', { id })
});
const checkHostKeyAsking = (attempt) => withHostKeyCheck({ store: hostKeyStore, prompt: hostKeyPrompter.prompt }, attempt);
const hostKeyFailureText = (err) => {
  const { error, hint } = hostKeyMessage(err);
  return `${error} ${hint}`;
};

// 파일에서 데이터 로드
function loadFromFile(filePath, defaultValue = [], { quiet = false } = {}) {
  try {
    if (fs.existsSync(filePath)) {
      const data = fs.readFileSync(filePath, 'utf-8');
      return JSON.parse(data);
    }
  } catch (error) {
    if (!quiet) console.error(`Failed to load ${filePath}:`, error);
  }
  return defaultValue;
}

// 파일에 데이터 저장
function saveToFile(filePath, data, { quiet = false } = {}) {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
    return true;
  } catch (error) {
    if (!quiet) console.error(`Failed to save ${filePath}:`, error);
    return false;
  }
}

function createStartupSplash(placement, rendererUrl) {
  const splash = new BrowserWindow({
    ...placement,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    webPreferences: { sandbox: true, contextIsolation: true, devTools: false }
  });
  const { prefersReducedMotion } = systemPreferences.getAnimationSettings();
  let revealTimer;
  let onReveal;
  const showApp = () => {
    const callback = onReveal;
    onReveal = undefined;
    callback?.();
  };
  const dismiss = () => { if (!splash.isDestroyed()) splash.destroy(); };
  const release = () => {
    clearTimeout(revealTimer);
    showApp();
    dismiss();
  };
  splash.setIgnoreMouseEvents(true);
  splash.once('closed', () => {
    clearTimeout(revealTimer);
    showApp();
  });
  splash.webContents.once('render-process-gone', dismiss);
  const shown = new Promise(resolve => {
    splash.once('ready-to-show', () => {
      splash.showInactive();
      resolve();
    });
  });
  const loading = rendererUrl
    ? splash.loadURL(new URL('startup.html?startupMode=true', rendererUrl).href)
    : splash.loadFile(path.join(__dirname, '../renderer/startup.html'), { query: { startupMode: 'true' } });
  void loading.catch(dismiss);
  return {
    dismiss,
    revealWhenReady(callback, getBackdropColor) {
      if (prefersReducedMotion || splash.isDestroyed()) {
        callback();
        dismiss();
        return;
      }
      if (onReveal) return;
      onReveal = callback;
      // The terminal motion types its command and prints its lines (about 3.5 seconds) before it covers;
      // the app can be ready before the typing ends, so this bound is generous
      revealTimer = setTimeout(release, 8000);
      void Promise.all([shown, loading, getBackdropColor().catch(() => '')])
        .then(([, , color]) => {
          if (splash.isDestroyed()) return;
          return splash.webContents.executeJavaScript(`
            new Promise(resolve => {
              window.addEventListener('ezshell-startup-covered', () => resolve(true), { once: true });
              window.addEventListener('ezshell-startup-finished', () => resolve(false), { once: true });
              window.dispatchEvent(new CustomEvent('ezshell-startup-reveal', { detail: ${JSON.stringify(color)} }));
            })
          `);
        })
        .then(covered => {
          if (!covered || splash.isDestroyed()) return;
          // Show the ready window under the opaque splash, then let the backdrop fade out.
          showApp();
          return splash.webContents.executeJavaScript(`
            new Promise(resolve => {
              window.addEventListener('ezshell-startup-finished', () => resolve(), { once: true });
              requestAnimationFrame(() => requestAnimationFrame(() => {
                window.dispatchEvent(new Event('ezshell-startup-app-shown'));
              }));
            })
          `);
        })
        .then(release, release);
    }
  };
}

function createWindow() {
  mainWindowRevealed = false;
  // Opens where it was closed (also after an update restarts the app), if that place is still on a screen
  const windowStatePath = path.join(app.getPath('userData'), 'window-state.json');
  const lastPlace = windowState.usableState(
    windowState.readState(windowStatePath),
    require('electron').screen.getAllDisplays().map(display => display.workArea)
  );
  // Glass surface style: acrylic behind the window has to be asked for here, at creation
  // (src/nativeBackdrop.js). Empty unless settings chose glass and this Windows can draw it.
  const appearance = nativeBackdrop.readAppearance(app.getPath('userData'));
  const backdrop = nativeBackdrop.backdropOptions(appearance, process.platform, require('os').release());
  mainWindowHasBackdrop = Object.keys(backdrop).length > 0;
  // The material's tint follows the app's light/dark setting
  if (mainWindowHasBackdrop) require('electron').nativeTheme.themeSource = appearance.scheme;
  mainWindow = new BrowserWindow({
    icon: WINDOW_ICON,
    show: false,
    width: lastPlace ? lastPlace.width : 1200,
    height: lastPlace ? lastPlace.height : 800,
    ...(lastPlace ? { x: lastPlace.x, y: lastPlace.y } : {}),
    minWidth: 800,
    minHeight: 600,
    frame: false,
    backgroundColor: '#1e1e2e',
    ...backdrop,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, '../preload/index.js')
    }
  });
  // The work overview shortcut while another program is in front opens the overview (src/globalDoubleTab.js)
  globalDoubleTab.stop();
  globalDoubleTab.start(mainWindow.getNativeWindowHandle());

  // With acrylic the window must never be maximized natively (the material is lost for good): it fills
  // the work area of its screen instead (nativeBackdrop.createFillToggle)
  mainWindowFill = registerGlassWindow(mainWindow, backdrop);
  if (lastPlace?.isMaximized && mainWindowFill) mainWindowFill.fill(mainWindow.getBounds());
  windowState.trackWindow(mainWindow, windowStatePath, mainWindowFill
    ? { normalBounds: mainWindowFill.normalBounds, isMaximized: mainWindowFill.isFilled }
    : undefined);
  restoreTabsIpc.trackClose(mainWindow);

  const rendererUrl = process.env.ELECTRON_RENDERER_URL ||
    ((process.env.NODE_ENV === 'development' || process.argv.includes('--dev')) ? DEV_RENDERER_URL : null);
  const win = mainWindow;
  const bounds = win.getBounds();
  const { workArea } = require('electron').screen.getDisplayMatching(bounds);
  const startupSplash = createStartupSplash(lastPlace?.isMaximized ? workArea : bounds, rendererUrl);
  // The renderer signals after committing the lock screen or the loaded session list.
  // Bound the wait so a stuck renderer can never leave an overlay on the desktop indefinitely.
  let starting = true;
  const reveal = () => {
    if (!starting || win.isDestroyed()) return;
    starting = false;
    clearTimeout(startupTimeout);
    if (lastPlace?.isMaximized && !mainWindowFill) win.maximize();
    win.show();
    mainWindowRevealed = true;
    void openExplorerFiles();
    if (rendererUrl) win.webContents.openDevTools();
  };
  const startupTimeout = setTimeout(() => {
    reveal();
    startupSplash.dismiss();
  }, 20000);
  win.once('closed', () => {
    globalPointerEffects.stop();
    quickCapture.cancel();
    starting = false;
    clearTimeout(startupTimeout);
    startupSplash.dismiss();
    browserReview.close();
  });
  win.webContents.on('render-process-gone', () => globalPointerEffects.stop());
  errorLog.watchConsole(win.webContents, '본창');
  win.webContents.ipc.on('app-startup-ready', (event) => {
    if (!starting || event.senderFrame !== win.webContents.mainFrame) return;
    startupSplash.revealWhenReady(reveal, () => win.webContents.executeJavaScript(
      "getComputedStyle(document.documentElement).getPropertyValue('--bg-primary').trim()"
    ));
  });
  const failStartup = (error) => {
    if (!starting || win.isDestroyed()) return;
    starting = false;
    clearTimeout(startupTimeout);
    console.error('[Startup] The main window could not load:', error);
    startupSplash.dismiss();
    dialog.showErrorBox('ezShell 시작 오류', '앱 화면을 열지 못했습니다. ezShell을 다시 실행해 주세요.');
    win.destroy();
  };
  win.webContents.once('render-process-gone', (_event, details) => failStartup(details.reason));
  win.webContents.on('render-process-gone', () => browserReview.close());
  win.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) browserReview.close();
  });
  const loading = rendererUrl ? win.loadURL(rendererUrl) : win.loadFile(path.join(__dirname, '../renderer/index.html'));
  void loading.catch(failStartup);

  // Disable Electron's built-in zoom, use IPC for terminal-only font size control
  mainWindow.webContents.on('before-input-event', (event, input) => {
    // Ctrl +/-/0 changes the terminal font size instead of Chromium's zoom (Command on macOS)
    const isZoomKey = process.platform === 'darwin' ? (input.meta && !input.control) : (input.control && !input.meta);
    if (isZoomKey && !input.alt) {
      if (input.key === '=' || input.key === '+') {
        event.preventDefault()
        mainWindow.webContents.send('terminal-zoom', 'in')
      } else if (input.key === '-' || input.key === '_') {
        event.preventDefault()
        mainWindow.webContents.send('terminal-zoom', 'out')
      } else if (input.key === '0') {
        event.preventDefault()
        mainWindow.webContents.send('terminal-zoom', 'reset')
      }
    }
  })

  // 렌더러 콘솔 로그를 메인 프로세스에 출력 (개발 모드만)
  if (process.env.NODE_ENV === 'development' || process.argv.includes('--dev')) {
    // The message is a property of the event (the separate arguments are deprecated since Electron 35)
    mainWindow.webContents.on('console-message', (event) => {
      console.log(`[Renderer] ${event.message}`);
    });
  }

  // 렌더러 오류 캡처
  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDesc) => {
    console.error(`[Renderer Load Error] ${errorCode}: ${errorDesc}`);
  });
}

// Updates and the "업데이트 내용" state: src/ipc/updates.js
const { setupAutoUpdater, finishQuit, isInstallingOnQuit, isRestartingForUpdate } = require('./src/ipc/updates.js').registerUpdateIpc({
  ipcMain, app, dialog, shell, sessionsFilePath,
  // Declared further down the file: looked up when a request arrives, not now
  fromMainWindow: (event) => fromMainWindow(event),
  get mainWindow() { return mainWindow; },
  testUpdateRestart: !app.isPackaged && process.env.EZSHELL_TEST_UPDATE_RESTART === '1',
  keepSessionsForUpdate: () => {
    if (sessionHost.ready()) localShells?.stageHandover();
    return sessionHost.keep(SESSION_KEEP_MS);
  },
  finishSessionQuit
});

// App windows show only the app's own page. The browser view has a separate session and policy.
const rendererNavigation = {
  rendererFile: path.join(__dirname, '../renderer/index.html'),
  devUrls: [
    process.env.ELECTRON_RENDERER_URL,
    process.argv.includes('--dev') ? DEV_RENDERER_URL : null
  ].filter(Boolean)
};
app.on('web-contents-created', (event, contents) => {
  if (browserReview.ownsPage(contents)) return;
  navigationGuard.guardWebContents(contents, rendererNavigation);
});

app.whenReady().then(() => {
  // macOS always shows an application menu and its shortcuts work app-wide. Electron's default one
  // has Reload (Cmd+R drops every open tab) and Close Window (Cmd+W would quit): src/macMenu.js
  // replaces it with quit / edit / window only. Other platforms have no menu (frameless windows).
  if (process.platform === 'darwin') Menu.setApplicationMenu(Menu.buildFromTemplate(macMenuTemplate(app.name)));
  createWindow();
  sessionHostStarting = startSessionHost().catch(error => console.error('[sessionHost] start failed:', error.message));
  startMcp();
  // Agents opened by the app also need their retained pipe when the global bridge was never installed.
  const externalAgentBridge = fs.existsSync(agentBridgeFile);
  if (externalAgentBridge || agentMessages.awaitingHandoff()) {
    // After the runtime copy is ready (startSessionHost prepares it first): written before it, the shared
    // bridge named the install folder's exe and a script inside its app.asar, so every Claude/Codex using
    // the global ezshell-cli-mcp ran an ezShell.exe there that held app.asar while an update installed
    // (docs/fix/2026-11-27-update-uninstall-failed-again.md).
    void sessionHostStarting.then(() => externalAgentBridge ? agentMessages.enableExternalBridge() : agentMessages.ready())
      .catch(error => console.error('Failed to start the agent message bridge:', error.code || error.name));
  }

  // Auto-updater setup (production only)
  if (!process.env.ELECTRON_RENDERER_URL && !process.argv.includes('--dev')) {
    setupAutoUpdater();
  }
});

// Detached windows (SFTP, terminal, MCP activity, server file, DB): src/ipc/detachedWindows.js
const { sftpWindows, createRemoteFileWindow, createDbWindow, createPinnedReplyWindow, closeMcpActivityWindow, getMcpActivityWindow, rocketChatWindow } = require('./src/ipc/detachedWindows.js').registerDetachedWindows({
  __dirname, ipcMain, app, BrowserWindow, WINDOW_ICON, DEV_RENDERER_URL, terminalWindows, glassWindows,
  glassWindowOptions, registerGlassWindow,
  get mainWindow() { return mainWindow; },
  get isAppLocked() { return isAppLocked; },
  onRocketChatWindowClosed: sender => rocketChat.closeSender(sender)
});

// ==================== 서버 파일 편집 / 미리보기 창 ====================
// Editors share a tabbed window. File previews, logs and detached editors have their own windows.
// Main answers each window only about the documents that belong to it (src/remoteFiles).
const REMOTE_FILE_BACKUP_FOLDER = 'ezShell Backups';

const remoteBackupRoot = () => path.join(app.getPath('documents'), REMOTE_FILE_BACKUP_FOLDER);

// Folders the workspace panel may read files from: the open local shells' start folders and their
// repositories (src/localFiles/roots.js). localShells is set later; this is only called on a request.
const localRoots = createLocalRoots({
  knownFolders: async () => {
    const live = localShells ? localShells.list().filter(shellEntry => !shellEntry.exited) : [];
    const current = await Promise.all(live.map(shellEntry => localShells.currentDirectory(shellEntry.id).catch(() => null)));
    return [...live.map(shellEntry => shellEntry.cwd), ...current.filter(Boolean)];
  },
  repoFolders: localGit.repoFolders
});

// Which agent changed which uncommitted file (docs/plan/2026-11-28-agent-file-owners.md): the repository
// is watched, and a change is matched to the agent whose tool was open at that time (its hooks)
const agentFileOwners = require('./src/ipc/agentFileOwners.js').createAgentFileOwners({
  repoTopOf: localGit.repoTop,
  changedPaths: localGit.changedPaths,
  agentOf: id => agentMessages.agentInfo(id),
  listAgents: () => agentMessages.snapshot().agents.filter(agent => agent.active && ['claude', 'codex'].includes(agent.kind))
    .map(({ id, kind, cwd }) => ({ id, kind, cwd })),
  // Overlap and freeze notices, in the user's name: the user froze the repository, the overlap is the app's own
  send: (id, text, { urgent }) => agentMessages.sendAsUser({ to: id, text, ...(urgent ? { urgent: true } : {}) }),
  notify: top => { if (!isAppLocked) mainWindow?.webContents.send('workspace-file-owners-changed', { root: top }); }
});

const remoteDocuments = createRemoteDocuments({
  // Files on this PC (the workspace panel) open in the same windows
  localFiles: { read: localRead, fileAt: localGit.fileAt, fileHistory: localGit.fileHistory },
  // A container's log is shown in the same window as a followed file (src/containers/logs.js)
  containerLogs: createContainerLogs({ sudoFor: (id, name) => containers.sudoFor(id, name), connectionOf: (sessionId) => sshConnections.get(sessionId)?.conn || null }),
  openSftp: (sessionId) => new Promise((resolve, reject) => {
    const session = sshConnections.get(sessionId);
    if (!session || !session.conn) return reject(Object.assign(new Error('no connection'), { code: 'NO_CONNECTION' }));
    session.conn.sftp((err, sftp) => (err ? reject(err) : resolve(sftp)));
  }),
  serverOf: (sessionId) => {
    const config = connectionStates.get(sessionId)?.config;
    return config ? { username: config.username, host: config.host, sessionName: config.sessionName, color: config.color } : null;
  },
  backups: {
    get root() { return remoteBackupRoot(); },
    store: {
      // Created on first use: app.getPath('documents') needs the app to be ready
      save: (target, content) => remoteBackupStore().save(target, content),
      list: (target) => remoteBackupStore().list(target),
      read: (target, name) => remoteBackupStore().read(target, name),
      remove: (target, name) => remoteBackupStore().remove(target, name),
      prune: (target, justMade) => remoteBackupStore().prune(target, justMade)
    }
  }
});
let backupStore = null;
function remoteBackupStore() {
  if (!backupStore) backupStore = createBackupStore({ root: remoteBackupRoot() });
  return backupStore;
}

const remoteFileIpc = registerRemoteFileIpc({
  ipcMain,
  docs: remoteDocuments,
  createWindow: createRemoteFileWindow,
  // Followed logs stop while the app is locked
  isLocked: () => isAppLocked,
  // The container log window opens from the main window's panel, for a container it listed
  fromMainWindow: (event) => fromMainWindow(event),
  isKnownContainer: (sessionId, name) => containers.isKnown(sessionId, name),
  resolveLocal: (root, relative) => localRoots.resolveInside(root, relative),
  revealLocal: (file) => shell.showItemInFolder(file),
  openOfficeFile: (file) => shell.openPath(file),
  openFolder: async (dir) => {
    await fs.promises.mkdir(dir, { recursive: true });
    const failure = await shell.openPath(dir);
    if (failure) throw new Error(failure);
  }
});

ipcMain.handle('local-file-choose', async (event) => {
  const allowed = () => !isAppLocked && fromMainWindow(event) && event.senderFrame && event.senderFrame === event.sender.mainFrame;
  if (!allowed()) return { ok: false, error: '본창에서 잠금을 해제해 주세요.' };
  try {
    const chosen = await dialog.showOpenDialog(mainWindow, { title: '로컬 파일 열기', properties: ['openFile'] });
    if (chosen.canceled) return { ok: true };
    if (!allowed()) return { ok: false, error: '본창에서 잠금을 해제해 주세요.' };
    const { resolveLocalPreviewPath } = require('./src/agentChat/localPreview.js');
    const file = await resolveLocalPreviewPath(chosen.filePaths[0]);
    if (!file.stat.isFile() || !allowed()) return { ok: false, error: '이 PC의 파일을 선택해 주세요.' };
    const { EDIT_MAX_BYTES } = require('./src/localFiles/localRead.js');
    return remoteFileIpc.openLocalFile(file.path, '이 PC', { previewText: file.stat.size > EDIT_MAX_BYTES });
  } catch {
    return { ok: false, error: '이 PC의 파일을 열지 못했습니다.' };
  }
});

// ==================== Disk index ("이 PC 전체" file name search) ====================
// docs/plan/2026-12-01-disk-index-service.md: names from the ezshell-indexer service, through its bridge
{
  const { createDiskIndexClient } = require('./src/diskIndex/client.js');
  const { createDiskIndexSetup, indexerPath } = require('./src/diskIndex/setup.js');
  const { registerDiskIndexIpc } = require('./src/diskIndex/ipc.js');
  // Unpackaged, this bundle runs from out/main: the cargo output is under the repository two folders up
  const exePath = indexerPath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: path.join(__dirname, '..', '..') });
  const diskIndexClient = createDiskIndexClient({ exePath });
  registerDiskIndexIpc({
    ipcMain,
    // Also the search panel over another program, while it is open
    fromMainWindow: (event) => fromMainWindow(event) || diskSearchWindow.owns(event),
    onElevating: (elevating) => diskSearchWindow.hold(elevating),
    isLocked: () => isAppLocked,
    client: diskIndexClient,
    setup: createDiskIndexSetup({ exePath }),
    isRecentAgentEdit: agentFileOwners.isRecentAgentEdit,
    reveal: (file) => shell.showItemInFolder(file),
    classify: (target) => require('./src/diskIndex/openTarget.js').classifyLocalPath(target),
    // The same file window as Windows Explorer's "ezShell로 열기" (openExplorerFiles)
    openFile: async (file) => {
      const { EDIT_MAX_BYTES } = require('./src/localFiles/localRead.js');
      const { size } = await fs.promises.stat(file);
      return remoteFileIpc.openLocalFile(file, '이 PC', { previewText: size > EDIT_MAX_BYTES });
    },
    openFolder: async (dir) => {
      const failure = await shell.openPath(dir);
      if (failure) throw new Error(failure);
    }
  });
  app.on('will-quit', () => diskIndexClient.close());
}

const pendingExplorerFiles = new Set(explorerFile ? [explorerFile] : []);
let openingExplorerFiles = false;

async function openExplorerFiles() {
  if (!mainWindowRevealed || isAppLocked || isInstallingOnQuit() || openingExplorerFiles || !pendingExplorerFiles.size) return;
  openingExplorerFiles = true;
  try {
    const { resolveExplorerFile } = require('./src/localFiles/explorerOpen.js');
    for (const requested of pendingExplorerFiles) {
      if (isAppLocked || isInstallingOnQuit()) break;
      const file = await resolveExplorerFile(requested);
      if (isAppLocked || isInstallingOnQuit()) break;
      pendingExplorerFiles.delete(requested);
      const result = file && remoteFileIpc.openLocalFile(file.path, '이 PC', { previewText: file.previewText });
      if (!result?.ok) {
        dialog.showErrorBox('ezShell로 열기', result?.error ?? '이 PC의 파일을 찾거나 열 수 없습니다.');
      }
    }
  } finally {
    openingExplorerFiles = false;
  }
}

if (isWindows) {
  app.on('second-instance', (_event, _args, _cwd, data) => {
    if (isInstallingOnQuit()) return;
    const requested = data?.explorerFile;
    if (typeof requested === 'string' && requested && pendingExplorerFiles.size < 20) {
      pendingExplorerFiles.add(requested);
    }
    if (!requested || isAppLocked) {
      if (mainWindow?.isDestroyed()) createWindow();
      else if (mainWindowRevealed) revealMainWindow();
    }
    void openExplorerFiles();
  });
}

// ==================== DB 클라이언트 창 ====================
// One window per database connection, reached through a channel of the tab's SSH connection
// (no port is opened on this PC). Read-only; see src/dbClient.

const dbDiscovery = createDiscoveryCache();
// Oracle's client libraries for servers older than 12.1: installed by the user from the account
// dialog (downloaded from Oracle, checked, kept in the app's data folder). See src/dbClient/oracleClient.js.
const oracleClient = require('./src/dbClient/oracleClient.js').createOracleClientManager({ baseDir: path.join(userDataPath, 'oracle-client') });
const dbConnections = createDbConnections({
  oracleClient: () => oracleClient.location(),
  openStream: (sessionId, host, port) => new Promise((resolve, reject) => {
    const session = sshConnections.get(sessionId);
    if (!session || !session.conn) return reject(Object.assign(new Error('no connection'), { code: 'NO_CONNECTION' }));
    session.conn.forwardOut('127.0.0.1', 0, host, port, (err, stream) => (err ? reject(err) : resolve(stream)));
  })
});
const dbIpc = registerDbIpc({
  ipcMain,
  connections: dbConnections,
  // Once per connection (a reconnected tab is looked at again); a tab without a connection has none
  discover: async (sessionId) => {
    const session = sshConnections.get(sessionId);
    return session && session.conn ? dbDiscovery.discover(session.conn) : [];
  },
  createWindow: createDbWindow,
  isLocked: () => isAppLocked,
  // Discovery and opening come only from the main window, which holds the sessions
  isMainWindow: (senderId) => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.id === senderId)
});

// ==================== Local terminal tabs ====================
// Shells of this PC (src/localShell.js). Only the main window opens and drives them.
const fromMainWindow = (event) => Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents);
const desktopCapturer = hiddenTestWindows ? { getSources: async () => [] } : electron.desktopCapturer;
// The two windows shown over another program, on its monitor: each has the page and preload of its name
const programOverlay = (name) => ({
  ipcMain, BrowserWindow,
  getWindow: () => mainWindow,
  getDisplay: (point, owner) => point
    ? electron.screen.getDisplayNearestPoint(electron.screen.screenToDipPoint(point))
    : electron.screen.getDisplayMatching(owner.getBounds()),
  isLocked: () => isAppLocked,
  focusWindow: win => globalDoubleTab.focusOverview(win.getNativeWindowHandle()),
  preload: path.join(__dirname, `../preload/${name}.js`),
  loadPage: win => {
    const url = process.env.ELECTRON_RENDERER_URL ||
      ((process.env.NODE_ENV === 'development' || process.argv.includes('--dev')) ? DEV_RENDERER_URL : null);
    return url ? win.loadURL(new URL(`${name}.html`, url).href)
      : win.loadFile(path.join(__dirname, `../renderer/${name}.html`));
  }
});
const workOverview = require('./src/ipc/workOverview.js').registerWorkOverviewIpc(programOverlay('work-overview'));
const diskSearchWindow = require('./src/ipc/diskSearchWindow.js').registerDiskSearchWindow(programOverlay('disk-search'));
let shortcutRecorder = null;
ipcMain.on('shortcut-recording', (event, recording) => {
  if (!fromMainWindow(event) || event.senderFrame !== event.sender.mainFrame || typeof recording !== 'boolean') return;
  shortcutRecorder = !isAppLocked && recording ? event.sender : null;
  globalDoubleTab.setEnabled(!isAppLocked && !shortcutRecorder);
});
const { imagePreview } = require('./src/agentChat/imageDrafts.js');
// The quick work picker's layout view asks the window where each local shell sits in its tabs (only the window
// knows the panes). No answer within 800ms (locked, busy, reloading): the picker shows the list only.
const paneMapWaiting = new Map();
let paneMapRequests = 0;
ipcMain.on('local-pane-map-reply', (event, id, tabs) => {
  if (!fromMainWindow(event) || event.senderFrame !== event.sender.mainFrame) return;
  const answer = paneMapWaiting.get(id);
  if (answer) answer(tabs);
});
function localPaneMap() {
  if (isAppLocked || !mainWindow || mainWindow.isDestroyed()) return Promise.resolve(null);
  const id = ++paneMapRequests;
  return new Promise(resolve => {
    const done = tabs => {
      clearTimeout(timer);
      paneMapWaiting.delete(id);
      resolve(tabs);
    };
    const timer = setTimeout(done, 800, null);
    paneMapWaiting.set(id, done);
    mainWindow.webContents.send('local-pane-map-request', id);
  });
}
// The picker's favorite projects and the last place sent to, shared by the capture's 바로작업 and 복사한 내용 보내기:
// one object, so the two never overwrite each other's file with what they each read first
const captureTargets = require('./src/quickCapture.js').createCaptureTargets(path.join(userDataPath, 'quick-capture-targets.json'));
const windowsCapture = process.platform === 'win32' && !hiddenTestWindows
  ? require('./src/quickCaptureWin.js').createWindowsCapture() : null;
if (windowsCapture) void app.whenReady().then(() => windowsCapture.warm());
const quickCapture = require('./src/quickCapture.js').createQuickCapture({
  BrowserWindow,
  clipboard,
  ClipboardItem,
  desktopCapturer,
  nativeImage: require('electron').nativeImage,
  getDisplay: () => {
    const { screen } = require('electron');
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  },
  // Every display gets an overlay; the region is chosen on any of them (2026-12-01 user request)
  getDisplays: () => require('electron').screen.getAllDisplays(),
  readScreens: windowsCapture && ((displays, signal) => windowsCapture.capture(
    displays.map(display => electron.screen.dipToScreenRect(null, display.bounds)), signal
  )),
  isAvailable: () => process.platform === 'win32' && !isAppLocked && mainWindow && !mainWindow.isDestroyed()
    && !(mainWindow.isFocused() && shortcutRecorder === mainWindow.webContents),
  pausePointerEffects: () => globalPointerEffects.pauseForCapture(BrowserWindow.getAllWindows()
    .filter(win => win.isVisible() && !win.isMinimized())
    .map(win => win.webContents)
    .filter(contents => navigationGuard.isAllowedNavigation(contents.getURL(), rendererNavigation))),
  listAgents: () => agentMessages.snapshot().agents
    .filter(agent => agent.active && localShells?.chatAgentId(agent.shellId) === agent.id)
    .map(({ id, shellId, kind, cwd, role, status }) => ({ id, shellId, kind, cwd, role, status })),
  repoFolders: localGit.repoFolders,
  paneMap: localPaneMap,
  // The picker's favorite projects and the last place a capture went (2026-11-29 user request)
  targets: captureTargets,
  storeAttachment: image => ({ preview: imagePreview(image), file: localTerminalClipboard.storeImage(image) }),
  // A capture of ezShell itself keeps a few lines of its state (versions, agents, recent errors) in the log folder
  // for a bug report (설정 > 진단 정보), not in the request: the chat does not need it (2026-11-28 user request).
  // The windows are measured before the capture overlay opens.
  appWindowRects: () => BrowserWindow.getAllWindows().filter(win => !win.isDestroyed() && win.isVisible() && !win.isMinimized())
    .map(win => win.getBounds()),
  sendCapture: async (target, comment, attachments, available, aboutApp, forceToken) => {
    if (aboutApp) keepCaptureState();
    return agentChatIpc.sendCapture(target, comment, attachments, available, forceToken);
  },
  sendNewCapture: async (kind, folder, parent, current, comment, attachments, aboutApp) => {
    if (aboutApp) keepCaptureState();
    return openAgentRequest({
      kind, folder, parent, current,
      codexMode: 'bypass',
      request: () => ({
        text: ['캡처 화면에 대한 요청입니다.', comment.trim(), '첨부한 화면 파일을 열어 확인해 주세요.',
          attachments().map(({ file }) => file).join('\n')].filter(Boolean).join('\n\n')
      })
    });
  },
  focusWindow: win => globalDoubleTab.focusCapture(win.getNativeWindowHandle()),
  onSent: ({ id }, newSession) => {
    if (newSession && !hiddenTestWindows) setImmediate(() => { if (!isAppLocked) revealMainWindow(); });
    try {
      if (!hiddenTestWindows && Notification.isSupported()) new Notification({
        title: 'ezShell 바로작업',
        body: newSession ? `${id} 새 세션에 캡처 요청을 등록했습니다.` : `${id}에 캡처를 보냈습니다.`
      }).show();
    } catch { /* The chat submission has already succeeded. */ }
  },
  onError: () => {
    if (!hiddenTestWindows && Notification.isSupported()) new Notification({ title: 'ezShell 영역 캡처', body: '화면을 캡처하지 못했습니다.' }).show();
  }
});
// The external shortcut reports the foreground program's position to the overview overlay.
const globalDoubleTab = require('./src/globalDoubleTab.js').createGlobalDoubleTab({
  allowNativeHook: !hiddenTestWindows,
  onSearch: (mode, point) => {
    if (isAppLocked || shortcutRecorder || !mainWindow || mainWindow.isDestroyed()) return;
    // The PC search needs nothing of the main window: it shows over the program in front
    if (mode === 'disk') { diskSearchWindow.open(point); return; }
    revealMainWindow();
    globalDoubleTab.focusOverview(mainWindow.getNativeWindowHandle());
    mainWindow.webContents.focus();
    mainWindow.webContents.send('global-project-search', mode);
  },
  onCapture: released => { void quickCapture.start({ released }).finally(() => globalDoubleTab.endCapture()); },
  // Esc right after the hotkey drops only this capture: earlier ones of the run stay with their strip
  onCaptureCancel: () => quickCapture.cancelCapture(),
  onOverview: point => workOverview.open(point)
});
setInterval(() => globalDoubleTab.setEnabled(!isAppLocked && Boolean(mainWindow) && !mainWindow.isDestroyed()
  && shortcutRecorder !== mainWindow.webContents), 1000).unref();
// The binding from settings > 키보드 단축키: key names only, checked by overviewKeySpec before the helper sees numbers
ipcMain.on('work-overview-key', (event, keys) => {
  if (fromMainWindow(event) && event.senderFrame === event.sender.mainFrame) globalDoubleTab.setOverviewKey(keys);
});
ipcMain.on('project-disk-key', (event, keys) => {
  if (!isAppLocked && fromMainWindow(event) && event.senderFrame === event.sender.mainFrame) globalDoubleTab.setDiskKey(keys);
});
ipcMain.on('quick-capture-keys', (event, keys) => {
  if (!isAppLocked && fromMainWindow(event) && event.senderFrame === event.sender.mainFrame) globalDoubleTab.setCaptureKeys(keys);
});
ipcMain.on('quick-capture-start', (event) => {
  if (!isAppLocked && fromMainWindow(event) && event.senderFrame === event.sender.mainFrame) void quickCapture.start();
});
app.on('will-quit', () => {
  globalDoubleTab.stop();
  quickCapture.cancel();
  windowsCapture?.stop();
  globalPointerEffects.stop();
  globalPointer.stop();
});
// 설정 > 포인터 모양 > 다른 프로그램에서도 쓰기 (Windows): the main window sends its pointers as PNGs, checked
// in src/globalPointer.js before a helper puts them in place of the system's. Screen tests never start it.
const allowNativePointer = !['0', '1'].includes(process.env.EZSHELL_TEST_HIDDEN_WINDOWS);
const globalPointer = require('./src/globalPointer.js').createGlobalPointer({
  folder: path.join(userDataPath, 'pointer-cursors'), allowNative: allowNativePointer,
  onPress: () => globalPointerEffects.onPress(),
  onNotificationState: state => globalPointerEffects.onNotificationState(state)
});
const globalPointerEffects = require('./src/globalPointerEffects.js').createGlobalPointerEffects({
  BrowserWindow, getScreen: () => electron.screen, allowNative: allowNativePointer,
  preload: path.join(__dirname, '../preload/pointer-effects.js'), setWatching: globalPointer.setWatching,
  loadPage: win => {
    const url = process.env.ELECTRON_RENDERER_URL ||
      ((process.env.NODE_ENV === 'development' || process.argv.includes('--dev')) ? DEV_RENDERER_URL : null);
    return url ? win.loadURL(new URL('pointer-effects.html', url).href)
      : win.loadFile(path.join(__dirname, '../renderer/pointer-effects.html'));
  }
});
globalPointer.recover();
ipcMain.handle('pointer-system-apply', (event, request) =>
  fromMainWindow(event) && event.senderFrame === event.sender.mainFrame ? globalPointer.apply(request) : false);
ipcMain.handle('pointer-system-restore', (event) => {
  if (fromMainWindow(event) && event.senderFrame === event.sender.mainFrame) globalPointer.restore();
});
ipcMain.handle('pointer-effects-configure', (event, request) =>
  !isAppLocked && fromMainWindow(event) && event.senderFrame === event.sender.mainFrame && globalPointerEffects.configure(request));
const sendToLocalWindow = (channel, payload) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
};
let localShells = null;
// The session host: local shells live in a process started from a copy of the runtime outside the install
// folder, so they go on while the app restarts to install an update (src/sessionHost/,
// docs/plan/2026-11-26-sessions-survive-update.md). Windows only; elsewhere shells stay in the app.
const SESSION_KEEP_MS = 3 * 60 * 1000;
const sessionRuntime = require('./src/sessionHost/runtimeCopy.js').createRuntimeCopy({
  packaged: app.isPackaged,
  execPath: process.execPath,
  mainDir: __dirname,
  // node-pty is unpacked from app.asar (its native files must be real files)
  ptyDir: path.dirname(require.resolve('node-pty/package.json')).replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`),
  localAppData: process.env.LOCALAPPDATA
});
const sessionHostClient = require('./src/sessionHost/client.js');
const sessionHost = sessionHostClient.createSessionHostClient({
  stateFolder: userDataPath,
  // `npm run dev` shares the installed app's user data folder: with the same state file it took over the
  // installed app's host and every shell ended with the dev run (2026-11-27 user report)
  stateName: app.isPackaged ? sessionHostClient.STATE_FILE : sessionHostClient.DEV_STATE_FILE,
  runtime: () => sessionRuntime.current()
});
/** At start: the host (taking back one an earlier app kept), then the shells it kept */
// The window asks for the shells to take back (and the kept layout) once it is unlocked; with an automatic
// unlock that can come before the session host was found, and the window then offered the kept tabs again
// as new ones (2026-11-26 user report: every session twice, chats back as terminals). It waits for the start.
let sessionHostStarting = null;
// The shells the session host brought back at this start: the handed-over agents of any other shell are retired
let keptShellIds = [];
const SESSION_HOST_WAIT_MS = 15000;
function sessionHostStarted() {
  if (!sessionHostStarting) return Promise.resolve();
  let timer;
  return Promise.race([sessionHostStarting, new Promise(resolve => { timer = setTimeout(resolve, SESSION_HOST_WAIT_MS); })])
    .finally(() => clearTimeout(timer));
}
async function startSessionHost() {
  // Screen-test apps that replace node-pty's spawn in this process (e2e/support/*App.js)
  if (process.env.EZSHELL_TEST_NO_SESSION_HOST === '1') return;
  await sessionRuntime.prepare();
  // Screen tests only: the host found late (a slow copy, a busy PC) while the window is already unlocked
  const testDelay = app.isPackaged ? 0 : Number(process.env.EZSHELL_TEST_SESSION_HOST_DELAY_MS) || 0;
  if (testDelay > 0) await new Promise(resolve => setTimeout(resolve, Math.min(testDelay, 30000)));
  if (!(await sessionHost.start())) return;
  const kept = sessionHost.takeAdoptable();
  if (kept.length > 0) keptShellIds = getLocalShells().adopt(kept);
  // Run preset servers the app before the update handed over: their scratch is kept at once (the start's reap
  // waits for this function), then each run is checked against its saved preset and taken back or ended.
  const keptRuns = kept.length > 0 ? getLocalShells().takeKeptDevelopment() : [];
  if (keptRuns.length > 0) {
    runPresets.holdKeptScratch(keptRuns);
    void Promise.allSettled(keptRuns.map(adoptKeptRun));
  }
}
async function adoptKeptRun(record) {
  let task;
  try {
    task = await runPresets.adoptRun(record);
    getLocalShells().adoptDevelopment(record.id, task);
  } catch (error) {
    console.warn('[runPresets] Could not take back a run after the update:', error.message);
    getLocalShells().dropKeptDevelopment(record.id);
    if (task) {
      task.onEvent({ type: 'closed', shellId: record.id, wasRunning: false });
      await task.cleanup?.();
    }
  }
}
const agentBridgeFile = path.join(userDataPath, 'agent-message-connection');
const claudeRoot = require('./src/agentHistory/history.js').agentRoots(process.env, require('os').homedir()).claude;
const claudeProfiles = require('./src/agentChat/claudeProfiles.js').createClaudeProfiles(userDataPath);
// Claude's 5-hour and weekly windows over time: the chat view's percent per question (its transcript has none)
const { createLimitHistory } = require('./src/agentChat/limitHistory.js');
const claudeLimitHistories = new Map();
// An update's handover for the agents that outlive the app in the session host (src/ipc/agentHandoff.js):
// the pipe and folder their CLIs keep are listened on again at start, the rest comes back after the unlock
const agentHandoff = require('./src/ipc/agentHandoff.js');
const agentHandoffFiles = { file: path.join(userDataPath, 'agent-handoff.json'), endpointFile: path.join(userDataPath, 'agent-handoff-endpoint.json') };
const { urgentPrompt } = require('./src/ipc/agentInboxPrompts.js');
// Agent messages kept on disk, encrypted with the master password, one file a day (docs/plan/2026-11-29-agent-message-storage.md)
const agentMessageStore = require('./src/ipc/agentMessageStore.js').createAgentMessageStore({ dir: path.join(userDataPath, 'agent-messages') });
// The project of a message: the repository (main checkout) of the sender's folder, else the recipient's
const messageProjects = new Map();
function messageProjectOf(cwd) {
  if (typeof cwd !== 'string' || !cwd) return Promise.resolve(null);
  if (!messageProjects.has(cwd)) {
    messageProjects.set(cwd, require('./src/agentProjects.js').projectFolder(cwd, localGit.repoFolders)
      .catch(() => cwd)
      .then(folder => ({ key: path.normalize(folder).toLowerCase(), name: path.basename(folder) || folder })));
  }
  return messageProjects.get(cwd);
}
// A message's project is looked up once, at its first save: its later changes (read, answered) wait for the same
// lookup, so they are stored in order and keep that project even when the sender has closed meanwhile
const messageProjectOfId = new Map();
function saveAgentMessage(message, { fromCwd, toCwd }) {
  let lookup = messageProjectOfId.get(message.id);
  if (!lookup) {
    lookup = messageProjectOf(fromCwd ?? toCwd);
    messageProjectOfId.set(message.id, lookup);
    if (messageProjectOfId.size > 20000) messageProjectOfId.delete(messageProjectOfId.keys().next().value);
  }
  void lookup.then(project => {
    agentMessageStore.put(project ? { ...message, project } : message);
  });
}
// Trimmed to the count and the days the user set: after the unlock and once a day (this run's waiting mail stays)
function trimAgentMessages() {
  if (!isAppLocked && agentMessageStore.loaded()) {
    const kept = agentMessages.keptMessageIds();
    agentMessageStore.prune(id => kept.has(id));
  }
}
setInterval(trimAgentMessages, 24 * 60 * 60 * 1000).unref();
function openAgentMessageStore() {
  void agentMessageStore.unlock(currentMasterPassword).then(trimAgentMessages).catch(() => {});
}
const agentMessages = require('./src/ipc/agentMessages.js').createAgentMessages({
  messageLimit: () => agentMessageStore.settings().limit,
  onMessageSaved: saveAgentMessage,
  // The agents' message MCP, hooks and status lines start from the runtime copy outside the install folder
  agentRuntime: () => sessionRuntime.current(),
  handoffEndpoint: agentHandoff.readHandoffEndpoint(agentHandoffFiles),
  notify: (channel, payload) => {
    if (channel === 'agent-usage' && payload?.usage?.agent === 'claude') {
      const profile = localShells?.claudeProfileOf(payload.shellId) ?? 'default';
      if (!claudeLimitHistories.has(profile)) claudeLimitHistories.set(profile, createLimitHistory());
      claudeLimitHistories.get(profile).record(payload.usage);
    }
    sendToLocalWindow(channel, payload);
    if (channel === 'agent-messages-state') browserReview?.updateAgents();
  },
  isLocked: () => isAppLocked,
  onInboxChanged: id => localShells?.wakeInbox(id),
  // send_message with urgent: true. The fixed line naming the message goes through the chat send path, which
  // also types while the agent works (the bell's path). Only the chat agent of that local shell.
  onUrgentMessage: ({ shellId, agentId, messageId }) => {
    const agent = localShells?.agentOf(shellId);
    if (!agent || !['claude', 'codex'].includes(agent.kind) || localShells.chatAgentId(shellId) !== agentId) return;
    localShells.chatSend(shellId, urgentPrompt(messageId)).catch(() => { /* The normal notice still announces it. */ });
  },
  onInboxRead: id => localShells?.confirmStopDelivery(id),
  onAgentHook: (shellId, agentId, event, options) => {
    const accepted = localShells?.reportAgentHook(shellId, agentId, event, options);
    const cwd = accepted && agentMessages.agentInfo(agentId)?.cwd;
    if (cwd) agentFileOwners.hook(agentId, { kind: event.kind, cwd, report: event });
    return accepted;
  },
  inspectLocalAgent: (shellId, agentId) => localShells?.inspectAgent(shellId, agentId),
  runPresetTool: (id, request, allowed, signal) => runPresets.agentTool(id, request, allowed, signal),
  browserAgentTool: (id, request, allowed, signal) => browserReview.agentTool(id, request, allowed, signal),
  onEscalate: alertAgentEscalation,
  bindLocalAgent: request => localShells?.bindAgentProcess(request),
  reportLocalAntigravity: request => localShells?.reportAntigravityStatus(request),
  bridgeFile: agentBridgeFile,
  roleFile: path.join(userDataPath, 'agent-roles.json'),
  codexHookTrustFile: path.join(userDataPath, 'codex-hook-mode')
});
/**
 * After the unlock: the agents of the app before the update, on the pipe this app took over at start. The
 * handles the session host's shells took before the unlock (agentMessages adopt) get their agents. Nothing to take, or
 * a record that cannot be opened: the agents register anew, as before.
 */
function restoreAgentHandoff() {
  if (!agentMessages.awaitingHandoff()) return;
  agentMessages.importHandoff(agentHandoff.takeAgentHandoff({ ...agentHandoffFiles, masterPassword: currentMasterPassword }));
  // Agents whose shells did not come back (a new session host, a shell that ended) end once the host's start
  // is over: the whole start, not the window's 15-second wait, so a shell adopted late keeps its agent
  void (sessionHostStarting ?? Promise.resolve()).then(() => agentMessages.retireLostShells(keptShellIds));
}
const localTerminalClipboard = require('./src/ipc/localTerminalClipboard.js').createLocalTerminalClipboard(clipboard, nativeImage);
async function selectAgentImages(title) {
  const { filePaths, canceled } = await dialog.showOpenDialog(mainWindow, {
    title,
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '이미지', extensions: ['png', 'jpg', 'jpeg'] }]
  });
  return canceled ? [] : filePaths;
}
const browserReview = require('./src/ipc/browserReview.js').registerBrowserReview({
  fromMainWindow: event => !isAppLocked && fromMainWindow(event),
  resolveWorkspaceRoot: root => localRoots.resolveRoot(root),
  fromTerminalWindow: event => !isAppLocked && Array.from(terminalWindows.values()).some(win => !win.isDestroyed() && win.webContents === event.sender),
  fromDocumentPreviewWindow: event => remoteFileIpc.owns(event),
  fromRocketChatWindow: event => rocketChatWindow.owns(event),
  getWindow: () => mainWindow,
  userDataPath,
  getMasterPassword: () => isAppLocked ? null : currentMasterPassword,
  isLocked: () => isAppLocked,
  getBrowserAgent: agentMessages.browserAgent,
  getWaitingBrowserAgent: id => agentMessages.browserAgent(id, { includeSleeping: true }),
  deliverBrowserHelp: agentMessages.sendBrowserHelpNotice,
  interruptBrowserAgent: shellId => Boolean(shellId && localShells?.interruptAgent(shellId)),
  // An edit request in the inbox while the agent's composer holds the user's text: the browser says so and can
  // force the notice in, erasing that text (the chat view's 강제로 보내기, Claude only; 2026-11-29 user request)
  inboxDraftOf: shellId => Boolean(localShells?.inboxHasDraft(shellId)),
  forceNotifyReview: async (shellId, agentId, messageId) => {
    const { messagePrompt } = require('./src/ipc/agentInboxPrompts.js');
    const { chatSendResult } = require('./src/agentChat/ipc.js');
    if (isAppLocked || localShells?.chatAgentId(shellId) !== agentId) return { ok: false, error: '에이전트가 종료되었거나 바뀌었습니다.' };
    // Already read or answered: nothing to announce
    if (!agentMessages.unhandledFor(shellId).includes(messageId)) return { ok: true };
    const prompt = messagePrompt(messageId);
    // The user pressed 강제로 알리기: the offer and its use come in one go, on the same composer
    const first = await localShells.chatSend(shellId, prompt, undefined, undefined, undefined, { offerForce: true });
    if (first.ok || !first.forceToken || isAppLocked) return chatSendResult(first);
    return chatSendResult(await localShells.chatSend(shellId, prompt, undefined, undefined, undefined, { forceToken: first.forceToken }));
  },
  listAgents: () => agentMessages.snapshot().agents
    .filter(agent => agent.active && (agent.mcpConnected || agent.sleeping) && localShells?.isRunning(agent.shellId))
    .map(({ id, kind, cwd, status }) => ({ id, kind, cwd, status })),
  // The element request offers first the agents of the project a tab was opened from (src/agentProjects.js)
  repoFolders: localGit.repoFolders,
  shellFolder: shellId => localShells?.list().find(entry => entry.id === shellId && !entry.exited)?.cwd ?? null,
  sendMessage: agentMessages.sendAsUser,
  openAgentRequest,
  clipboard: localTerminalClipboard,
  selectImages: () => selectAgentImages('수정 요청에 이미지 첨부'),
  openExternal: url => shell.openExternal(url)
});
const { installAgentMessageMcp, externalClientEntry } = require('./src/ipc/agentMessageSetup.js');
const agentSetupInProgress = new Set();
ipcMain.handle('agent-message-mcp-setup', async (event, kind) => {
  if (!fromMainWindow(event) || isAppLocked) return { success: false, error: '먼저 잠금을 해제해 주세요.' };
  if (!['codex', 'claude'].includes(kind)) return { success: false, error: '지원하지 않는 실행 도구입니다.' };
  if (agentSetupInProgress.has(kind)) return { success: false, error: '이미 등록 중입니다.' };
  agentSetupInProgress.add(kind);
  try {
    const result = await installAgentMessageMcp(kind, { bridgeFile: agentBridgeFile, enableBridge: agentMessages.enableExternalBridge });
    return { success: true, result };
  } catch (error) {
    return { success: false, error: error.message };
  } finally {
    agentSetupInProgress.delete(kind);
  }
});
ipcMain.handle('agent-message-mcp-external', async (event, action) => {
  const fromUnlockedMain = () => !isAppLocked && fromMainWindow(event) && event.senderFrame && event.senderFrame === event.sender.mainFrame;
  const unlockError = { success: false, error: '먼저 잠금을 해제해 주세요.' };
  if (!fromUnlockedMain()) return unlockError;
  if (!['read', 'copy-command', 'copy-env'].includes(action)) return { success: false, error: '지원하지 않는 작업입니다.' };

  const { command, environment } = externalClientEntry(agentBridgeFile);
  if (action === 'read') return { success: true, environment };
  try {
    await agentMessages.enableExternalBridge();
    if (!fromUnlockedMain()) return unlockError;
    clipboard.writeText(action === 'copy-command' ? command : environment);
    return { success: true, environment };
  } catch {
    return { success: false, error: '외부 메시지 MCP 설정을 복사하지 못했습니다.' };
  }
});
function getLocalShells() {
  if (!localShells) {
    // Loaded on first use: a native module, and most runs of the app never open a local terminal
    const pty = require('node-pty');
    const { readClaudeSessions } = require('./src/agentChat/claudeSessions.js');
    localShells = createLocalShells({
      spawn: pty.spawn,
      send: sendToLocalWindow,
      agents: agentMessages,
      onInboxDraftBlocked: alertAgentEscalation,
      readClaudeSessions: async () => (await Promise.all([
        readClaudeSessions(claudeRoot),
        ...claudeProfiles.roots().map(({ id, root }) => readClaudeSessions(root)
          .then(sessions => sessions.map(session => ({ ...session, claudeProfileId: id }))))
      ])).flat(),
      claudeProfileRoot: claudeProfiles.rootFor,
      claudeBrowser: () => privateBrowserCommand(app.getApplicationNameForProtocol('https:')),
      host: sessionHost,
      runtimeExe: () => sessionRuntime.current()?.exe ?? null
    });
  }
  return localShells;
}

// Both desktop request composers use the native folder picker. A project or browser opener only
// suggests where to start the picker. Only the folder the user selects is used for the new shell.
async function openAgentRequest({ kind, folder, parent, current, request, codexMode }) {
  if (kind !== 'claude' && kind !== 'codex') return { ok: false, error: 'Claude Code 또는 Codex를 선택해 주세요.' };
  const allowed = () => !isAppLocked && !parent.isDestroyed() && current();
  const cancelled = { ok: false, cancelled: true };
  if (!allowed()) return cancelled;
  try {
    const suggested = typeof folder === 'string' && folder.length <= 4096 && isLocalFilePath(folder) && path.isAbsolute(folder)
      ? await localRoots.resolveRoot(folder).catch(() => undefined) : undefined;
    const defaultPath = isLocalFilePath(suggested) ? suggested : undefined;
    if (!allowed()) return cancelled;
    const chosen = await dialog.showOpenDialog(parent, {
      title: '새 세션의 작업 폴더 선택', defaultPath, properties: ['openDirectory']
    });
    if (chosen.canceled || !allowed()) return cancelled;
    const selected = chosen.filePaths[0];
    const cwd = isLocalFilePath(selected) && path.isAbsolute(selected)
      ? await fs.promises.realpath(selected).catch(() => null) : null;
    if (!isLocalFilePath(cwd)) return { ok: false, error: '이 PC의 작업 폴더를 선택해 주세요.' };
    await agentMessages.ready();
    if (!allowed()) return cancelled;

    const message = request();
    const local = getLocalShells();
    const opened = local.open({ cwd, agent: kind, cols: 80, rows: 24 }, { codexMode });
    const agentId = local.chatAgentId(opened.id);
    try {
      agentMessages.sendToNewSession(opened.id, { ...message, to: agentId });
    } catch (error) {
      local.close(opened.id);
      throw error;
    }
    sendToLocalWindow('local-agent-request-opened', { ...opened, workspaceLabel: path.basename(cwd) || cwd });
    return { ok: true, agentId };
  } catch (error) {
    return { ok: false, error: error.code ? '새 에이전트 세션을 열 수 없습니다.' : error.message };
  }
}

const fromClaudeProfilesWindow = event => fromMainWindow(event) && !isAppLocked && event.senderFrame === event.sender.mainFrame;
for (const [channel, operation] of [['claude-profiles-list', claudeProfiles.list], ['claude-profile-save', claudeProfiles.save]]) {
  ipcMain.handle(channel, (event, request) => {
    if (!fromClaudeProfilesWindow(event)) return { success: false, error: '잠금 해제 후 본창에서 이용할 수 있습니다.' };
    try { return { success: true, profiles: operation(request) }; }
    catch (error) { return { success: false, error: error.code ? 'Claude 계정 설정을 저장할 수 없습니다.' : error.message }; }
  });
}
// The same conversation under another account, in the same pane (docs/plan/2026-11-27-claude-account-switch-in-place.md)
const claudeAccountSwitch = require('./src/agentChat/claudeAccountSwitch.js').createClaudeAccountSwitch({
  shells: () => getLocalShells(),
  profileRoot: (id, create) => claudeProfiles.rootFor(id, create),
  defaultRoot: claudeRoot
});
ipcMain.handle('claude-profile-switch-in-place', (event, request) => {
  if (!fromClaudeProfilesWindow(event)) return { success: false, error: '잠금 해제 후 본창에서 이용할 수 있습니다.' };
  try {
    const shellId = request?.shellId;
    const local = getLocalShells();
    const previousAgentId = typeof shellId === 'string' ? local.chatAgentId(shellId) : null;
    const { role } = agentMessages.snapshot().agents.find(agent => agent.id === previousAgentId) ?? {};
    const opened = claudeAccountSwitch.switchInPlace({ shellId, profileId: request?.profileId });
    // The new Claude is a new agent: it keeps the name the pane had
    const agentId = local.chatAgentId(opened.id);
    if (role && agentId) { try { agentMessages.setUserRole(agentId, role); } catch { /* the role stays with the old pane */ } }
    return { success: true, ...opened };
  } catch (error) {
    return { success: false, error: error.code ? 'Claude 계정을 바꿀 수 없습니다.' : error.message };
  }
});

ipcMain.handle('local-shell-open', async (event, size) => {
  if (!fromMainWindow(event)) return { success: false, error: '본창에서만 열 수 있습니다.' };
  if (isAppLocked) return { success: false, error: '먼저 잠금을 해제해 주세요.' };
  try {
    // Read beside the agent bridge below; a slow registry delays the shell at most FRESH_PATH_WAIT_MS
    const pathRead = Promise.race([freshPath.refresh(), new Promise(resolve => setTimeout(resolve, FRESH_PATH_WAIT_MS))]);
    // Resuming takes a key from the agent history list: the folder, agent and session id are the
    // ones main read from the transcript, never what the window sends
    const { resume, ...options } = size || {};
    if ((options.claudeProfileId !== undefined || options.reuseClaudeProfile !== undefined) && !fromClaudeProfilesWindow(event)) {
      return { success: false, error: '본창에서만 Claude 계정을 선택할 수 있습니다.' };
    }
    if (resume !== undefined) {
      let target = typeof resume === 'string' ? agentHistory.target(resume) : null;
      // Tabs opened again right after a restart: nothing has listed the transcripts yet
      if (!target && typeof resume === 'string') {
        await agentHistory.list().catch(() => {});
        if (!fromMainWindow(event) || isAppLocked) return { success: false, error: '먼저 잠금을 해제해 주세요.' };
        target = agentHistory.target(resume);
      }
      if (!target) return { success: false, error: '에이전트 기록을 새로 고친 뒤 다시 시도해 주세요.' };
      if (target.claudeProfileId && !fromClaudeProfilesWindow(event)) return { success: false, error: '본창에서만 Claude 계정을 선택할 수 있습니다.' };
      Object.assign(options, { cwd: target.cwd, agent: target.agent, resume: target.id, claudeProfileId: target.claudeProfileId });
    }
    if (['codex', 'claude', 'antigravity'].includes(options.agent)) {
      await agentMessages.ready();
      if (!fromMainWindow(event) || isAppLocked) return { success: false, error: '먼저 잠금을 해제해 주세요.' };
    } else {
      // A plain shell gets a shell token for the usage of a Claude typed into it; without the pipe it
      // opens all the same
      await agentMessages.ready().catch(() => {});
      if (!fromMainWindow(event) || isAppLocked) return { success: false, error: '먼저 잠금을 해제해 주세요.' };
    }
    if ((options.claudeProfileId !== undefined || options.reuseClaudeProfile !== undefined) && !fromClaudeProfilesWindow(event)) {
      return { success: false, error: '본창에서만 Claude 계정을 선택할 수 있습니다.' };
    }
    await pathRead;
    if (!fromMainWindow(event) || isAppLocked) return { success: false, error: '먼저 잠금을 해제해 주세요.' };
    return { success: true, ...getLocalShells().open(options) };
  } catch (err) {
    return { success: false, error: err.message };
  }
});
ipcMain.handle('sdk-chat', (event, id, action) => {
  if (isAppLocked || !fromMainWindow(event) || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) return null;
  return localShells?.sdkChat(id, action) ?? null;
});
ipcMain.handle('local-shell-attach', (event, id) => (fromMainWindow(event) && localShells ? localShells.attach(id) : null));
ipcMain.handle('local-shell-codex-hook-review', (event, id) =>
  fromMainWindow(event) && !isAppLocked ? localShells?.codexHookReview(id) ?? null : null
);
ipcMain.handle('local-shell-decline-codex-hooks', (event, id) =>
  fromMainWindow(event) && !isAppLocked && Boolean(localShells?.declineCodexHooks(id))
);
// A reloaded window has no tabs but the shells kept running: it takes them back (lib/localShellAdopt.ts)
ipcMain.handle('local-shell-list', async (event) => {
  if (!fromMainWindow(event) || isAppLocked) return [];
  await sessionHostStarted();
  return fromMainWindow(event) && !isAppLocked && localShells ? localShells.list() : [];
});
// Before the restart for an update: which shell sits in which pane, kept by the session host for the
// next window (the window checks it again when it reads it back, lib/localReloadLayout.ts)
ipcMain.handle('local-shell-keep-layout', (event, layout) => {
  if (fromMainWindow(event) && !isAppLocked && Array.isArray(layout)) sessionHost.setLayout(layout);
});
ipcMain.handle('local-shell-kept-layout', async (event) => {
  if (!fromMainWindow(event) || isAppLocked) return null;
  await sessionHostStarted();
  return fromMainWindow(event) && !isAppLocked ? sessionHost.takeKeptLayout() : null;
});
ipcMain.handle('local-shell-current-directory', (event, id) =>
  fromMainWindow(event) && !isAppLocked ? localShells?.currentDirectory(id) ?? null : null
);
ipcMain.handle('local-shell-working-agent', (event, ids) =>
  Boolean(fromMainWindow(event) && !isAppLocked && Array.isArray(ids) && ids.length <= 20 && localShells?.hasWorkingAgent(ids))
);
ipcMain.on('local-shell-write', (event, { id, data }) => { if (fromMainWindow(event)) localShells?.write(id, data); });
ipcMain.on('local-shell-composing', (event, { id, value }) => {
  if (fromMainWindow(event) && typeof value === 'boolean') localShells?.setComposing(id, value);
});
ipcMain.on('local-shell-resize', (event, { id, cols, rows }) => { if (fromMainWindow(event)) localShells?.resize(id, cols, rows); });
ipcMain.on('local-shell-close', (event, id) => { if (fromMainWindow(event)) localShells?.close(id, { keepRunPreset: true }); });
ipcMain.handle('local-shell-clipboard', async (event, id) => {
  const canPaste = () => fromMainWindow(event) && !isAppLocked && localShells?.isRunning(id);
  const empty = { success: true, text: '' };
  if (!canPaste()) return empty;
  try {
    const { text, image } = await localTerminalClipboard.read();
    if (!canPaste()) return empty;
    if (!image) return { success: true, text };
    if (localShells.pasteClipboardImage(id)) return empty;
    const decoded = await localTerminalClipboard.decodeImage(image);
    return canPaste() ? { success: true, text: localTerminalClipboard.saveImage(decoded) } : empty;
  } catch (error) {
    return { success: false, error: error.code ? '클립보드 이미지를 저장하지 못했습니다.' : error.message };
  }
});
app.on('will-quit', () => localTerminalClipboard.dispose());
app.on('will-quit', finishQuit);

function finishSessionQuit({ updating, keepShells }) {
  // End the trees that still use this install, and stop other CLIs from starting the shared bridge again.
  if (updating) agentMessages.pauseExternalBridge();
  const handingOver = keepShells && sessionHost.ready();
  if (handingOver) {
    // The host has acknowledged keep. Its shells wait for the new app while the other trees end.
    localShells?.handOver();
    sessionHost.release();
  } else {
    localShells?.closeAll({ killTrees: updating });
    sessionHost.shutdown();
  }
  // Their agents' registrations and inboxes go to the next app, sealed with the master password
  const handedOver = handingOver && agentHandoff.saveAgentHandoff({
    ...agentHandoffFiles, record: agentMessages.exportHandoff(), masterPassword: currentMasterPassword
  });
  agentMessages.stop({ handOver: handedOver });
}
// Diagnostics (docs/plan/2026-11-28-diagnostics.md): text for a bug report, without messages or secrets
const diagnostics = require('./src/ipc/diagnostics.js').createDiagnostics({
  appVersion: app.getVersion(),
  errorLog,
  agents: () => isAppLocked ? null : agentMessages.snapshot().agents.filter(agent => agent.active)
    .map(({ id, kind, role, status, statusSource, mcpConnected, sleeping }) => ({ id, kind, role, status, statusSource, mcpConnected, sleeping })),
  codexHookMode: () => {
    try { return fs.readFileSync(path.join(userDataPath, 'codex-hook-mode'), 'utf8').trim() || null; } catch { return null; }
  },
  shellCount: () => localShells ? localShells.list().filter(entry => !entry.exited).length : 0,
  // Screen tests put fake `claude`/`codex` first on PATH (e2e/support/localAgentApp.js): asking those for a
  // version would start a fake agent in the middle of a test
  ...(process.env.EZSHELL_TEST_AGENT_PROFILE ? { exec: (_command, _options, done) => done(new Error('screen test')) } : {})
});
// The CLI versions take a few seconds the first time: ask early so a capture does not wait for them
setTimeout(() => { void diagnostics.cliVersion('claude'); void diagnostics.cliVersion('codex'); }, 20_000).unref();
// A capture of ezShell itself: its state then goes to the log folder (diagnostics.recordCapture), the request does
// not wait for it
function keepCaptureState() {
  void diagnostics.recordCapture().catch(() => {});
}
// Also while locked (a lock screen problem is reported too): the report then leaves the agents out
const diagnosticsAllowed = event => fromMainWindow(event) && Boolean(event.senderFrame) && event.senderFrame === event.sender.mainFrame;
ipcMain.handle('diagnostics-report', async event => {
  if (!diagnosticsAllowed(event)) return { success: false, error: '본창에서 이용할 수 있습니다.' };
  try {
    return { success: true, ...await diagnostics.report() };
  } catch {
    return { success: false, error: '진단 정보를 만들지 못했습니다.' };
  }
});
ipcMain.handle('diagnostics-save', async event => {
  if (!diagnosticsAllowed(event)) return { success: false, error: '본창에서 이용할 수 있습니다.' };
  try {
    const { text } = await diagnostics.report();
    const day = new Date().toISOString().slice(0, 10);
    const chosen = await dialog.showSaveDialog(mainWindow, {
      title: '진단 정보 저장', defaultPath: path.join(app.getPath('downloads'), `ezshell-diagnostics-${day}.md`),
      filters: [{ name: '진단 정보', extensions: ['md', 'txt'] }]
    });
    if (chosen.canceled || !chosen.filePath) return { success: false, cancelled: true };
    await fs.promises.writeFile(chosen.filePath, text, 'utf8');
    return { success: true, path: chosen.filePath };
  } catch {
    return { success: false, error: '진단 정보를 저장하지 못했습니다.' };
  }
});
// The Explorer item "ezShell로 열기 (포터블)" for a portable copy (src/portableExplorerMenu.js): the installer writes
// the installed app's own item; a portable run offers this in 설정 > 터미널 and keeps it on its file when moved.
const portableExplorerMenu = require('./src/portableExplorerMenu.js').createPortableExplorerMenu({
  stateFile: path.join(userDataPath, 'portable-explorer-menu.json')
});
const portableMenuAllowed = event => diagnosticsAllowed(event) && !isAppLocked;
ipcMain.handle('portable-explorer-menu-status', async event => {
  if (!portableMenuAllowed(event)) return { success: false, error: '본창에서 이용할 수 있습니다.' };
  return { success: true, ...await portableExplorerMenu.status() };
});
ipcMain.handle('portable-explorer-menu-set', async (event, enabled) => {
  if (!portableMenuAllowed(event)) return { success: false, error: '본창에서 이용할 수 있습니다.' };
  if (typeof enabled !== 'boolean') return { success: false, error: '잘못된 요청입니다.' };
  try {
    return { success: true, ...await (enabled ? portableExplorerMenu.register() : portableExplorerMenu.unregister()) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});
void app.whenReady().then(() => portableExplorerMenu.refresh()).catch(() => {});
ipcMain.handle('diagnostics-open-logs', async event => {
  if (!diagnosticsAllowed(event)) return { success: false };
  await fs.promises.mkdir(errorLog.directory, { recursive: true }).catch(() => {});
  return { success: !(await shell.openPath(errorLog.directory)) };
});
ipcMain.handle('agent-messages-state', event =>
  fromMainWindow(event) && !isAppLocked ? agentMessages.snapshot() : null
);
// The messages panel scrolls back: this run's older messages, then earlier runs' (history only, no replies)
const messageCursor = value => value && typeof value === 'object' && typeof value.id === 'string' && value.id.length <= 100 &&
  Number.isFinite(value.sentAt) ? { id: value.id, sentAt: value.sentAt } : null;
const pageSize = value => Number.isInteger(value) ? Math.max(1, Math.min(500, value)) : 200;
ipcMain.handle('agent-messages-before', (event, before, limit) =>
  fromMainWindow(event) && !isAppLocked ? agentMessages.messagesBefore(messageCursor(before), pageSize(limit)) : null
);
ipcMain.handle('agent-messages-history', async (event, before, limit, search) => {
  if (!fromMainWindow(event) || isAppLocked) return null;
  await agentMessageStore.ready();
  if (isAppLocked) return null;
  return agentMessageStore.history({
    before: messageCursor(before), limit: pageSize(limit), live: agentMessages.liveMessageIds(),
    search: typeof search === 'string' ? search.slice(0, 200) : ''
  });
});
// 설정 > 에이전트 메시지: the count and days kept, the size, removal by project, before a date, or all
const messageFilter = value => {
  if (value?.all === true) return { all: true };
  if (typeof value?.project === 'string' && value.project && value.project.length <= 4096) return { project: value.project };
  if (Number.isFinite(value?.before) && value.before > 0) return { before: value.before };
  return null;
};
const messageStorageState = () => ({ settings: agentMessageStore.settings(), ...agentMessageStore.stats() });
const fromMainFrame = event => fromMainWindow(event) && Boolean(event.senderFrame) && event.senderFrame === event.sender.mainFrame;
ipcMain.handle('agent-message-storage', async event => {
  if (!fromMainFrame(event) || isAppLocked) return null;
  await agentMessageStore.ready();
  return isAppLocked ? null : messageStorageState();
});
ipcMain.handle('agent-message-storage-set', (event, next) => {
  if (!fromMainFrame(event) || isAppLocked || !next || typeof next !== 'object') return null;
  agentMessageStore.setSettings({
    ...(Number.isInteger(next.limit) ? { limit: next.limit } : {}),
    ...(Number.isInteger(next.retentionDays) ? { retentionDays: next.retentionDays } : {})
  });
  trimAgentMessages();
  return messageStorageState();
});
ipcMain.handle('agent-message-storage-count', (event, filter) => {
  const valid = messageFilter(filter);
  return fromMainFrame(event) && !isAppLocked && valid && agentMessageStore.loaded() ? agentMessageStore.count(valid) : null;
});
ipcMain.handle('agent-message-storage-remove', (event, filter) => {
  const valid = messageFilter(filter);
  if (!fromMainFrame(event) || isAppLocked || !valid || !agentMessageStore.loaded()) return null;
  // This run's mail still waiting for its recipient stays (it is still in their inbox)
  const kept = agentMessages.keptMessageIds();
  const removed = agentMessageStore.remove(valid, id => kept.has(id));
  return { removed, ...messageStorageState() };
});
const copiedTextAllowed = event => fromMainWindow(event) && Boolean(event.senderFrame) && event.senderFrame === event.sender.mainFrame && !isAppLocked;
// Seal integrations' secrets with the OS account, like the auto-unlock password.
const sealer = {
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  seal: text => safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text).toString('base64') : null,
  unseal: sealed => safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(sealed, 'base64')) : null
};
const rocketChat = require('./src/ipc/rocketChat.js').registerRocketChatIpc({
  ipcMain, userDataPath, loadFromFile, saveToFile, fromMainWindow, chatWindow: rocketChatWindow,
  isLocked: () => isAppLocked, sealer, fetchImpl: (...args) => electron.net.fetch(...args),
  chooseAttachmentSavePath: async (name, sender) => {
    const result = await dialog.showSaveDialog(BrowserWindow.fromWebContents(sender), {
      title: '로켓챗 첨부파일 저장', defaultPath: path.join(app.getPath('downloads'), name),
      properties: ['showOverwriteConfirmation']
    });
    return result.canceled ? null : result.filePath;
  },
  canSendToAgent: agentMessages.canReceiveUserMessage,
  listAgentRecipients: () => agentMessages.snapshot().agents.filter(agent => agent.active && agentMessages.canReceiveUserMessage(agent.id)),
  sendToAgent: async ({ to, text, folder, files }, allowed) => {
    await agentMessages.sendAsUserWithAttachments({ to, text, files }, allowed);
    if (typeof folder === 'string') captureTargets.remember(folder, to);
  },
  notify: (channel, payload, owner) => {
    if (isAppLocked) return;
    if (owner) {
      if (!owner.isDestroyed()) owner.send(channel, payload);
      return;
    }
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
    if (channel === 'rocketchat-unread') rocketChatWindow.notify(channel, payload);
  }
});
app.on('will-quit', () => rocketChat.clear());
ipcMain.handle('agent-message-send-copied-text', (event, to, text, folder) => {
  if (!copiedTextAllowed(event)) return { success: false, error: '메인 창에서 잠금을 해제해 주세요.' };
  if (typeof to !== 'string' || to === 'user') return { success: false, error: '받을 에이전트를 선택해 주세요.' };
  try {
    agentMessages.sendAsUser({ to, text });
    // The picker's project of that agent comes first next time (captureTargets checks the folder)
    if (typeof folder === 'string') captureTargets.remember(folder, to);
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});
// 복사한 내용 보내기 picks its recipient like the capture's 바로작업 (2026-11-30 user request): the active agents
// grouped by project (src/agentProjects.js), sharing favorites, the last place and the terminal layout
// The folders last listed: a star is taken only for one of them, as the capture picker does
let shownSendFolders = new Set();
const sendTargetsAllowed = event => copiedTextAllowed(event) || rocketChat.canOpenAgentPicker(event);
ipcMain.handle('agent-send-targets', async event => {
  if (!sendTargetsAllowed(event)) return { success: false, error: '메인 창에서 잠금을 해제해 주세요.' };
  try {
    const agents = agentMessages.snapshot().agents
      .filter(agent => agent.active && typeof agent.cwd === 'string' && agent.cwd)
      .map(({ id, shellId, kind, cwd, role, status }) => ({ id, shellId, kind, cwd, role, status }));
    const { captureProjects, cleanPaneMap, pickerProjects } = require('./src/quickCapture.js');
    const [grouped, tabs] = await Promise.all([captureProjects(agents, localGit.repoFolders), localPaneMap()]);
    if (!sendTargetsAllowed(event)) return { success: false, error: '메인 창에서 잠금을 해제해 주세요.' };
    const { projects, recent } = captureTargets.annotate(grouped);
    shownSendFolders = new Set(projects.map(project => project.folder));
    return {
      success: true,
      recent,
      view: captureTargets.view(),
      projects: pickerProjects(projects, cleanPaneMap(tabs)).map(({ folder, name, favorite, agents, terminals }) =>
        ({ folder, name, favorite, agents: agents.map(agent => agent.id), terminals }))
    };
  } catch {
    return { success: false, error: '에이전트 목록을 읽지 못했습니다.' };
  }
});
ipcMain.handle('agent-send-target-favorite', (event, folder, on) => {
  if (!sendTargetsAllowed(event) || typeof folder !== 'string' || typeof on !== 'boolean' || !shownSendFolders.has(folder)) return { success: false };
  captureTargets.favorite(folder, on);
  return { success: true };
});
ipcMain.handle('agent-send-target-view', (event, view) => {
  if (!sendTargetsAllowed(event) || (view !== 'list' && view !== 'layout')) return { success: false };
  captureTargets.setView(view);
  return { success: true };
});
ipcMain.handle('agent-hooks-configure', (event, config) => {
  if (!fromMainWindow(event) || isAppLocked) return { success: false };
  const result = agentMessages.configureHooks(config);
  if (result.success && config.enabled === false) localShells?.clearAgentHooks();
  return result;
});
ipcMain.handle('agent-message-set-role', (event, id, role) => {
  if (!fromMainWindow(event) || isAppLocked) return { success: false, error: '에이전트 역할을 변경할 수 없습니다.' };
  try {
    agentMessages.setUserRole(id, role);
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});
// Usage of the agents ezShell launched (status bar): Claude reports it from its status line over the
// agent pipe, Codex's comes from its session file. Numbers and the model name only.
const codexUsageWatcher = require('./src/ipc/codexUsageWatcher.js').createCodexUsageWatcher({
  agents: () => agentMessages.snapshot().agents.map(agent => ({
    ...agent, hookSessionId: agentMessages.hookSessionOf(agent.id), ...agentMessages.codexRoleContextOf(agent.id)
  })),
  setUsage: agentMessages.setUsage,
  setVerifiedSession: agentMessages.setVerifiedSession,
  setFreshRoleSession: agentMessages.setFreshCodexRoleSession,
  freshRoleEpoch: agentMessages.freshRoleEpoch,
  setTurnStatus: (shellId, agentId, sessionId, turn) => localShells?.setCodexTurnStatus(shellId, agentId, sessionId, turn)
});
codexUsageWatcher.start();
// Idle agents give back their memory, then sleep until they are needed (src/agentIdle.js; the window
// sends the settings). Prefer the running Claude's session file and require a verified Codex ID.
const agentIdle = require('./src/agentIdle.js').createAgentIdle({
  shells: {
    idleAgents: () => localShells?.idleAgents() ?? [],
    sleep: (id, options) => (localShells ? localShells.sleep(id, options) : Promise.resolve({ ok: false }))
  },
  // Screen tests only (a development run): a minute of idle time in milliseconds
  ...(!app.isPackaged && Number(process.env.EZSHELL_TEST_IDLE_MINUTE_MS) > 0
    ? { minuteMs: Number(process.env.EZSHELL_TEST_IDLE_MINUTE_MS), tickMs: 500 } : {}),
  sessionOf: (agent) => {
    if (!agent.agentId) return null;
    if (agent.kind === 'codex') return codexUsageWatcher.verifiedSessionOf(agent.agentId);
    return agent.sessionId ?? agentMessages.snapshot().agents.find(item => item.id === agent.agentId)?.resumeId ?? null;
  }
});
ipcMain.handle('agent-idle-configure', (event, config) => (fromMainWindow(event) ? agentIdle.configure(config) : null));
ipcMain.handle('local-shell-sleeping', event => (fromMainWindow(event) && !isAppLocked && localShells ? localShells.sleeping() : []));
ipcMain.handle('local-shell-wake', (event, id) => (fromMainWindow(event) && !isAppLocked && localShells ? localShells.wake(id) : { ok: false }));
ipcMain.handle('local-shell-stay-awake', (event, id) => Boolean(fromMainWindow(event) && !isAppLocked && localShells?.stayAwake(id)));
app.on('will-quit', () => agentIdle.stop());
ipcMain.handle('agent-usage-state', event => (fromMainWindow(event) && !isAppLocked ? agentMessages.usageSnapshot() : []));
const runtimes = require('./src/runtimes/index.js').createRuntimes({ userData: userDataPath });
require('./src/runtimes/ipc.js').registerRuntimesIpc({
  ipcMain, runtimes,
  canUse: event => Boolean(!isAppLocked && fromMainWindow(event) && event.senderFrame && event.senderFrame === event.sender.mainFrame),
  openExternal: url => shell.openExternal(url),
  chooseTomcatFolder: async () => {
    const result = await dialog.showOpenDialog(mainWindow, { title: 'Tomcat 6 설치 폴더 선택', properties: ['openDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  }
});
app.on('will-quit', () => runtimes.cancel());
const { createRunPresets, registerRunPresetIpc, withSubject } = require('./src/ipc/runPresets.js');
const { reapRunScratch, waitRunCleanup } = require('./src/ipc/runScratch.js');
const { closeTomcatBases } = require('./src/ipc/tomcatRun.js');
// After the session host's start: a server handed over by the app before an update keeps that app's scratch
void app.whenReady().then(() => sessionHostStarting).then(() => reapRunScratch(userDataPath)).catch(() => {});
const runPresets = createRunPresets({
  file: path.join(userDataPath, 'run-presets.json'),
  getShells: getLocalShells,
  getAgent: id => agentMessages.snapshot().agents.find(agent => agent.id === id && agent.mcpConnected),
  isLocked: () => isAppLocked,
  javaHomeOf: id => runtimes.javaHomeOf(id),
  listJdks: () => runtimes.list(),
  listTools: () => runtimes.listTools(),
  toolHomeOf: id => runtimes.listTools().some(entry => entry.id === id && entry.tool === 'tomcat') ? runtimes.toolHomeOf(id) : null,
  toolVersionOf: id => runtimes.listTools().find(entry => entry.id === id && entry.tool === 'tomcat')?.version,
  toolHomeFor: kind => {
    // listTools lists managed installations before discovered tools, including IntelliJ's Maven.
    for (const entry of runtimes.listTools()) {
      if (entry.tool !== kind || (!entry.managed && kind !== 'maven')) continue;
      const home = runtimes.toolHomeOf(entry.id);
      if (home) return home;
    }
    return kind === 'maven' ? require('./src/runtimes/apacheToolHome.js').findRegisteredIdeaMaven() : null;
  },
  enhancedJvmArgs: id => runtimes.enhancedJvmArgs?.(id) ?? null,
  sendState: state => sendToLocalWindow('run-preset-state', state),
  onHudRunsChanged: () => projectHud.runsChanged(),
  sendAsUser: agentMessages.sendAsUser,
  notifyCrash: (project, preset) => {
    if (hiddenTestWindows || !mainWindow || mainWindow.isDestroyed() || mainWindow.isFocused() || !flashMainWindow()) return;
    if (process.platform === 'win32' && Notification.isSupported()) {
      new Notification({ title: 'ezShell', body: `${project} · ${withSubject(preset)} 멈췄습니다` }).show();
    }
  }
});
const projectHud = require('./src/ipc/projectHud.js').registerProjectHudIpc({
  ipcMain, BrowserWindow, getScreen: () => electron.screen, icon: WINDOW_ICON,
  getOwner: () => mainWindow, isLocked: () => isAppLocked,
  preferencesFile: path.join(userDataPath, 'project-hud.json'),
  rendererFile: path.join(__dirname, '../renderer/project-hud.html'),
  preload: path.join(__dirname, '../preload/project-hud.js'),
  rendererUrl: () => process.env.ELECTRON_RENDERER_URL ||
    ((process.env.NODE_ENV === 'development' || process.argv.includes('--dev')) ? DEV_RENDERER_URL : null),
  getRuns: () => runPresets.listHudRuns()
});
const runPresetIpc = registerRunPresetIpc({
  ipcMain, controller: runPresets, fromMainWindow, isLocked: () => isAppLocked,
  openDiagnosticFile: remoteFileIpc.openLocalEditor,
  chooseWorkspaceFolder: async defaultPath => {
    const result = await dialog.showOpenDialog(mainWindow, { title: '이클립스 워크스페이스 선택', defaultPath, properties: ['openDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  },
  chooseProjectFolder: async defaultPath => {
    const result = await dialog.showOpenDialog(mainWindow, { title: '실행할 폴더 선택', defaultPath, properties: ['openDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  },
  chooseSetupJdk: async defaultPath => {
    const result = await dialog.showOpenDialog(mainWindow, { title: '프로젝트용 JDK 설치 폴더 선택', defaultPath, properties: ['openDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  },
  chooseContextFile: async defaultPath => {
    const result = await dialog.showOpenDialog(mainWindow, { title: 'Tomcat 컨텍스트 XML 선택', defaultPath,
      properties: ['openFile'], filters: [{ name: 'XML', extensions: ['xml'] }] });
    return result.canceled ? null : result.filePaths[0];
  },
  chooseIdeFile: async defaultPath => {
    const result = await dialog.showOpenDialog(mainWindow, { title: 'Tomcat 실행 설정 파일 선택', defaultPath,
      properties: ['openFile'], filters: [{ name: 'IDE 실행 설정', extensions: ['xml', 'json', 'jsonc'] }, { name: '모든 파일', extensions: ['*'] }] });
    return result.canceled ? null : result.filePaths[0];
  }
});
app.on('will-quit', () => {
  runPresets.stopReloads();
  runPresets.stopHealthChecks();
});
const localProjectIpc = require('./src/ipc/localProjects.js').registerLocalProjectIpc({
  ipcMain, fromMainWindow, isLocked: () => isAppLocked, roots: localRoots, git: localGit,
  editorProjects: remoteFileIpc.editorProjects,
  onSlow: (channel, took) => errorLog.record('slow', `${channel} 응답에 ${took}ms`),
  gitCommit: require('./src/localFiles/gitCommit.js'), fileOwners: agentFileOwners,
  openDevelopmentTask: (task, size, allowed) => getLocalShells().openDevelopmentTask(task, size, allowed),
  changeDevelopmentTask: (id, taskId, action, allowed) => runPresets.changeFromShell(id, taskId, action, allowed),
  openFolder: folder => shell.openPath(folder),
  nestedRepositoryTrustFile: path.join(userDataPath, 'nested-repository-trust.json'),
  confirmNestedRepositoryTrust: async ({ directory }) => {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning', title: '자동으로 원격 확인',
      message: '이 로컬 작업에서 자동으로 원격을 확인할까요?',
      detail: `${directory}\n\n이 폴더의 저장소 설정(.git/config)을 그대로 따라 Git을 자동으로 실행합니다. 직접 받았거나 믿을 수 있는 저장소만 켜세요.`,
      buttons: ['취소', '신뢰하고 켜기'], defaultId: 0, cancelId: 0
    });
    return response === 1;
  },
  confirmNestedGit: async ({ directory, keys }) => {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning', title: '저장소 설정 확인 필요',
      message: 'Git이 이 저장소의 설정에 지정된 외부 명령을 실행할 수 있습니다.',
      detail: `${directory}\n\n${keys.join('\n').slice(0, 500)}`,
      buttons: ['취소', '설정 확인 후 받기'], defaultId: 0, cancelId: 0
    });
    return response === 1;
  }
});
// Past Claude Code and Codex sessions of this PC, for the right panel (src/agentHistory)
const agentHistory = require('./src/agentHistory/history.js').createAgentHistory({ claudeProfiles: claudeProfiles.roots });
require('./src/agentHistory/ipc.js').registerAgentHistoryIpc({
  ipcMain, fromMainWindow: event => fromMainWindow(event) && event.senderFrame === event.sender.mainFrame,
  isLocked: () => isAppLocked, history: agentHistory, roleForSession: agentMessages.savedRoleFor,
  folderForShell: id => localShells?.list().find(entry => entry.id === id)?.cwd,
  openPath: folder => shell.openPath(folder)
});
// A local shell's Claude Code / Codex drawn as a chat over its pane (src/agentChat). The transcript is
// the agent's own file: main finds it from Claude's running session or usage, or Codex's watcher.
const agentChats = require('./src/agentChat/chats.js').createAgentChats({
  send: sendToLocalWindow,
  claudeRoot,
  isGone: shellId => !localShells?.list().some(entry => entry.id === shellId),
  claudeLimits: (from, to, profileId) => claudeLimitHistories.get(profileId ?? 'default')?.between(from, to),
  resolve: async (shellId) => {
    const running = localShells?.agentOf(shellId);
    if (!running) return null;
    const approval = localShells.approvalOf(shellId);
    if (running.kind === 'antigravity') return { ...running, approval };
    const codexSpeed = running.kind === 'codex' ? localShells.codexSpeedOf(shellId) : null;
    const backgroundShellCount = running.kind === 'claude' ? localShells.backgroundShellCountOf(shellId) : null;
    const claudeProfileId = running.kind === 'claude' ? localShells.claudeProfileOf(shellId) : undefined;
    const profile = claudeProfileId ? { claudeProfileId, claudeRoot: localShells.claudeRootOf(shellId) } : {};
    const agent = agentMessages.snapshot().agents.filter(item => item.active && item.shellId === shellId && item.kind === running.kind).at(-1);
    if (!agent) return { kind: running.kind, approval, codexSpeed, backgroundShellCount, ...profile };
    const usage = agentMessages.usageSnapshot().find(item => item.agentId === agent.id)?.usage;
    return {
      kind: running.kind,
      approval,
      codexSpeed,
      backgroundShellCount,
      ...profile,
      cwd: running.cwd ?? agent.cwd ?? null,
      sessionId: running.sessionId ?? usage?.sessionId ?? agent.resumeId ?? null,
      file: running.kind === 'codex' ? codexUsageWatcher.fileOf(agent.id, agentMessages.hookSessionOf(agent.id)) : null
    };
  }
});
// Answers pinned out of the chat view into small windows (memory only, closed when the app locks)
// ==================== The agent chat's microphone (docs/architecture/agent-chat-voice.md) ====================
const voiceInput = (() => {
  const { createVoiceModel, VOICE_FILES } = require('./src/voiceInput/model.js');
  const model = createVoiceModel({
    dir: path.join(app.getPath('userData'), 'voice-models'),
    fetchImpl: (url, options) => electron.net.fetch(url, options),
    onChange: () => { if (!isAppLocked) sendToLocalWindow('voice-input-changed', model.status()); }
  });
  // Native code: from app.asar.unpacked when packaged, where Windows can load the DLLs
  const root = app.getAppPath();
  const modules = app.isPackaged ? path.join(root + '.unpacked', 'node_modules') : path.join(__dirname, '..', '..', 'node_modules');
  const engine = require('./src/voiceInput/engine.js').createVoiceEngine({
    spawn: () => electron.utilityProcess.fork(path.join(__dirname, 'src/voiceInput/worker.js'), [], { serviceName: 'ezShell Voice', stdio: 'ignore' }),
    modules, speech: model.paths[VOICE_FILES.speech.name], vad: model.paths[VOICE_FILES.vad.name],
    threads: Math.min(8, Math.max(2, Math.floor(require('os').cpus().length / 2))),
    log: line => console.log(line)
  });
  app.on('will-quit', () => {
    void model.cancel();
    engine.stop();
  });
  return require('./src/voiceInput/ipc.js').registerVoiceInputIpc({
    ipcMain, fromMainWindow, isLocked: () => isAppLocked, model, engine,
    supported: (process.platform === 'win32' && process.arch === 'x64') || process.platform === 'darwin',
    askMicrophone: async () => process.platform !== 'darwin' || electron.systemPreferences.askForMediaAccess('microphone')
  });
})();

const agentChatPins = require('./src/agentChat/pins.js').createPins({ createWindow: createPinnedReplyWindow, chats: agentChats });
const agentChatIpc = require('./src/agentChat/ipc.js').registerAgentChatIpc({
  ipcMain, fromMainWindow, isLocked: () => isAppLocked, chats: agentChats, shells: () => localShells,
  restartCodexSession: agentId => {
    const hookId = agentMessages.hookSessionOf(agentId);
    return hookId ? (codexUsageWatcher.fileOf(agentId, hookId) ? hookId : null) : codexUsageWatcher.verifiedSessionOf(agentId);
  },
  clipboard: localTerminalClipboard,
  notifyCapture: capture => sendToLocalWindow('agent-chat-capture', capture),
  selectImages: () => selectAgentImages('채팅에 이미지 첨부'),
  pins: agentChatPins,
  // `인계`: an answer and the user's comment into another agent's inbox (src/agentChat/handoff.js)
  handoff: {
    agents: () => agentMessages.snapshot().agents,
    send: request => agentMessages.sendAsUser(request)
  },
  // The chat's bell: which messages the agent of a shell has not handled yet (agent-inbox-notify checks against it)
  inbox: { unhandledFor: shellId => agentMessages.unhandledFor(shellId) },
  showShell: (shellId) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    mainWindow.webContents.send('pinned-reply-go', shellId);
  },
  // Links in answers: the file manager shows a file (never runs it), the file window reads it
  links: {
    openExternal: url => shell.openExternal(url),
    openBrowserTab: browserReview.openLink,
    openWorkspaceBrowser: browserReview.openWorkspace,
    showItemInFolder: target => shell.showItemInFolder(target),
    // openPath runs a file, so only a folder (checked again right here) goes to it
    openFolder: async target => {
      if (!fs.statSync(target).isDirectory()) throw new Error('not a folder');
      const failure = await shell.openPath(target);
      if (failure) throw new Error(failure);
    },
    openLocalFile: (target, line) => remoteFileIpc.openLocalFile(target, '에이전트 대화', { line })
  }
});

// Content the user chose to export, saved where they pick.
const EXPORT_MAX_BYTES = 128 * 1024 * 1024;
const EXPORT_FILTERS = {
  xlsx: 'Excel 파일', csv: 'CSV', tsv: 'TSV', sql: 'SQL', json: 'JSON', md: 'Markdown', txt: '텍스트'
};
// The save dialog's title: the window names a kind, never the words themselves
const EXPORT_TITLES = { result: '결과 추출', 'ui-settings': '화면 설정 내보내기', 'agent-chat': '채팅 저장' };
ipcMain.handle('save-export-file', async (event, { defaultName, extension, data, kind }) => {
  const owner = BrowserWindow.fromWebContents(event.sender);
  if (!owner || isAppLocked) return { success: false, error: '저장할 수 없습니다.' };
  const isText = typeof data === 'string';
  if (!isText && !(data instanceof Uint8Array)) return { success: false, error: '저장할 수 없는 내용입니다.' };
  if (!Object.prototype.hasOwnProperty.call(EXPORT_FILTERS, extension)) return { success: false, error: '지원하지 않는 형식입니다.' };
  if ((isText ? Buffer.byteLength(data, 'utf-8') : data.byteLength) > EXPORT_MAX_BYTES) return { success: false, error: '내용이 너무 큽니다.' };
  try {
    const result = await dialog.showSaveDialog(owner, {
      title: Object.prototype.hasOwnProperty.call(EXPORT_TITLES, kind) ? EXPORT_TITLES[kind] : EXPORT_TITLES.result,
      defaultPath: path.basename(String(defaultName || `query.${extension}`)),
      filters: [{ name: EXPORT_FILTERS[extension], extensions: [extension] }, { name: '모든 파일', extensions: ['*'] }]
    });
    if (result.canceled || !result.filePath) return { success: false, cancelled: true };
    await fs.promises.writeFile(result.filePath, isText ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength), isText ? 'utf-8' : undefined);
    return { success: true, filePath: result.filePath };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ==================== Oracle client libraries (old Oracle servers) ====================
/** What the account dialog shows: installed or not, and whether this run already connected without them */
function oracleClientStatus() {
  // The driver is loaded only once an Oracle connection was made; asking must not load it
  let isInUse = false;
  try {
    const loaded = require.cache[require.resolve('./src/dbClient/drivers/oracle.js')];
    isInUse = Boolean(loaded) && loaded.exports.isThickLoaded();
  } catch (err) {
    isInUse = false;
  }
  // In use: the files are held by this run and cannot be removed until the app restarts
  return { success: true, ...oracleClient.status(), needsRestart: false, isInUse };
}
ipcMain.handle('oracle-client-status', (event) => (fromMainWindow(event) ? oracleClientStatus() : { success: false, error: '본창에서만 볼 수 있습니다.' }));
ipcMain.handle('oracle-client-install', async (event) => {
  if (!fromMainWindow(event)) return { success: false, error: '본창에서만 설치할 수 있습니다.' };
  try {
    await oracleClient.install((progress) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('oracle-client-progress', progress);
    });
    return oracleClientStatus();
  } catch (err) {
    console.error('Oracle client install failed:', err && err.message);
    return { success: false, error: String((err && err.message) || '설치하지 못했습니다.').slice(0, 300) };
  }
});
ipcMain.handle('oracle-client-remove', (event) => {
  if (!fromMainWindow(event)) return { success: false, error: '본창에서만 제거할 수 있습니다.' };
  try {
    oracleClient.remove();
    return oracleClientStatus();
  } catch (err) {
    return { success: false, error: '사용 중이라 지울 수 없습니다. ezShell 을 다시 시작한 뒤 제거하세요.' };
  }
});
// The licence page is opened by the app itself: the address is fixed here, not taken from the window
ipcMain.handle('oracle-client-license', (event) => {
  if (fromMainWindow(event)) void shell.openExternal(oracleClient.status().licenseUrl);
  return { success: true };
});

// Tabs open on the PC, by the saved session they were opened from (the dots in a phone's or linked PC's list)
function readOpenTabs() {
  const tabs = new Map();
  for (const connState of connectionStates.values()) {
    const savedId = connState && connState.config && connState.config.savedSessionId;
    if (!savedId) continue;
    const count = tabs.get(savedId) || { connected: 0, disconnected: 0 };
    if (connState.state === ConnectionState.CONNECTED) count.connected += 1;
    else count.disconnected += 1;
    tabs.set(savedId, count);
  }
  return tabs;
}
// The agents of this PC's local shells, for a phone or a linked PC (both go through their chats)
const localAgentDeps = {
  shells: () => localShells,
  chats: agentChats,
  agents: () => agentMessages.snapshot().agents,
  // A linked PC starts a new agent here (src/pcLink): the folder is one main listed to it, the command
  // the CLI itself. The window shows it as a tab without leaving the tab in front
  history: () => agentHistory.list(),
  // Pictures a linked PC sends to an agent's chat (the chat view's own store)
  images: () => localTerminalClipboard,
  // Run configurations a linked PC sees, starts and stops (src/pcLink/peerRuns.js)
  runs: runPresets,
  async startAgent({ kind, cwd, isStillAllowed }) {
    await Promise.race([freshPath.refresh(), new Promise(resolve => setTimeout(resolve, FRESH_PATH_WAIT_MS))]);
    await agentMessages.ready();
    if (isAppLocked) throw new Error('먼저 잠금을 해제해 주세요.');
    if (!isStillAllowed()) throw new Error('연동이 해제되었습니다.');
    const opened = getLocalShells().open({ cwd, agent: kind, cols: 120, rows: 30 });
    sendToLocalWindow('local-agent-request-opened', { ...opened, workspaceLabel: path.basename(cwd) || cwd, background: true });
    return { shellId: opened.id };
  }
};
// The SSH tabs as a phone or a linked PC sees them: in the order they were opened, and typing reaches
// the tab's main terminal only (split panes and local tabs are not listed)
const sshTabs = {
  list: () => Array.from(connectionStates, ([id, connState]) => ({
    id,
    savedSessionId: connState && connState.config ? connState.config.savedSessionId || null : null,
    // A tab that is itself on a linked PC is not offered back to linked PCs
    linked: Boolean(connState?.config?.pcLink),
    connected: Boolean(connState && connState.state === ConnectionState.CONNECTED && sshConnections.get(id)?.stream)
  })),
  write: (id, data) => {
    const session = sshConnections.get(id);
    if (!session || !session.stream || typeof data !== 'string') return false;
    session.stream.write(data);
    return true;
  },
  // For a linked PC using the tab's server (sftp, forwarding: src/pcLink/proxy.js)
  connection: (id) => sshConnections.get(id)?.conn || null,
  // For a linked PC following the tab (a phone never resizes one)
  resize: (id, cols, rows) => { sshConnections.get(id)?.stream?.setWindow(rows, cols, 0, 0); }
};

// ==================== Remote access (a phone's browser, over Tailscale) ====================
// Off unless switched on in the settings. Listens only on this PC's Tailscale address, only while
// the app is unlocked. Design: docs/plan/2026-11-13-remote-access-over-tailscale.md
const remoteAccess = require('./src/remoteAccess/controller.js').registerRemoteAccess({
  ipcMain,
  userDataPath,
  hostKeys: hostKeyStore,
  isLocked: () => isAppLocked,
  readSessions: () => readDecryptedSessions(),
  readFolders: () => loadFromFile(foldersFilePath, []),
  readExpandedFolders: () => loadFromFile(path.join(userDataPath, 'folders-expanded.json'), []),
  // Tabs open on the PC, by the saved session they were opened from (the dots in the phone's list)
  readOpenTabs: () => readOpenTabs(),
  pcTabs: sshTabs,
  browserReview: browserReview.remote,
  // The local agents for a phone (only while `휴대폰에서 에이전트 쓰기` is on): the same shells and chat follower as the PC's chat view
  agentDeps: localAgentDeps,
  // What a phone notification says about a question: its kind and risk only (see approvalNotice.js)
  describeApproval: (request) => `${approvalNoticeTitle(request)} · 위험도 ${MCP_LEVEL_LABELS[request.level] || request.level}`,
  // Nobody at the PC for a minute: a question is announced on the phones without waiting
  isUserAway: () => {
    try {
      return require('electron').powerMonitor.getSystemIdleTime() >= 60;
    } catch {
      return false;
    }
  },
  // MCP questions and activity, for a signed-in device (the controller exists once MCP was started)
  mcp: {
    currentApproval: () => (mcpController ? mcpController.currentApproval() : null),
    respondApproval: (id, approved, device) => Boolean(mcpController) && mcpController.respondApprovalFrom(id, approved, device),
    listActivity: () => (mcpController && !isAppLocked ? mcpController.listActivity() : []),
    cancelActivity: (id, device) => Boolean(mcpController) && mcpController.cancelActivityFrom(id, device) === true
  },
  fromMainWindow,
  notify: (channel, payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
  },
  sealer
});
app.on('will-quit', () => remoteAccess.stop());
// PC linking: the ezShell of another PC, over Tailscale or an SSH server. Off unless switched on,
// only while unlocked. Design: docs/plan/2026-12-24-pc-link.md
const pcLink = require('./src/pcLink/controller.js').registerPcLink({
  agentDeps: localAgentDeps,
  ipcMain,
  userDataPath,
  sealer,
  hostKeys: hostKeyStore,
  isLocked: () => isAppLocked,
  readSessions: () => readDecryptedSessions(),
  readFolders: () => loadFromFile(foldersFilePath, []),
  readExpandedFolders: () => loadFromFile(path.join(userDataPath, 'folders-expanded.json'), []),
  readOpenTabs: () => readOpenTabs(),
  pcTabs: sshTabs,
  fromMainWindow: (event) => fromMainWindow(event),
  notify: (channel, payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
  }
});
app.on('will-quit', () => pcLink.stop());
// Output and size of each SSH tab, for whoever follows it: a phone or a linked PC (memory only)
const tabOutput = {
  record: (id, data) => { remoteAccess.tabOutput.record(id, data); pcLink.tabOutput.record(id, data); },
  resize: (id, cols, rows) => { remoteAccess.tabOutput.resize(id, cols, rows); pcLink.tabOutput.resize(id, cols, rows); },
  ended: (id, reason) => { remoteAccess.tabOutput.ended(id, reason); pcLink.tabOutput.ended(id, reason); }
};
// The AI assistant API (the user's assistant, through their home server on Tailscale or the user's own
// ngrok tunnel): off unless switched on, only while unlocked. Messages go to agents' inboxes only.
// docs/architecture/assistant-api.md
const assistantApi = require('./src/assistantApi/controller.js').registerAssistantApi({
  ipcMain,
  userDataPath,
  isLocked: () => isAppLocked,
  messages: agentMessages,
  fromMainWindow: (event) => fromMainWindow(event),
  sealer,
  openExternal: url => shell.openExternal(url),
  appVersion: app.getVersion()
});
app.on('will-quit', () => assistantApi.stop());
remoteTabOutput = tabOutput;
ipcMain.on('quick-capture-theme', (event, theme) => {
  if (!fromMainWindow(event) || event.senderFrame !== event.sender.mainFrame) return;
  quickCapture.setTheme(theme);
  remoteAccess.setTheme(theme);
});

// Terminal output chosen in the right-click menu, saved where the user picks
ipcMain.handle('save-terminal-output', async (event, { defaultName, text }) => {
  if (!fromMainWindow(event) || typeof text !== 'string') return { success: false, error: '저장할 수 없습니다.' };
  try {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '터미널 출력 저장',
      defaultPath: path.basename(String(defaultName || 'terminal.txt')),
      filters: [{ name: '텍스트', extensions: ['txt', 'log'] }, { name: '모든 파일', extensions: ['*'] }]
    });
    if (result.canceled || !result.filePath) return { success: false, cancelled: true };
    await fs.promises.writeFile(result.filePath, text, 'utf-8');
    return { success: true, filePath: result.filePath };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

let quitCleanup;
let quitCleanupFinished = false;

app.on('before-quit', (event) => {
  // The last second of agent messages (the store writes once a second)
  // Synchronous: an awaited key would not finish before the app is gone
  try { agentMessageStore.flushNow(); } catch { /* the next start reads what was written */ }
  sessionLogger?.closeAllNow();
  if (quitCleanupFinished) return;
  if (quitCleanup) { event.preventDefault(); return; }
  // A background job is stopped by a command sent to its server; quitting at once would lose that
  // command and leave the job running there. The wait is bounded (a few seconds at most).
  const mustWait = mcpController?.hasJobs();
  const shutdown = mcpController?.shutdown().catch(() => {});
  runPresets.cancelBatches();
  runPresets.suspendReloads();
  // Restarting for an update: the run preset servers in the session host go on for the next app, with their
  // Tomcat bases (docs/plan/2026-11-27-run-presets-survive-update.md). Bases left by other runs are reaped
  // at a later start, once no handed-over server of this app uses them.
  const keepHosted = isRestartingForUpdate() && sessionHost.ready();
  const draining = localShells ? localShells.drainDevelopmentTasks({ keepHosted }) : waitRunCleanup();
  const development = keepHosted ? draining : draining ? draining.then(closeTomcatBases) : closeTomcatBases();
  if (!mustWait && !development) return;
  event.preventDefault();
  let timer;
  const localCleanup = development && Promise.race([development, new Promise(resolve => { timer = setTimeout(resolve, 5000); })])
    .finally(() => clearTimeout(timer));
  quitCleanup = Promise.allSettled([mustWait && shutdown, localCleanup]).then(() => {
    quitCleanupFinished = true;
    app.quit();
  });
});

app.on('window-all-closed', () => {
  mcpController?.shutdown().catch(() => {});
  sessionLogger?.closeAllNow();
  flushCommandHistory();
  // 모든 SSH 연결 종료
  sshConnections.forEach(({ conn }) => {
    try { conn.end(); } catch (e) {}
  });
  // 이 핸들러는 이미 MCP 종료·SSH 정리까지 하므로, 창을 모두 닫으면 플랫폼과 무관하게 종료한다.
  // macOS 기본값(창을 닫아도 유지)으로 두면, 정리가 끝난 반쯤 죽은 상태로 앱만 Dock 에 남는다
  // (단일 창 앱이고 창을 되살릴 경로도 없다). 그래서 Windows 와 같이 바로 종료한다.
  app.quit();
});

// ==================== Master Password Handlers ====================

// Check if master password is set
ipcMain.handle('has-master-password', async () => {
  const verificationPath = path.join(app.getPath('userData'), 'master.json');
  return fs.existsSync(verificationPath);
});

// Setup master password (first time)
ipcMain.handle('setup-master-password', async (event, { password }) => {
  if (password.length < 8) {
    return { success: false, error: 'Password must be at least 8 characters' };
  }

  const verification = cryptoUtil.hashPassword(password);
  const verificationPath = path.join(app.getPath('userData'), 'master.json');

  fs.writeFileSync(verificationPath, JSON.stringify(verification, null, 2));
  masterPasswordVerification = verification;
  savedSessionRecords = null;
  currentMasterPassword = password;
  isAppLocked = false;
  if (process.platform === 'win32' && !hiddenTestWindows) workOverview.prepare();
  rocketChat.resume();
  restoreAgentHandoff();
  openAgentMessageStore();
  globalPointerEffects.resume();
  runPresets.resumeReloads();
  localShells?.wakeInboxes();
  void remoteAccess.start();
  void pcLink.start();
  void assistantApi.start();
  void openExplorerFiles();

  return { success: true };
});

// Verify and unlock with master password
ipcMain.handle('unlock-app', async (event, { password }) => {
  const verificationPath = path.join(app.getPath('userData'), 'master.json');

  if (!fs.existsSync(verificationPath)) {
    return { success: false, error: 'No master password set' };
  }

  const verification = JSON.parse(fs.readFileSync(verificationPath, 'utf8'));

  if (cryptoUtil.verifyPassword(password, verification.hash, verification.salt)) {
    savedSessionRecords = null;
    currentMasterPassword = password;
    isAppLocked = false;
    if (process.platform === 'win32' && !hiddenTestWindows) workOverview.prepare();
    rocketChat.resume();
    restoreAgentHandoff();
    openAgentMessageStore();
  globalPointerEffects.resume();
    runPresets.resumeReloads();
    localShells?.wakeInboxes();
    resealSessionsFile();
    void remoteAccess.start();
    void pcLink.start();
    void assistantApi.start();
    void openExplorerFiles();
    return { success: true };
  }

  return { success: false, error: 'Incorrect password' };
});

// Lock the app
ipcMain.handle('lock-app', async (event, restoreRecord) => {
  const fromMainFrame = fromMainWindow(event) && event.senderFrame && event.senderFrame === event.sender.mainFrame;
  restoreTabsIpc.rememberBeforeLock(fromMainFrame ? restoreRecord : null);
  // Write pending history while the password is still known, then drop the decrypted copy
  flushCommandHistory();
  forgetCommandHistory();
  // Agent messages: what is ready is written, the rest waits; the earlier days are not kept decrypted
  agentMessageStore.lock();
  currentMasterPassword = null;
  isAppLocked = true;
  containers.clear();
  projectHud.close();
  rocketChat.clear();
  runtimes.cancel();
  runPresetIpc.clearConfirmations();
  runPresets.cancelBatches();
  runPresets.suspendReloads();
  agentMessages.invalidateFreshRoleChecks();
  // Back with the same choices after the unlock (restoreAgentHandoff's places): the window sends them only on change
  globalPointerEffects.suspend();
  shortcutRecorder = null;
  globalDoubleTab.setEnabled(false);
  workOverview.cancel();
  diskSearchWindow.cancel();
  quickCapture.cancel();
  browserReview.close();
  savedSessionRecords = null;
  mcpController?.onLocked();
  localProjectIpc.clearSearches();
  agentFileOwners.clear();
  agentHistory.clear();
  agentChats.closeAll();
  agentChatPins.closeAll();
  agentChatIpc.clearClipboard();
  voiceInput.stop();
  hostKeyPrompter.dismissAll();
  closeMcpActivityWindow();
  // File previews and followed logs must not stay on screen behind the lock (edit windows keep unsaved text)
  remoteFileIpc.closeViewWindows();
  // Query results must not stay on screen behind the lock
  dbIpc.closeAll();
  // Remote devices are dropped and the port is closed until the app is unlocked again
  remoteAccess.stop({ wasLocked: true });
  pcLink.stop();
  assistantApi.stop();
  return { success: true };
});

// Check if app is locked
ipcMain.handle('is-app-locked', async () => {
  return { locked: isAppLocked };
});

// Save password for auto-unlock (uses OS keychain via safeStorage)
ipcMain.handle('save-auto-unlock', async (event, { password }) => {
  try {
    if (!safeStorage.isEncryptionAvailable()) {
      return { success: false, error: 'OS 암호화를 사용할 수 없습니다.' };
    }
    const encrypted = safeStorage.encryptString(password);
    const tokenPath = path.join(app.getPath('userData'), 'auto-unlock.dat');
    fs.writeFileSync(tokenPath, encrypted);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Load saved password for auto-unlock
ipcMain.handle('load-auto-unlock', async () => {
  try {
    const tokenPath = path.join(app.getPath('userData'), 'auto-unlock.dat');
    if (!fs.existsSync(tokenPath)) {
      return { success: false, hasToken: false };
    }
    if (!safeStorage.isEncryptionAvailable()) {
      return { success: false, error: 'OS 암호화를 사용할 수 없습니다.' };
    }
    const encrypted = fs.readFileSync(tokenPath);
    const password = safeStorage.decryptString(encrypted);
    return { success: true, hasToken: true, password };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Clear saved auto-unlock token
ipcMain.handle('clear-auto-unlock', async () => {
  try {
    const tokenPath = path.join(app.getPath('userData'), 'auto-unlock.dat');
    if (fs.existsSync(tokenPath)) fs.unlinkSync(tokenPath);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Check if auto-unlock token exists
ipcMain.handle('has-auto-unlock', async () => {
  const tokenPath = path.join(app.getPath('userData'), 'auto-unlock.dat');
  return fs.existsSync(tokenPath);
});

// Reset master password (clears all data)
ipcMain.handle('reset-master-password', async () => {
  const verificationPath = path.join(app.getPath('userData'), 'master.json');
  const sessionsPath = path.join(app.getPath('userData'), 'sessions.json');
  const foldersPath = path.join(app.getPath('userData'), 'folders.json');

  if (fs.existsSync(verificationPath)) fs.unlinkSync(verificationPath);
  if (fs.existsSync(sessionsPath)) fs.unlinkSync(sessionsPath);
  if (fs.existsSync(foldersPath)) fs.unlinkSync(foldersPath);
  // Encrypted with the old password, so it can never be read again
  discardCommandHistory();
  agentMessageStore.discardAll();
  restoreTabsIpc.discardForPasswordReset();

  currentMasterPassword = null;
  isAppLocked = true;
  containers.clear();
  projectHud.close();
  rocketChat.clear();
  runtimes.cancel();
  runPresetIpc.clearConfirmations();
  runPresets.cancelBatches();
  runPresets.suspendReloads();
  agentMessages.invalidateFreshRoleChecks();
  // Back with the same choices after the unlock (restoreAgentHandoff's places): the window sends them only on change
  globalPointerEffects.suspend();
  shortcutRecorder = null;
  globalDoubleTab.setEnabled(false);
  workOverview.cancel();
  diskSearchWindow.cancel();
  quickCapture.cancel();
  browserReview.close();
  savedSessionRecords = null;
  mcpController?.onLocked();
  localProjectIpc.clearSearches();
  agentFileOwners.clear();
  agentHistory.clear();
  agentChats.closeAll();
  agentChatPins.closeAll();
  agentChatIpc.clearClipboard();
  voiceInput.stop();
  remoteFileIpc.closeViewWindows();
  // Query results must not stay on screen behind the lock
  dbIpc.closeAll();
  // Remote devices are dropped and the port is closed until the app is unlocked again
  remoteAccess.stop({ wasLocked: true });
  pcLink.stop();
  assistantApi.stop();
  masterPasswordVerification = null;
  await browserReview.resetLogins();

  return { success: true };
});

// ==================== Encrypted Session Storage ====================

/** Decrypt sessions.json with the current master password. Callers check the lock state first. */
function readDecryptedSessions() {
  savedSessionRecords = null;
  const sessions = fs.existsSync(sessionsFilePath) ? JSON.parse(fs.readFileSync(sessionsFilePath, 'utf8')) : [];
  // Secret fields are in the encrypted blob (src/sessionSecrets.js); older files still open
  savedSessionRecords = sessions.map(stored => {
    const opened = sessionSecrets.openSession(stored, currentMasterPassword);
    if (opened.decryptionFailed) console.error('Failed to decrypt session:', stored.name);
    return { stored, opened };
  });
  return savedSessionRecords.map(record => record.opened);
}

/** Writes sessions.json through a temporary file, so a failed write cannot leave half a file */
function writeSessionsFile(sessions) {
  const temporary = `${sessionsFilePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(sessions, null, 2));
  fs.renameSync(temporary, sessionsFilePath);
  savedSessionRecords = null;
}

/**
 * Right after unlocking: secrets that older versions wrote in plain text (root switch and jump host
 * passwords, saved database accounts) move into the encrypted blob. Sessions that do not open with
 * this password are left as they are. Failing here must not stop the unlock.
 */
function resealSessionsFile() {
  try {
    const sessionsPath = path.join(app.getPath('userData'), 'sessions.json');
    if (!fs.existsSync(sessionsPath) || !currentMasterPassword) return;
    const resealed = sessionSecrets.resealAll(JSON.parse(fs.readFileSync(sessionsPath, 'utf8')), currentMasterPassword);
    if (!resealed) return;
    writeSessionsFile(resealed);
    console.log('[sessions] secrets written in plain text by an older version are now encrypted');
  } catch (error) {
    console.error('[sessions] could not encrypt the remaining secrets:', error.message);
  }
}

// 세션 저장/로드 IPC (with encryption)
ipcMain.handle('load-sessions', async () => {
  if (isAppLocked || !currentMasterPassword) {
    return { success: false, error: 'App is locked', sessions: [] };
  }

  try {
    // Whatever way the window got unlocked: no secret stays in plain text once sessions are read
    resealSessionsFile();
    return { success: true, sessions: readDecryptedSessions() };
  } catch (err) {
    console.error('Failed to load sessions:', err);
    return { success: false, error: err.message, sessions: [] };
  }
});

ipcMain.handle('save-sessions', async (event, sessions) => {
  if (isAppLocked || !currentMasterPassword) {
    return { success: false, error: 'App is locked' };
  }

  if (!Array.isArray(sessions)) return { success: false, error: 'Invalid sessions' };
  // Metadata edits can keep each session's encrypted secrets. MCP uses the committed values directly.
  const records = sessionSecrets.prepareSessionSaves(sessions, currentMasterPassword, savedSessionRecords ?? []);
  writeSessionsFile(records.map(record => record.stored));
  savedSessionRecords = records;
  mcpController?.onSessionsSaved();

  return { success: true };
});

ipcMain.handle('load-folders', () => {
  return {
    folders: loadFromFile(foldersFilePath, []),
    expandedFolders: loadFromFile(path.join(userDataPath, 'folders-expanded.json'), [])
  };
});

ipcMain.handle('save-folders', (event, { folders, expandedFolders }) => {
  saveToFile(foldersFilePath, folders);
  // JSON.stringify(undefined) is undefined, which makes writeFileSync throw
  if (Array.isArray(expandedFolders)) {
    saveToFile(path.join(userDataPath, 'folders-expanded.json'), expandedFolders);
  }
  return true;
});

// SFTP path bookmarks: src/ipc/pathBookmarks.js
require('./src/ipc/pathBookmarks.js').registerPathBookmarksIpc({
  ipcMain, BrowserWindow, userDataPath, loadFromFile, saveToFile, connectionStates
});

// Terminal command history: src/ipc/commandHistory.js
const { flushCommandHistory, discardCommandHistory, forgetCommandHistory } = require('./src/ipc/commandHistory.js').registerCommandHistoryIpc({
  ipcMain, BrowserWindow, userDataPath,
  get currentMasterPassword() { return currentMasterPassword; },
  get isAppLocked() { return isAppLocked; }
});

// ==================== MCP Server (Claude Code) ====================

function sendToMainWindow(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) return false;
  mainWindow.webContents.send(channel, payload);
  return true;
}

/** Activity updates go to every window showing the activity: the main window and the MCP activity window */
function sendToActivityViews(channel, payload) {
  sendToMainWindow(channel, payload);
  const activityWindow = getMcpActivityWindow();
  if (!activityWindow || activityWindow.isDestroyed() || activityWindow.webContents.isLoading()) return;
  activityWindow.webContents.send(channel, payload);
}

// Session logs: terminal output of a tab written to a text file, started per tab by the user (src/sessionLog)
const SESSION_LOG_FOLDER = 'ezShell Logs';
const MAX_SESSION_LOG_NAME = 200;
let sessionLogger = null;
const sessionLogDir = () => path.join(app.getPath('documents'), SESSION_LOG_FOLDER);

function notifySessionLog(sessionId, payload) {
  sendToMainWindow('session-log-changed', { sessionId, ...payload });
}

function getSessionLogger() {
  if (!sessionLogger) {
    sessionLogger = createSessionLogger({
      dir: sessionLogDir(),
      onStopped: ({ sessionId, filePath, error }) => notifySessionLog(sessionId, { isLogging: false, filePath, error })
    });
  }
  return sessionLogger;
}

/** The tab was closed or its connection ended for good: finish its log, if it has one. */
function endSessionLog(sessionId) {
  if (!sessionLogger) return;
  sessionLogger.forget(sessionId);
  if (!sessionLogger.isLogging(sessionId)) return;
  sessionLogger.stop(sessionId)
    .then((result) => notifySessionLog(sessionId, { isLogging: false, filePath: result.filePath, error: result.success ? undefined : result.error }))
    .catch((err) => console.error('Failed to end session log:', err));
}

const MCP_LEVEL_LABELS = { low: '낮음', medium: '중간', danger: '위험' };
let mcpFlashHandlerAttached = false;
let mcpNotice = null; // keep a reference so the notification is not garbage-collected before its click fires
let agentEscalationNotice = null;

/** Bring the main window back (notification click); it may already be closed while a pop-out stays open */
function revealMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function flashMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (hiddenTestWindows) return true;
  if (!mcpFlashHandlerAttached) {
    const window = mainWindow;
    window.on('focus', () => window.flashFrame(false));
    window.once('closed', () => { mcpFlashHandlerAttached = false; });
    mcpFlashHandlerAttached = true;
  }
  mainWindow.flashFrame(true);
  return true;
}

/** Flash the taskbar and show an OS notification. Never includes the command (toasts persist in the Action Center). */
function alertMcpApproval(request) {
  if (!flashMainWindow()) return;
  if (!hiddenTestWindows && Notification.isSupported()) {
    mcpNotice = new Notification({
      title: approvalNoticeTitle(request),
      body: `${request.sessionName} · 위험도 ${MCP_LEVEL_LABELS[request.level] || request.level}`
    });
    mcpNotice.on('click', revealMainWindow);
    mcpNotice.show();
  }
}

function alertAgentEscalation({ id, shellId, kind }) {
  if (isAppLocked || !flashMainWindow()) return false;
  const { HUMAN_BLOCK_LABELS } = require('./src/ipc/agentInspection.js');
  const draft = kind === 'inbox-draft';
  const title = draft ? `${id} 메시지 전달 지연` : `${id} 가 응답을 기다립니다`;
  const label = draft ? '입력칸에 글이 남아 메시지를 전하지 못했습니다' : HUMAN_BLOCK_LABELS[kind];
  sendToLocalWindow('agent-escalation', { id, shellId, title, label });
  try {
    if (!hiddenTestWindows && Notification.isSupported()) {
      agentEscalationNotice = new Notification({ title, body: label });
      agentEscalationNotice.on('click', revealMainWindow);
      agentEscalationNotice.show();
    }
  } catch (error) {
    console.error('Failed to show agent escalation notification:', error);
  }
  return true;
}

/**
 * Keep the main window above other windows while a question is shown, restoring it if minimized.
 * It does not take keyboard focus: an Enter or Esc typed into another program would answer the dialog.
 */
function keepMainWindowOnTop(onTop) {
  if (hiddenTestWindows || !mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.setAlwaysOnTop(onTop);
    if (!onTop) return;
    // Always, not only when minimized: a window that was covered by others stays "hidden" to Chromium
    // (native occlusion) after setAlwaysOnTop/moveTop alone, so it keeps showing its old frame without
    // the dialog until clicked. showInactive makes it visible again and keeps a maximized window maximized.
    mainWindow.showInactive();
    mainWindow.moveTop();
  } catch (err) {
    console.error('Failed to raise the window for MCP approval:', err);
  }
}

/** Ask in the app, with the window on top; when it is in the background, also flash it and show a notification */
function showMcpApproval(request, waitingCount) {
  // The PC copy says whether a phone can answer it too (the same test that makes the question wait longer)
  let sentToPhone = false;
  try {
    sentToPhone = remoteAccess.approvalWaitMs() > 0;
  } catch (err) {
    console.error('Failed to check remote devices for the MCP approval:', err);
  }
  const delivered = sendToMainWindow('mcp-approval-request', { ...request, sentToPhone, waitingCount });
  if (delivered) keepMainWindowOnTop(true);
  // Also to the phones that are signed in (remote access), when the user wants answers from there
  if (delivered) {
    try {
      remoteAccess.showApproval(request);
    } catch (err) {
      console.error('Failed to send the MCP approval to remote devices:', err);
    }
  }
  if (delivered && !mainWindow.isFocused()) {
    try {
      alertMcpApproval(request);
    } catch (err) {
      console.error('Failed to alert MCP approval:', err);
    }
  }
  return delivered;
}

/** Sessions for the MCP tools: from the last read or successful save while unlocked */
function loadMcpSessions() {
  if (isAppLocked || !currentMasterPassword) return [];
  return savedSessionRecords?.map(record => record.opened) ?? readDecryptedSessions();
}

function startMcp() {
  mcpController = createMcpController({
    userDataPath,
    version: app.getVersion(),
    isUnlocked: () => !isAppLocked && Boolean(currentMasterPassword),
    loadSessions: loadMcpSessions,
    loadFolders: () => loadFromFile(foldersFilePath, []),
    showApproval: showMcpApproval,
    dismissApproval: (id) => sendToMainWindow('mcp-approval-dismiss', { id }),
    approvalQueueChanged: (update) => sendToMainWindow('mcp-approval-queue', update),
    approvalClosed: (id, outcome) => {
      keepMainWindowOnTop(false);
      remoteAccess.approvalClosed(id, outcome);
    },
    approvalMinTimeoutMs: () => remoteAccess.approvalWaitMs(),
    emitActivity: (item) => {
      sendToActivityViews('mcp-activity', item);
      remoteAccess.activityItem(item);
    },
    emitActivityOutput: (payload) => {
      sendToActivityViews('mcp-activity-output', payload);
      remoteAccess.activityOutput(payload);
    },
    hostKeys: hostKeyStore
  });
  mcpController.start().catch(err => console.error('Failed to start MCP server:', err));
}

/** Folder for the "MCP 자동 설정" project option; null when the dialog is cancelled */
async function pickMcpProjectDir() {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Claude Code 프로젝트 폴더 선택',
    properties: ['openDirectory']
  });
  return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
}

/** Folder the MCP transfer tools may read and write; null when the dialog is cancelled */
async function pickMcpTransferDir() {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'MCP 파일 전송 허용 폴더 선택',
    properties: ['openDirectory']
  });
  return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
}

registerMcpIpc(ipcMain, () => mcpController, () => !isAppLocked && Boolean(currentMasterPassword), {
  pickDirectory: pickMcpProjectDir,
  pickTransferDirectory: pickMcpTransferDir
});

// ==================== App Settings ====================

ipcMain.handle('load-settings', () => {
  return loadFromFile(settingsFilePath, {});
});

ipcMain.handle('save-settings', (event, settings) => {
  return saveToFile(settingsFilePath, settings);
});

// ==================== Session Import/Export ====================

ipcMain.handle('export-sessions', async (event, exportData) => {
  try {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '세션 내보내기',
      defaultPath: `ssh-sessions-${new Date().toISOString().split('T')[0]}.json`,
      filters: [
        { name: 'JSON Files', extensions: ['json'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });

    if (result.canceled || !result.filePath) {
      return { success: false, cancelled: true };
    }

    // Write export data to file
    fs.writeFileSync(result.filePath, JSON.stringify(exportData, null, 2), 'utf-8');

    return { success: true, filePath: result.filePath };
  } catch (error) {
    console.error('Export sessions error:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('import-sessions', async (event, mode) => {
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '세션 가져오기',
      properties: ['openFile'],
      filters: [
        { name: 'JSON Files', extensions: ['json'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });

    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return { success: false, cancelled: true };
    }

    // Read and parse the import file
    const importData = JSON.parse(fs.readFileSync(result.filePaths[0], 'utf-8'));

    if (!importData.sessions || !Array.isArray(importData.sessions)) {
      return { success: false, error: 'Invalid session file format' };
    }

    // An imported backup must never opt sessions into MCP access on its own
    const importedSessions = importData.sessions.map(session => (
      session && typeof session === 'object' ? { ...session, mcpEnabled: false } : session
    ));
    const importedFolders = importData.folders || [];

    // Load existing sessions
    const sessionsPath = path.join(app.getPath('userData'), 'sessions.json');
    let existingSessions = [];

    if (fs.existsSync(sessionsPath)) {
      existingSessions = JSON.parse(fs.readFileSync(sessionsPath, 'utf8'));
    }

    let finalSessions;
    if (mode === 'replace') {
      // Replace mode: use only imported sessions
      finalSessions = importedSessions;
    } else {
      // Merge mode: combine existing and imported, avoiding duplicates by ID
      const existingIds = new Set(existingSessions.map(s => s.id));
      const newSessions = importedSessions.filter(s => !existingIds.has(s.id));
      finalSessions = [...existingSessions, ...newSessions];
    }

    // Save merged/replaced sessions. A backup holds its passwords in plain text: they are encrypted now
    writeSessionsFile(finalSessions);
    resealSessionsFile();
    mcpController?.onSessionsSaved();

    // Handle folders
    if (importedFolders.length > 0) {
      const existingFolders = loadFromFile(foldersFilePath, []);
      let finalFolders;

      if (mode === 'replace') {
        finalFolders = importedFolders;
      } else {
        const existingFolderIds = new Set(existingFolders.map(f => f.id));
        const newFolders = importedFolders.filter(f => !existingFolderIds.has(f.id));
        finalFolders = [...existingFolders, ...newFolders];
      }

      saveToFile(foldersFilePath, finalFolders);
    }

    return {
      success: true,
      count: mode === 'merge' ? importedSessions.length : finalSessions.length
    };
  } catch (error) {
    console.error('Import sessions error:', error);
    return { success: false, error: error.message };
  }
});

// 창 컨트롤 - 요청한 창에서 실행
// Glass surface style. The renderer tells what settings chose (kept for the next start, when the main
// window can be created with acrylic) and asks whether its window has the material now.
// Main window only; the stored value is two fixed words, whatever is sent.
let mainWindowHasBackdrop = false;
let mainWindowFill = null;
ipcMain.on('appearance-set', (event, value) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  try {
    const saved = nativeBackdrop.writeAppearance(app.getPath('userData'), value);
    if (mainWindowHasBackdrop) require('electron').nativeTheme.themeSource = saved.scheme;
  } catch (error) {
    console.error('appearance.json could not be written:', error.message);
  }
});
ipcMain.handle('appearance-backdrop', (event) => ({
  // Drawn behind this window right now
  active: glassWindows.has(BrowserWindow.fromWebContents(event.sender)),
  // Could be drawn after a restart with glass chosen
  supported: nativeBackdrop.supportsAcrylic(process.platform, require('os').release())
}));

// See-through window: the sender's own window only, and never fainter than half (a window that cannot
// be seen cannot be found again). The renderer keeps the setting and sends it on start.
ipcMain.on('window-set-opacity', (event, opacity) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  const value = typeof opacity === 'number' && Number.isFinite(opacity) ? Math.min(1, Math.max(0.5, opacity)) : 1;
  win.setOpacity(value);
});

ipcMain.on('window-minimize', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) win.minimize();
});

ipcMain.on('window-maximize', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) {
    const fill = glassWindows.get(win);
    if (fill) {
      // A window with acrylic must not be maximized (the material is lost): it fills the work area
      fill.toggle();
    } else if (win.isMaximized()) {
      win.unmaximize();
    } else {
      win.maximize();
    }
  }
});

ipcMain.on('window-close', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) win.close();
});

ipcMain.handle('window-toggle-fullscreen', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) win.setFullScreen(!win.isFullScreen());
});

// Private Key 파일 선택 다이얼로그
ipcMain.handle('select-private-key', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Private Key 파일 선택',
    properties: ['openFile'],
    filters: [
      { name: 'Private Key Files', extensions: ['pem', 'ppk', 'key', ''] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });

  if (result.canceled || result.filePaths.length === 0) {
    return { success: false };
  }

  return { success: true, path: result.filePaths[0] };
});

// Docker containers of a tab's server (src/containers): listed only while the user has the panel open
const containers = registerContainerIpc({
  ipcMain,
  connectionOf: (sessionId) => sshConnections.get(sessionId)?.conn || null,
  fromMainWindow: (event) => fromMainWindow(event),
  isLocked: () => isAppLocked
});

// The tabs open at exit or before an update: src/ipc/restoreTabs.js
const restoreTabsIpc = require('./src/ipc/restoreTabs.js').registerRestoreTabsIpc({
  ipcMain, app, fromMainWindow,
  // Declared further down the file: looked up when a request arrives, not now
  activeTransferCount: () => activeTransferCount(),
  unsavedEditCount: () => remoteFileIpc.unsavedEditCount(),
  get isAppLocked() { return isAppLocked; },
  get currentMasterPassword() { return currentMasterPassword; }
});

// SFTP panel, this PC's files and the transfer queue: src/ipc/sftp.js
const { closeSftpSession, activeTransferCount } = require('./src/ipc/sftp.js').registerSftpIpc({
  ipcMain, dialog, app, shell, sshConnections, sftpWindows,
  get mainWindow() { return mainWindow; }
});

// A tab's SSH connection, reconnecting and the session log IPC: src/ipc/sshSessions.js
const { attemptReconnect, endedByItself, reportShellExit } = require('./src/ipc/sshSessions.js').registerSshSessionIpc({
  ipcMain, shell, sshConnections, sshStreams, splitStreamHandlers, connectionStates, ConnectionState, updateConnectionState,
  getWindowForSession, hostKeyStore, hostKeyPrompter, checkHostKeyAsking, hostKeyFailureText, setupRemoteForwardHandler, cleanupPortForwards, containers,
  getSessionLogger, notifySessionLog, endSessionLog, sessionLogDir, MAX_SESSION_LOG_NAME, closeSftpSession,
  // Output and size of each tab for a phone following it (remote access, memory only)
  tabOutput,
  pcLink,
  get mainWindow() { return mainWindow; },
  get isAppLocked() { return isAppLocked; },
  get sessionLogger() { return sessionLogger; }
});
// A tab made from a split shell sends its output in splitShells.js, through the session logger's
// write: the phone's copy of the output is taken there as well
const splitTabOutput = {
  write: (sessionId, data) => {
    tabOutput.record(sessionId, data);
    if (sessionLogger) sessionLogger.write(sessionId, data);
  }
};
// Split shells and moving one out to a tab: src/ipc/splitShells.js
require('./src/ipc/splitShells.js').registerSplitShellIpc({
  ipcMain, sshConnections, sshStreams, splitStreamHandlers, connectionStates, ConnectionState, updateConnectionState, getWindowForSession,
  fromMainWindow, attemptReconnect, endedByItself, reportShellExit, endSessionLog, portForwardCount, containers, closeSftpSession,
  get isAppLocked() { return isAppLocked; },
  get sessionLogger() { return splitTabOutput; }
});

// Other programs' sessions (Xshell, PuTTY, MobaXterm, Tabby, OpenSSH config): structure only, no
// passwords (src/sessionImport). Main window only; the window never sends a path.
sessionImport.registerSessionImportIpc({
  ipcMain,
  dialog,
  fromMainWindow,
  getMainWindow: () => mainWindow,
  importer: sessionImport.createSessionImport({
    platform: process.platform,
    getPath: (name) => app.getPath(name),
    env: process.env,
    home: require('os').homedir(),
    execFile: require('child_process').execFile
  })
});
