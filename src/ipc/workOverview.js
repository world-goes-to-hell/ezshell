// The overview shortcut from another program aims at the monitor of that program for a moment (the window asks for
// the overview right after): the window moves there for the overview and goes back when it closes.
const AIM_MS = 3000;

/** The window's size on another monitor, in the middle of its work area (smaller if it does not fit) */
function placeOn(display, bounds) {
  const area = display.workArea ?? display.bounds;
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  return {
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.round((area.height - height) / 2),
    width, height
  };
}

/** Place the window for the external shortcut so the same terminal views stay interactive. */
function registerWorkOverviewIpc({ ipcMain, getDisplay, getWindow, isLocked }) {
  let overview = null;
  let aim = null;
  let requestSequence = 0;
  const takeAim = (requestId, win) => {
    if (!aim || aim.id !== requestId) return null;
    const current = aim;
    aim = null;
    return current.win === win && Date.now() - current.at <= AIM_MS ? current : null;
  };

  function putBack(current) {
    const { win, restore } = current;
    if (!restore || restore.done || win.isDestroyed()) return;
    restore.done = true;
    win.setBounds(restore.bounds);
    if (restore.maximized) win.maximize();
  }
  const belongsToWindow = (event, win) => win && !win.isDestroyed() && event.sender === win.webContents
    && event.senderFrame === win.webContents.mainFrame;

  function close(current) {
    if (overview !== current) return;
    overview = null;
    current.unsubscribe();
    if (current.win.isDestroyed()) return;
    if (current.changedFullscreen) {
      // Leaving fullscreen puts the window where it was just before (on the aimed monitor): then back home
      if (current.restore) {
        current.win.once('leave-full-screen', () => putBack(current));
        setTimeout(() => putBack(current), 600);
      }
      current.win.setFullScreen(false);
    } else putBack(current);
  }

  function cancel() {
    aim = null;
    if (overview) close(overview);
  }

  ipcMain.handle('work-overview-show', (event, requestId) => {
    const win = getWindow();
    if (!belongsToWindow(event, win) || isLocked() || overview) return false;
    const external = takeAim(requestId, win);
    if (!external) return false;
    const current = { win, changedFullscreen: false, unsubscribe: () => {} };
    const onClose = () => close(current);
    const onNavigation = details => { if (details.isMainFrame && !details.isSameDocument) onClose(); };
    overview = current;
    win.on('close', onClose);
    win.webContents.on('render-process-gone', onClose);
    win.webContents.on('did-start-navigation', onNavigation);
    current.unsubscribe = () => {
      win.removeListener('close', onClose);
      if (win.webContents && !win.webContents.isDestroyed()) {
        win.webContents.removeListener('render-process-gone', onClose);
        win.webContents.removeListener('did-start-navigation', onNavigation);
      }
    };

    if (!win.isFullScreen()) {
      try {
        const display = external.display;
        if (display && display.id !== getDisplay(win.getBounds()).id) {
          const maximized = win.isMaximized();
          current.restore = { bounds: maximized ? win.getNormalBounds() : win.getBounds(), maximized, done: false };
          if (maximized) win.unmaximize();
          win.setBounds(placeOn(display, win.getBounds()));
        }
        win.setFullScreen(true);
        current.changedFullscreen = true;
      } catch {
        // The existing window can still show the overview
        if (!current.changedFullscreen) putBack(current);
      }
    }
    return true;
  });

  ipcMain.on('work-overview-hide', event => {
    if (belongsToWindow(event, getWindow())) cancel();
  });

  return {
    /** A short-lived request for this window and the display of the external shortcut. */
    aimAt(display) {
      const win = getWindow();
      if (!win || win.isDestroyed() || isLocked() || overview) return null;
      aim = { id: ++requestSequence, win, display, at: Date.now() };
      return aim.id;
    },
    cancel
  };
}

module.exports = { registerWorkOverviewIpc, placeOn };
