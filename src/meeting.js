const { randomUUID } = require('node:crypto');
const { rms16 } = require('./wav');

const SOURCES = ['you', 'them'];
const BYTES_PER_MS = 32; // 16 kHz, 16-bit mono
const REPLY_WINDOW_MS = 45_000;
const TURN_GAP_MS = 2_500;
const SPEECH_PAUSE_MS = 450;
const MAX_SPEECH_CHUNK_MS = 8_000;
const RMS_GATE = 240;

function audioTime() { return performance.timeOrigin + performance.now(); }

function compareTurns(a, b) { return a.start - b.start || a.end - b.end; }

function normalizedWords(text) { return text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []; }

function removeMicEcho(turns) {
  const remote = turns.filter(({ speaker }) => speaker === 'them');
  let first = 0;
  return turns.filter((turn) => {
    if (turn.speaker !== 'you') return true;
    const words = normalizedWords(turn.text);
    if (words.length < 4) return true;
    const phrase = ` ${words.join(' ')} `;
    while (remote[first]?.end <= turn.start) first++;
    for (let index = first; index < remote.length && remote[index].start < turn.end; index++) {
      const candidate = remote[index];
      if (candidate.end <= turn.start || Math.abs(candidate.start - turn.start) > 1200) continue;
      if (` ${normalizedWords(candidate.text).join(' ')} `.includes(phrase)) return false;
    }
    return true;
  });
}

function latestExchange(transcript, cutoff) {
  const recent = transcript.filter(({ start, end }) => start >= cutoff - REPLY_WINDOW_MS && end <= cutoff);
  const last = recent.findLastIndex(({ speaker }) => speaker === 'them');
  if (last < 0) return [];

  // A brief acknowledgment from the mic can occur in the middle of a question.
  let first = last;
  for (let index = last - 1; index >= 0; index--) {
    const turn = recent[index];
    if (turn.speaker !== 'them') continue;
    if (recent[first].start - turn.end > TURN_GAP_MS) break;
    first = index;
  }
  if (recent[first - 1]?.speaker === 'you') first--;

  const groups = [];
  for (const turn of recent.slice(first)) {
    const prior = groups.at(-1);
    if (prior?.speaker === turn.speaker && turn.start <= prior.end + TURN_GAP_MS) {
      prior.end = Math.max(prior.end, turn.end);
      prior.text += ' ' + turn.text;
    } else {
      groups.push({ ...turn });
    }
  }
  return groups;
}

function createMeeting({ transcribe, onTurn = () => {}, onError, startedAt = Date.now(), startedAudioAt = audioTime() }) {
  const id = randomUUID();
  const feeds = Object.fromEntries(SOURCES.map((speaker) => [speaker, { pending: [], lastSpeechAt: -Infinity, job: Promise.resolve() }]));
  const transcript = [];

  function append(speaker, pcm, end) {
    if (!SOURCES.includes(speaker) || !Number.isFinite(end) || pcm.length < 2 || pcm.length % 2) return;
    const feed = feeds[speaker];
    const start = end - pcm.length / BYTES_PER_MS;
    if (end <= startedAudioAt) return;
    const speech = rms16(pcm) >= RMS_GATE;
    if (speech) feed.lastSpeechAt = end;
    feed.pending.push({ pcm, start, end, speech });
  }

  function flushFeed(speaker, cutoff) {
    const feed = feeds[speaker];
    const selected = [];
    while (feed.pending[0]?.start < cutoff) {
      const chunk = feed.pending.shift();
      if (chunk.end <= cutoff) {
        selected.push(chunk);
        continue;
      }
      const offset = Math.min(chunk.pcm.length, Math.floor((cutoff - chunk.start) * BYTES_PER_MS / 2) * 2);
      const boundary = chunk.start + offset / BYTES_PER_MS;
      const head = chunk.pcm.subarray(0, offset);
      const tail = chunk.pcm.subarray(offset);
      if (offset > 0) selected.push({ pcm: head, start: chunk.start, end: boundary, speech: rms16(head) >= RMS_GATE });
      feed.pending.unshift({ ...chunk, pcm: tail, start: boundary, speech: rms16(tail) >= RMS_GATE });
      break;
    }
    const firstSpeech = selected.findIndex(({ speech }) => speech);
    if (firstSpeech < 0) return;
    const lastSpeech = selected.findLastIndex(({ speech }) => speech);
    const chunks = selected.slice(Math.max(firstSpeech - 1, 0), lastSpeech + 2);
    const pcm = Buffer.concat(chunks.map((chunk) => chunk.pcm));
    const start = chunks[0].start;
    const end = chunks.at(-1).end;
    feed.job = feed.job.then(async () => {
      try {
        for (const segment of await transcribe(pcm)) {
          const turn = {
            speaker,
            start: Math.max(startedAudioAt, Math.min(end, start + segment.start)),
            end: Math.min(end, start + segment.end),
            text: segment.text
          };
          if (!turn.text || turn.end < turn.start) continue;
          transcript.push(turn);
          onTurn(turn);
        }
      } catch (error) {
        onError(speaker, error);
      }
    });
  }

  function flush(cutoff = Infinity) {
    for (const speaker of SOURCES) flushFeed(speaker, cutoff);
    return Promise.all(SOURCES.map((speaker) => feeds[speaker].job));
  }

  function flushReady() {
    for (const speaker of SOURCES) {
      const feed = feeds[speaker];
      const first = feed.pending.find(({ speech }) => speech);
      if (!first) {
        if (feed.pending.length > 1) feed.pending.splice(0, feed.pending.length - 1);
        continue;
      }
      const end = feed.pending.at(-1).end;
      if (end - feed.lastSpeechAt >= SPEECH_PAUSE_MS || end - first.start >= MAX_SPEECH_CHUNK_MS) flushFeed(speaker, end);
    }
  }

  function lastSpeechAt() {
    return Math.max(...SOURCES.map((speaker) => feeds[speaker].lastSpeechAt));
  }

  function getTurns(cutoff = Infinity) {
    return removeMicEcho(transcript.filter(({ end }) => end <= cutoff).sort(compareTurns));
  }

  function summary(endedAt = null) {
    return { id, startedAt, startedAudioAt, endedAt, turns: getTurns() };
  }

  return { id, append, flush, flushReady, lastSpeechAt, getTurns, summary };
}

module.exports = { SOURCES, SPEECH_PAUSE_MS, audioTime, compareTurns, createMeeting, latestExchange };
