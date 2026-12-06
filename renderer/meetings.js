(function () {
  const $ = (selector) => document.querySelector(selector);
  const label = (speaker) => speaker === 'you' ? 'You' : 'Them';
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  function timestamp(turn, meeting) {
    const seconds = Math.max(0, Math.floor((turn.start - meeting.startedAudioAt) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }

  function turnRow(turn, meeting) {
    const row = document.createElement('li');
    row.className = `turn turn-${turn.speaker === 'you' ? 'you' : 'them'}`;
    const heading = document.createElement('div');
    heading.className = 'turn-heading';
    const speaker = document.createElement('strong');
    speaker.textContent = label(turn.speaker);
    const time = document.createElement('span');
    time.textContent = timestamp(turn, meeting);
    heading.append(speaker, time);
    const text = document.createElement('p');
    text.textContent = turn.text;
    row.append(heading, text);
    return row;
  }

  function initMeetingPanel(cue, { showStatus, onMeetingChanged, setInteractive }) {
    const audio = window.createAudioCapture(cue);
    const stopButton = $('#stop-btn');
    let capture = { phase: 'idle', meeting: null, sources: {} };
    let changing = false;

    function updateNotice() {
      const listening = capture.phase === 'listening';
      const systemUnavailable = listening && capture.sources.them === 'unavailable';
      const micUnavailable = listening && capture.sources.you === 'unavailable';
      let message = '';
      if (capture.saveFailed) message = 'Could not save this transcript.';
      else if (systemUnavailable && micUnavailable) message = 'Microphone and system audio unavailable.';
      else if (systemUnavailable) message = 'System audio unavailable.';
      else if (micUnavailable) message = 'Microphone unavailable.';
      $('#capture-notice').hidden = !message;
      $('#source-status').textContent = message;
      $('#capture-settings').hidden = !systemUnavailable && !micUnavailable;
      $('#copy-current').hidden = !capture.saveFailed || !capture.meeting?.turns?.length;
      $('#retry-save').hidden = !capture.saveFailed;
      $('#retry-save').disabled = capture.phase === 'finishing';
    }

    function updateButton() {
      const listening = capture.phase === 'listening';
      $('#listen-label').textContent = capture.phase === 'finishing' ? 'Finishing…' : listening ? 'Stop' : 'Listen';
      $('#live-dot').classList.toggle('off', !listening);
      stopButton.classList.toggle('active', listening);
      stopButton.setAttribute('aria-pressed', String(listening));
      stopButton.disabled = changing || capture.phase === 'finishing' || capture.saveFailed;
    }

    function setCapture(next) {
      const sameMeeting = next.meeting?.id === capture.meeting?.id;
      capture = next;
      if (capture.phase !== 'listening') audio.release();
      if (!sameMeeting) onMeetingChanged(capture.meeting?.id);
      updateNotice();
      updateButton();
    }

    async function copy(meeting) {
      if (!meeting?.turns?.length) return;
      const lines = meeting.turns.map((turn) => `[${timestamp(turn, meeting)}] ${label(turn.speaker)}: ${turn.text}`);
      await cue.copyTranscript(`${date.format(new Date(meeting.startedAt))}\n\n${lines.join('\n')}`);
      showStatus('Transcript copied.');
    }

    stopButton.addEventListener('click', async () => {
      if (changing || capture.phase === 'finishing') return;
      changing = true;
      updateButton();
      try {
        if (capture.phase === 'listening') await audio.stop();
        else await audio.start();
      } catch {
        showStatus('Could not change the listening state. Try again.');
        setCapture(await cue.captureState());
      } finally {
        changing = false;
        updateButton();
      }
    });
    $('#capture-settings').addEventListener('click', () => {
      const pane = capture.sources.them === 'unavailable' ? 'Privacy_ScreenCapture' : 'Privacy_Microphone';
      cue.openPane(`x-apple.systempreferences:com.apple.preference.security?${pane}`);
    });
    $('#copy-current').addEventListener('click', () => void copy(capture.meeting).catch(() => showStatus('Could not copy the transcript.')));
    $('#retry-save').addEventListener('click', () => void cue.retryTranscript());
    cue.on('capture:state', setCapture);
    cue.on('capture:sources', ({ id, sources }) => {
      if (id !== capture.meeting?.id) return;
      capture.sources = sources;
      updateNotice();
    });

    const historyScrim = $('#history-scrim');
    const status = $('#history-status');
    const list = $('#history-list');
    const detail = $('#history-detail');
    const confirmDeletion = $('#history-delete-confirm');
    const historyActions = $('#history-actions');
    let opened = null;
    let navigation = 0;

    function historyStatus(message) {
      status.textContent = message;
      status.hidden = !message;
    }

    function closeHistory() {
      navigation++;
      historyScrim.classList.add('hidden');
      $('#history-btn').focus();
    }

    async function showHistory() {
      const request = ++navigation;
      opened = null;
      $('#history-title').textContent = 'Transcript history';
      $('#history-back').hidden = true;
      detail.hidden = true;
      historyActions.hidden = true;
      confirmDeletion.hidden = true;
      list.hidden = false;
      list.replaceChildren();
      historyStatus('Loading history…');
      try {
        const sessions = await cue.listTranscripts();
        if (request !== navigation) return;
        historyStatus(sessions.length ? '' : 'Saved meetings will appear here.');
        for (const { id, startedAt, count } of sessions) {
          const item = document.createElement('li');
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'history-entry';
          const title = document.createElement('span');
          title.textContent = date.format(new Date(startedAt));
          const size = document.createElement('span');
          size.textContent = `${count} ${count === 1 ? 'turn' : 'turns'}`;
          button.append(title, size);
          button.addEventListener('click', () => void showSaved(id));
          item.append(button);
          list.append(item);
        }
      } catch {
        if (request === navigation) historyStatus('Could not load transcript history.');
      }
    }

    async function showSaved(id) {
      const request = ++navigation;
      historyStatus('Opening transcript…');
      try {
        const saved = await cue.openTranscript(id);
        if (request !== navigation) return;
        opened = saved;
        $('#history-title').textContent = date.format(new Date(saved.startedAt));
        $('#history-back').hidden = false;
        list.hidden = true;
        detail.hidden = false;
        historyActions.hidden = false;
        confirmDeletion.hidden = true;
        $('#history-copy').hidden = !saved.turns.length;
        $('#history-turns').replaceChildren(...saved.turns.map((turn) => turnRow(turn, saved)));
        detail.scrollTop = 0;
        historyStatus(saved.turns.length ? '' : 'No speech transcribed.');
      } catch {
        if (request === navigation) historyStatus('Could not open this transcript.');
      }
    }

    $('#history-btn').addEventListener('click', () => {
      historyScrim.classList.remove('hidden');
      setInteractive();
      $('#history-close').focus();
      void showHistory();
    });
    $('#history-close').addEventListener('click', closeHistory);
    $('#history-back').addEventListener('click', () => void showHistory());
    historyScrim.addEventListener('click', (event) => { if (event.target === historyScrim) closeHistory(); });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !historyScrim.classList.contains('hidden')) closeHistory();
    });
    $('#history-copy').addEventListener('click', () => void copy(opened).then(() => historyStatus('Transcript copied.'), () => historyStatus('Could not copy the transcript.')));
    $('#history-delete').addEventListener('click', () => {
      confirmDeletion.hidden = false;
      $('#history-keep').focus();
    });
    $('#history-keep').addEventListener('click', () => { confirmDeletion.hidden = true; });
    $('#history-confirm-delete').addEventListener('click', async (event) => {
      if (!opened) return;
      const request = navigation;
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await cue.deleteTranscript(opened.id);
        if (request === navigation) await showHistory();
      } catch {
        if (request === navigation) historyStatus('Could not delete this transcript.');
      } finally {
        button.disabled = false;
      }
    });

    return {
      current: () => capture,
      closeHistory,
      async sync() {
        const snapshot = await cue.captureState();
        setCapture(snapshot);
        if (snapshot.phase === 'listening') await cue.captureStop(snapshot.meeting.id);
      }
    };
  }

  window.initMeetingPanel = initMeetingPanel;
})();
