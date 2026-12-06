(function () {
  const media = navigator.mediaDevices;
  const requests = {
    you: () => media.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }),
    them: () => media.getDisplayMedia({ video: true, audio: true })
  };

  function closeStream(stream) { stream?.getTracks().forEach((track) => track.stop()); }

  function createAudioCapture(cue) {
    let active = null;

    function release() {
      const capture = active;
      active = null;
      for (const disconnect of Object.values(capture?.disconnect || {})) disconnect();
      return capture;
    }

    async function connect(capture, speaker) {
      let stream;
      let context;
      try {
        // The loopback call must begin in the Start button’s user gesture.
        stream = await requests[speaker]();
        stream.getVideoTracks().forEach((track) => track.stop());
        const id = await capture.started;
        if (!id || active !== capture) { closeStream(stream); return; }
        // macOS can return an already-ended system-audio track when access is denied.
        const tracks = stream.getAudioTracks().filter((track) => track.readyState === 'live');
        if (!tracks.length) throw new Error('The system returned no live audio track.');

        context = new AudioContext({ sampleRate: 16_000 });
        const node = context.createMediaStreamSource(new MediaStream(tracks));
        const processor = context.createScriptProcessor(4096, 1, 1);
        const sink = context.createGain();
        sink.gain.value = 0;
        node.connect(processor);
        processor.connect(sink);
        sink.connect(context.destination);

        capture.disconnect[speaker] = () => {
          processor.onaudioprocess = null;
          processor.disconnect();
          node.disconnect();
          closeStream(stream);
          void context.close().catch(() => {});
          delete capture.disconnect[speaker];
        };
        for (const track of tracks) {
          track.addEventListener('ended', () => {
            if (active !== capture) return;
            capture.disconnect[speaker]?.();
            cue.audioSource({ id, speaker, status: 'unavailable' });
          }, { once: true });
        }

        processor.onaudioprocess = (event) => {
          if (active !== capture) return;
          const end = performance.timeOrigin + performance.now();
          const floats = event.inputBuffer.getChannelData(0);
          const pcm = new Int16Array(floats.length);
          for (let i = 0; i < floats.length; i++) {
            const sample = Math.max(-1, Math.min(1, floats[i]));
            pcm[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
          }
          cue.audioPcm({ id, speaker, pcm: pcm.buffer, end });
        };
        await context.resume();
        if (active === capture && capture.disconnect[speaker]) cue.audioSource({ id, speaker, status: 'active' });
      } catch (error) {
        if (capture.disconnect[speaker]) {
          capture.disconnect[speaker]();
        } else {
          closeStream(stream);
          if (context && context.state !== 'closed') void context.close().catch(() => {});
        }
        const id = await capture.started.catch(() => null);
        if (id && active === capture) {
          cue.log(`${speaker} audio: ${error.message}`);
          cue.audioSource({ id, speaker, status: 'unavailable' });
        }
      }
    }

    function start() {
      if (active) return active.started;
      const capture = { started: cue.captureStart(), disconnect: {} };
      active = capture;
      void connect(capture, 'them');
      void connect(capture, 'you');
      return capture.started.then((id) => {
        if (!id && active === capture) release();
        return id;
      }, (error) => {
        if (active === capture) release();
        throw error;
      });
    }

    async function stop() {
      const capture = release();
      const id = await capture?.started;
      if (id) await cue.captureStop(id);
    }

    return { start, stop, release };
  }

  window.createAudioCapture = createAudioCapture;
})();
