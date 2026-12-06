const { app, BrowserWindow, clipboard, dialog, ipcMain, globalShortcut, screen, session, desktopCapturer, shell } = require('electron');
const path = require('path');

app.disableHardwareAcceleration();

const store = require('./src/store');
const { captureScreenshot } = require('./src/screen');
const { transcribeSegments } = require('./src/stt');
const { createLLM, stopOllama } = require('./src/llm');
const { MODES, buildMeetingReply } = require('./src/prompts');
const { SOURCES, SPEECH_PAUSE_MS, audioTime, createMeeting, latestExchange } = require('./src/meeting');
const { createHistory } = require('./src/history');

const history = createHistory(path.join(app.getPath('userData'), 'transcripts'));
const state = { phase: 'idle', busy: false, sources: {}, saveFailed: false };
const FLUSH_MS = 200;
const AUDIO_FRAME_GRACE_MS = 275; // The renderer forwards audio in 256 ms frames.
const MAX_REPLY_TAIL_MS = 4000;
const MIN_WIDTH = 360;
const MIN_HEIGHT = 335;
let win = null;
let meeting = null;
let finishedMeeting = null;
let finishing = null;
let pendingSnapshot = null;
let flushTimer = null;
let globalReplyShortcut = false;
let quitRequested = false;
let quitReady = false;

function send(channel, data) { if (win && !win.isDestroyed()) win.webContents.send(channel, data); }

// -------- window --------
function limitBounds(bounds, area = screen.getDisplayMatching(bounds).workArea) {
  const width = Math.min(area.width, Math.max(MIN_WIDTH, Math.round(bounds.width)));
  const height = Math.min(area.height, Math.max(MIN_HEIGHT, Math.round(bounds.height)));
  return {
    x: Math.min(area.x + area.width - width, Math.max(area.x, bounds.x)),
    y: Math.min(area.y + area.height - height, Math.max(area.y, bounds.y)),
    width, height
  };
}

function keepWindowOnDisplay() {
  if (win && !win.isDestroyed()) win.setBounds(limitBounds(win.getBounds()));
}

function createWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const saved = store.getSettings().windowBounds;
  const bounds = saved || { x: Math.round(workArea.x + (workArea.width - 700) / 2), y: workArea.y + 6, width: 700, height: 600 };
  const window = new BrowserWindow({
    ...limitBounds(bounds),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: true,
    alwaysOnTop: true,
    fullscreenable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  win = window;

  window.setContentProtection(!process.env.CUE_NO_PROTECT);
  window.setAlwaysOnTop(true, 'screen-saver', 1);
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  if (typeof window.setHiddenInMissionControl === 'function') window.setHiddenInMissionControl(true);

  let saveBoundsTimer;
  const saveBounds = () => {
    clearTimeout(saveBoundsTimer);
    if (!window.isDestroyed() && !window.isMinimized()) store.setSettings({ windowBounds: window.getBounds() });
  };
  const scheduleSave = () => {
    clearTimeout(saveBoundsTimer);
    saveBoundsTimer = setTimeout(saveBounds, 250);
  };
  window.on('move', scheduleSave);
  window.on('resize', scheduleSave);
  window.on('close', saveBounds);
  window.webContents.on('did-finish-load', () => window.showInactive());
  window.webContents.on('render-process-gone', (_e, details) => {
    console.log('[cue] renderer gone', JSON.stringify(details));
    if (meeting && state.phase === 'listening') void stopCapture(meeting.id);
  });
  window.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

// -------- meeting capture --------
function captureState() {
  return {
    phase: state.phase,
    sources: state.sources,
    saveFailed: state.saveFailed,
    globalReplyShortcut,
    meeting: state.saveFailed ? finishedMeeting : meeting && { id: meeting.id }
  };
}

function startCapture() {
  if (state.phase !== 'idle' || state.saveFailed) return null;
  state.phase = 'listening';
  state.sources = { you: 'connecting', them: 'connecting' };
  finishedMeeting = null;
  const warnings = new Set();
  const next = createMeeting({
    transcribe: transcribeSegments,
    onError(speaker, error) {
      if (warnings.has(speaker)) return;
      warnings.add(speaker);
      send('status', { message: `${speaker === 'you' ? 'Microphone' : 'System audio'} transcription: ${error.message}` });
    }
  });
  meeting = next;
  flushTimer = setInterval(() => { if (!pendingSnapshot) next.flushReady(); }, FLUSH_MS);
  void createLLM(store.getSettings()).warm().catch((error) => console.warn('[cue] Model warm-up:', error.message));
  send('capture:state', captureState());
  return next.id;
}

async function saveFinishedMeeting() {
  try {
    await history.save(finishedMeeting);
    state.saveFailed = false;
  } catch (error) {
    state.saveFailed = true;
    console.warn('[history] Could not save a meeting:', error.code || error.name);
  }
  state.phase = 'idle';
  send('capture:state', captureState());
}

function stopCapture(id) {
  if (id !== meeting?.id) return;
  if (state.phase !== 'listening') return finishing;
  const stoppedAt = Date.now();
  state.phase = 'finishing';
  clearInterval(flushTimer);
  const stoppedMeeting = meeting;
  send('capture:state', captureState());
  pendingSnapshot?.();
  finishing = (async () => {
    await stoppedMeeting.flush();
    finishedMeeting = stoppedMeeting.summary(stoppedAt);
    await saveFinishedMeeting();
  })().finally(() => { finishing = null; });
  return finishing;
}

function snapshotTranscript(current, pressedAt) {
  return new Promise((resolve) => {
    const deadline = pressedAt + MAX_REPLY_TAIL_MS;
    let timer;
    function finish(cutoff = Math.min(audioTime(), deadline)) {
      clearTimeout(timer);
      pendingSnapshot = null;
      resolve(current.flush(cutoff).then(() => ({ transcript: current.getTurns(cutoff), cutoff })));
    }
    function check() {
      const last = current.lastSpeechAt();
      const now = audioTime();
      if (last < pressedAt - SPEECH_PAUSE_MS) finish(pressedAt);
      else if (now - last >= SPEECH_PAUSE_MS || now >= deadline) finish();
      else timer = setTimeout(check, Math.min(100, deadline - now));
    }
    pendingSnapshot = finish;
    timer = setTimeout(check, AUDIO_FRAME_GRACE_MS);
  });
}

// -------- feature runner --------
async function runFeature(mode, userText) {
  if (mode === 'shortcut') mode = state.phase === 'listening' ? 'meeting' : 'assist';
  if (mode === 'say' && state.phase === 'listening') mode = 'meeting';
  if (state.busy) {
    send('status', { message: 'A reply is already in progress.' });
    return;
  }
  const def = MODES[mode];
  if (!def && mode !== 'meeting') return;
  state.busy = true;
  try {
    const settings = store.getSettings();
    const llm = createLLM(settings);
    const current = meeting;
    let response;
    let imageDataUrl = null;
    if (mode === 'meeting') {
      const pressedAt = audioTime();
      send('llm:prepare', { meetingId: current.id });
      const { transcript, cutoff } = await snapshotTranscript(current, pressedAt);
      const exchange = latestExchange(transcript, cutoff);
      if (!exchange.length) {
        send('status', { message: 'Listen for their next question or comment, then press ⌘↵.' });
        return;
      }
      response = buildMeetingReply(exchange, settings.replyInstructions, transcript);
      send('llm:start', { small: true, meetingId: current.id });
    } else {
      const userBubble = def.userBubble !== null ? def.userBubble : (mode === 'ask' ? userText : null);
      const transcript = mode === 'leetcode' ? [] : current?.getTurns() || [];
      send('llm:start', { userBubble, small: !!def.small, meetingId: transcript.length ? current.id : undefined });

      if (def.needsScreen) {
        if (await llm.supportsImages()) {
          try { imageDataUrl = await captureScreenshot(); } catch { /* report unavailable capture below */ }
          if (!imageDataUrl) {
            const message = 'Screen capture is unavailable. Check Screen & System Audio Recording in System Settings.';
            if (mode === 'leetcode') throw new Error(message);
            send('status', { message });
          }
        } else {
          const message = 'Choose a local model with vision in Settings to use screen context.';
          if (mode === 'leetcode') throw new Error(message);
          send('status', { message });
        }
      }

      response = { system: def.system, text: def.build({ transcript, userText: userText || '' }) };
    }

    await llm.stream({
      system: response.system,
      turns: [{ role: 'user', text: response.text }],
      imageDataUrl,
      live: mode === 'meeting',
      onToken: (text) => send('llm:token', { text })
    });
  } catch (error) {
    send('llm:error', { message: 'Error: ' + error.message });
  } finally {
    state.busy = false;
    send('llm:done', {});
  }
}

// -------- IPC --------
ipcMain.handle('settings:get', () => store.getSettings());
ipcMain.handle('settings:set', (_e, patch) => store.setSettings(patch));
ipcMain.handle('capture:start', startCapture);
ipcMain.handle('capture:stop', (_e, id) => stopCapture(id));
ipcMain.handle('capture:state', captureState);
ipcMain.on('capture:pcm', (_e, { id, speaker, pcm, end }) => {
  if (state.phase === 'listening' && id === meeting?.id && pcm instanceof ArrayBuffer) {
    meeting.append(speaker, Buffer.from(pcm), end);
  }
});
ipcMain.on('capture:source', (_e, { id, speaker, status }) => {
  if (state.phase !== 'listening' || id !== meeting?.id || !SOURCES.includes(speaker)) return;
  if (status !== 'active' && status !== 'unavailable') return;
  state.sources[speaker] = status;
  send('capture:sources', { id, sources: state.sources });
});
ipcMain.handle('history:retry', () => {
  if (state.phase !== 'idle' || !state.saveFailed) return;
  state.phase = 'finishing';
  send('capture:state', captureState());
  finishing = saveFinishedMeeting().finally(() => { finishing = null; });
  return finishing;
});
ipcMain.handle('history:list', () => history.list());
ipcMain.handle('history:open', (_e, id) => history.open(id));
ipcMain.handle('history:copy', (_e, text) => { if (typeof text === 'string') clipboard.writeText(text); });
ipcMain.handle('history:delete', async (_e, id) => {
  await history.remove(id);
  if (finishedMeeting?.id === id && !state.saveFailed) {
    finishedMeeting = null;
    meeting = null;
    send('capture:state', captureState());
  }
});
ipcMain.on('ask', (_e, payload) => runFeature(payload.mode, payload.text));
ipcMain.on('window:resize', (_e, { width, height }) => {
  if (!win || win.isDestroyed() || !Number.isFinite(width) || !Number.isFinite(height)) return;
  const current = win.getBounds();
  win.setBounds(limitBounds({ ...current, width, height }, screen.getDisplayMatching(current).workArea));
});
ipcMain.on('mouse:ignore', (_e, v) => { if (win && !win.isDestroyed()) win.setIgnoreMouseEvents(!!v, { forward: true }); });
ipcMain.on('open-pane', (_e, url) => { shell.openExternal(url).catch(() => {}); });
ipcMain.on('log', (_e, msg) => console.log('[renderer]', msg));

// -------- lifecycle --------
app.whenReady().then(() => {
  if (process.platform === 'darwin') app.setActivationPolicy('regular');

  const allowMedia = (permission) => permission === 'media' || permission === 'microphone' || permission === 'audioCapture' || permission === 'display-capture';
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(allowMedia(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowMedia(permission));

  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    desktopCapturer.getSources({ types: ['screen'] }).then((sources) => {
      if (sources.length) callback({ video: sources[0], audio: 'loopback' });
      else callback();
    }).catch(() => callback());
  }, { useSystemPicker: false });

  globalReplyShortcut = globalShortcut.register('CommandOrControl+Return', () => runFeature('shortcut'));
  globalShortcut.register('CommandOrControl+H', () => runFeature('leetcode'));
  globalShortcut.register('CommandOrControl+Shift+X', () => app.quit());
  screen.on('display-removed', keepWindowOnDisplay);
  screen.on('display-metrics-changed', keepWindowOnDisplay);
  createWindow();

  app.on('activate', () => {
    if (!win || win.isDestroyed()) {
      createWindow();
      return;
    }
    if (win.isMinimized()) win.restore();
    win.show();
    send('window:reopen');
  });
});

app.on('before-quit', (event) => {
  if (quitReady || (state.phase === 'idle' && !state.saveFailed)) return;
  event.preventDefault();
  if (quitRequested) return;
  quitRequested = true;
  void (async () => {
    await stopCapture(meeting?.id);
    if (state.saveFailed) {
      const options = {
        type: 'warning', message: 'Cue could not save this meeting.',
        buttons: ['Keep Cue open', 'Quit without saving'], defaultId: 0, cancelId: 0
      };
      const choice = await (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
      if (choice.response === 0) return;
    }
    quitReady = true;
    app.quit();
  })().finally(() => { quitRequested = false; });
});
app.on('will-quit', () => { globalShortcut.unregisterAll(); stopOllama(); });
app.on('window-all-closed', () => app.quit());
