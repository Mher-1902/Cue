/* cue renderer — UI state, mic capture, IPC, streaming render. */
(function () {
  const { icon } = window.ICONS;
  const cue = window.cue; // exposed by preload
  const $ = (s) => document.querySelector(s);

  // ---- paint icons -------------------------------------------------------
  $('#logo-btn').innerHTML = icon('logo', { size: 18 });
  $('.tb-hide .chev').innerHTML = icon('chevron-down', { size: 14 });
  $('#stop-btn .ic').innerHTML = icon('stop-square', { size: 14 });
  document.querySelector('.act[data-mode="assist"] .ic').innerHTML = icon('sparkles', { size: 16 });
  document.querySelector('.act[data-mode="say"] .ic').innerHTML = icon('wand-sparkles', { size: 16 });
  document.querySelector('.act[data-mode="followup"] .ic').innerHTML = icon('message-circle', { size: 16 });
  document.querySelector('.act[data-mode="recap"] .ic').innerHTML = icon('refresh-cw', { size: 16 });
  $('#smart-toggle .ic').innerHTML = icon('zap', { size: 14 });
  $('#more-btn').innerHTML = icon('more-horizontal', { size: 18 });
  $('#send-btn').innerHTML = icon('play', { size: 15 });

  // ---- state -------------------------------------------------------------
  let settings = null;
  let busy = false;
  let responseMeetingId = null;
  let ignoreResponse = false;
  let aiEl = null;       // current streaming <div class="ai-text">
  let caretEl = null;

  const messages = $('#messages');
  const responsePane = $('#response-pane');
  const replyProgress = $('#reply-progress');
  const meetingPanel = window.initMeetingPanel(cue, {
    showStatus,
    setInteractive: () => setIgnore(false),
    onMeetingChanged(id) {
      if (responseMeetingId && id !== responseMeetingId) {
        ignoreResponse = true;
        replyProgress.hidden = true;
        clearMessages();
        responseMeetingId = null;
      }
    }
  });

  function esc(s) { return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  // minimal, safe markdown: fenced code, bullets, inline code, bold, paragraphs
  function renderMarkdown(text) {
    const lines = text.split('\n');
    let html = '', inCode = false, inList = false, buf = [];
    const flushP = () => { if (buf.length) { html += '<p>' + inline(buf.join(' ')) + '</p>'; buf = []; } };
    const inline = (s) => esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    for (const raw of lines) {
      const line = raw;
      if (/^```/.test(line.trim())) {
        if (!inCode) { flushP(); if (inList) { html += '</ul>'; inList = false; } html += '<pre><code>'; inCode = true; }
        else { html += '</code></pre>'; inCode = false; }
        continue;
      }
      if (inCode) { html += esc(line) + '\n'; continue; }
      if (/^\s*[-*]\s+/.test(line)) { flushP(); if (!inList) { html += '<ul>'; inList = true; } html += '<li>' + inline(line.replace(/^\s*[-*]\s+/, '')) + '</li>'; continue; }
      if (line.trim() === '') { flushP(); if (inList) { html += '</ul>'; inList = false; } continue; }
      buf.push(line.trim());
    }
    flushP(); if (inList) html += '</ul>'; if (inCode) html += '</code></pre>';
    return html;
  }

  function clearMessages() { messages.replaceChildren(); aiEl = null; caretEl = null; }

  function addUserBubble(text) {
    const b = document.createElement('div');
    b.className = 'user-bubble';
    b.textContent = text;
    messages.appendChild(b);
  }

  function startAi(small) {
    aiEl = document.createElement('div');
    aiEl.className = 'ai-text' + (small ? ' small' : '');
    aiEl.dataset.raw = '';
    caretEl = document.createElement('span');
    caretEl.className = 'ai-caret';
    aiEl.appendChild(caretEl);
    messages.appendChild(aiEl);
  }

  function appendToken(t) {
    if (!aiEl) startAi(false);
    const follow = responsePane.scrollHeight - responsePane.scrollTop - responsePane.clientHeight < 38;
    aiEl.dataset.raw += t;
    const span = document.createElement('span');
    span.className = 'w';
    span.textContent = t;
    aiEl.insertBefore(span, caretEl);
    if (follow) responsePane.scrollTop = responsePane.scrollHeight;
  }

  function finalizeAi() {
    if (!aiEl) return;
    const raw = aiEl.dataset.raw || '';
    aiEl.innerHTML = renderMarkdown(raw);
    window.renderReplyMath(aiEl);
    aiEl = null; caretEl = null;
  }

  function setBusy(v) { busy = v; $('#send-btn').classList.toggle('busy', v); }

  // ---- actions -----------------------------------------------------------
  function runMode(mode, text) {
    cue.ask({ mode, text: text || '' });
  }

  document.querySelectorAll('.act').forEach((btn) => {
    btn.addEventListener('click', () => runMode(btn.dataset.mode, ''));
  });

  const input = $('#input');
  const placeholder = $('#placeholder');
  const composer = $('#composer');

  function syncPlaceholder() {
    placeholder.classList.toggle('hidden', input.value.length > 0 || document.activeElement === input);
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 140) + 'px';
  }
  input.addEventListener('input', syncPlaceholder);
  input.addEventListener('focus', () => { composer.classList.add('focused'); placeholder.classList.add('hidden'); });
  input.addEventListener('blur', () => { composer.classList.remove('focused'); syncPlaceholder(); });
  $('#input-area').addEventListener('click', () => input.focus());

  function send() {
    if (busy) return;
    const text = input.value.trim();
    if (!text) { runMode('assist', ''); return; }
    input.value = ''; syncPlaceholder();
    runMode('ask', text);
  }
  $('#send-btn').addEventListener('click', send);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.metaKey) { e.preventDefault(); send(); }
  });

  // Smart toggle
  const smartBtn = $('#smart-toggle');
  smartBtn.addEventListener('click', async () => {
    settings.smart = !settings.smart;
    smartBtn.classList.toggle('on', settings.smart);
    await cue.settingsSet({ smart: settings.smart });
  });

  // Hide / collapse
  function setPanelCollapsed(collapsed) {
    $('#panel').classList.toggle('collapsed', collapsed);
    $('#hide-btn').classList.toggle('collapsed', collapsed);
    $('#hide-btn span:last-child').textContent = collapsed ? 'Show' : 'Hide';
    $('#hide-btn').setAttribute('aria-expanded', String(!collapsed));
    $('#resize-grip').hidden = collapsed;
    $('#live-dot').style.display = collapsed ? 'none' : '';
  }
  $('#hide-btn').addEventListener('click', () => {
    setPanelCollapsed(!$('#panel').classList.contains('collapsed'));
  });
  cue.on('window:reopen', () => setPanelCollapsed(false));

  // ---- events from main --------------------------------------------------
  cue.on('llm:prepare', ({ meetingId }) => {
    responseMeetingId = meetingId;
    ignoreResponse = meetingPanel.current().meeting?.id !== meetingId;
    replyProgress.textContent = 'Finishing transcription…';
    replyProgress.hidden = ignoreResponse;
    if (!ignoreResponse) {
      clearMessages();
      $('#cue-status').classList.remove('show');
      setPanelCollapsed(false);
    }
    setBusy(true);
  });
  cue.on('llm:start', ({ userBubble, small, meetingId }) => {
    responseMeetingId = meetingId || null;
    ignoreResponse = Boolean(meetingId && meetingPanel.current().meeting?.id !== meetingId);
    replyProgress.textContent = 'Generating reply…';
    replyProgress.hidden = ignoreResponse;
    setBusy(true);
    if (ignoreResponse) return;
    setPanelCollapsed(false);
    clearMessages();
    if (userBubble) addUserBubble(userBubble);
    startAi(!!small);
    responsePane.scrollTop = 0;
  });
  cue.on('llm:token', ({ text }) => {
    if (ignoreResponse) return;
    replyProgress.hidden = true;
    appendToken(text);
  });
  cue.on('llm:done', () => { replyProgress.hidden = true; finalizeAi(); setBusy(false); });
  cue.on('llm:error', ({ message }) => {
    if (ignoreResponse) return;
    if (!aiEl) startAi(true);
    if (aiEl.dataset.raw) showStatus(message);
    else aiEl.dataset.raw = message;
  });
  let statusTimer = null;
  function showStatus(message) {
    const el = $('#cue-status');
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => el.classList.remove('show'), 11000);
  }
  cue.on('status', ({ message }) => { cue.log('[status] ' + message); showStatus(message); });

  // ---- settings ----------------------------------------------------------
  const scrim = $('#settings-scrim');
  const replyInstructions = $('#reply-instructions');
  function openSettings(focus = $('#model-name')) {
    if (!settings) return;
    if (!$('#history-scrim').classList.contains('hidden')) meetingPanel.closeHistory();
    fillSettings();
    scrim.classList.remove('hidden');
    setIgnore(false);
    focus.focus();
  }
  function closeSettings() { saveSettings(); scrim.classList.add('hidden'); }
  $('#more-btn').addEventListener('click', () => openSettings());
  $('#instructions-btn').addEventListener('click', () => openSettings(replyInstructions));
  $('#s-close').addEventListener('click', closeSettings);
  scrim.addEventListener('click', (e) => { if (e.target === scrim) closeSettings(); });

  function fillSettings() {
    $('#model-name').value = settings.model;
    replyInstructions.value = settings.replyInstructions;
  }
  async function saveSettings() {
    const saved = await cue.settingsSet({ model: $('#model-name').value });
    settings.model = saved.model;
  }

  replyInstructions.addEventListener('input', () => {
    settings.replyInstructions = replyInstructions.value;
    void cue.settingsSet({ replyInstructions: settings.replyInstructions });
  });

  // ---- global keys -------------------------------------------------------
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !scrim.classList.contains('hidden')) closeSettings();
    if (e.metaKey && e.key === ',') { e.preventDefault(); openSettings(); }
    if (e.metaKey && e.key === 'Enter') {
      e.preventDefault();
      if (!meetingPanel.current().globalReplyShortcut && !e.repeat) runMode('shortcut');
    }
  });

  // ---- click-through: only the UI blocks the mouse; empty gaps pass to your screen ----
  let ignoring = null;
  let dragResize = null;
  function setIgnore(v) { if (v !== ignoring) { ignoring = v; cue.setIgnoreMouse(v); } }
  const grip = $('#resize-grip');
  grip.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    dragResize = { x: event.screenX, y: event.screenY, width: window.innerWidth, height: window.innerHeight };
    setIgnore(false);
    grip.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  grip.addEventListener('pointermove', (event) => {
    if (!dragResize) return;
    cue.resizeWindow(dragResize.width + event.screenX - dragResize.x, dragResize.height + event.screenY - dragResize.y);
  });
  grip.addEventListener('lostpointercapture', () => { dragResize = null; });
  grip.addEventListener('keydown', (event) => {
    const steps = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] };
    if (!steps[event.key]) return;
    const [width, height] = steps[event.key];
    event.preventDefault();
    cue.resizeWindow(window.innerWidth + width, window.innerHeight + height);
  });
  document.addEventListener('mousemove', (e) => {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const overUI = Boolean(el?.closest('#toolbar, #panel, #settings-scrim, #onboard-scrim, #history-scrim, #resize-grip'));
    const edge = !grip.hidden && Math.min(e.clientX, e.clientY, window.innerWidth - e.clientX, window.innerHeight - e.clientY) <= 6;
    setIgnore(!overUI && !edge && !dragResize);
  });
  setIgnore(true); // start fully click-through; hovering the panel re-enables it

  // ---- onboarding / first-run tutorial -----------------------------------
  const obScrim = $('#onboard-scrim');
  const OB_STEPS = [
    {
      icon: '👋',
      title: 'Welcome to Cue',
      body: 'Cue helps you ask about your screen, take meeting notes, and work through code. <strong>Gemma 4 and speech transcription run on your Mac.</strong>'
    },
    {
      icon: '🔐',
      title: 'Allow screen and audio access',
      body: 'Allow <strong>Screen &amp; System Audio Recording</strong> to ask about your screen. When you start listening, allow the macOS prompts for <strong>Microphone</strong> and <strong>System Audio Recording</strong>. Choose <strong>Quit &amp; Reopen</strong> if macOS asks.',
      buttons: [
        { label: 'Open Microphone settings', action: () => cue.openPane('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone') },
        { label: 'Open Screen Recording settings', action: () => cue.openPane('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture') }
      ]
    },
    {
      icon: '💻',
      title: 'Use a local model',
      body: 'Cue runs Gemma 4 through Ollama on your Mac. To get the default model, run <code>ollama pull gemma4:26b-nvfp4</code> once. Change the installed model in Settings. Listening uses whisper.cpp on this Mac.',
      buttons: [{ label: 'Open cue Settings', action: () => { finishOnboard(); openSettings(); } }]
    },
    {
      icon: '🪟',
      title: 'Open Cue from the Dock',
      body: 'Drag Cue by its top bar to move it and use the lower corner to resize it. <strong>Hide</strong> collapses the panel. Click Cue in the Dock to bring it back.'
    },
    {
      icon: '✨',
      title: 'You’re all set',
      body: 'Start with <strong>Listen</strong>. <strong>⌘↵</strong> suggests a reply to the latest exchange during a call. <strong>Stop</strong> saves the transcript in <strong>History</strong>. Set your preferred tone in <strong>Reply instructions</strong>.'
    }
  ];
  let obIndex = 0;
  function renderOnboard() {
    const step = OB_STEPS[obIndex];
    $('#ob-icon').textContent = step.icon;
    $('#ob-title').textContent = step.title;
    $('#ob-body').innerHTML = step.body;
    const btns = $('#ob-buttons'); btns.innerHTML = '';
    (step.buttons || []).forEach((b) => { const el = document.createElement('button'); el.textContent = b.label; el.addEventListener('click', b.action); btns.appendChild(el); });
    const dots = $('#ob-dots'); dots.innerHTML = '';
    OB_STEPS.forEach((_, i) => { const d = document.createElement('span'); if (i === obIndex) d.className = 'on'; dots.appendChild(d); });
    $('#ob-back').style.visibility = obIndex === 0 ? 'hidden' : 'visible';
    $('#ob-next').textContent = obIndex === OB_STEPS.length - 1 ? 'Done' : 'Next';
    $('#ob-skip').style.visibility = obIndex === OB_STEPS.length - 1 ? 'hidden' : 'visible';
  }
  function showOnboard() { obIndex = 0; renderOnboard(); obScrim.classList.remove('hidden'); setIgnore(false); }
  async function finishOnboard() {
    obScrim.classList.add('hidden');
    if (settings && !settings.onboarded) { settings.onboarded = true; await cue.settingsSet({ onboarded: true }); }
  }
  $('#ob-next').addEventListener('click', () => { if (obIndex === OB_STEPS.length - 1) finishOnboard(); else { obIndex++; renderOnboard(); } });
  $('#ob-back').addEventListener('click', () => { if (obIndex > 0) { obIndex--; renderOnboard(); } });
  $('#ob-skip').addEventListener('click', finishOnboard);
  $('#logo-btn').addEventListener('click', showOnboard);

  // ---- boot --------------------------------------------------------------
  (async function boot() {
    settings = await cue.settingsGet();
    smartBtn.classList.toggle('on', !!settings.smart);
    syncPlaceholder();
    await meetingPanel.sync();
    if (!settings.onboarded) showOnboard();
  })();
})();
