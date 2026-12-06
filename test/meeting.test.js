const assert = require('node:assert/strict');
const { mkdtemp, rm, stat, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { createMeeting, latestExchange } = require('../src/meeting');
const { createHistory } = require('../src/history');
const { MODES, buildMeetingReply } = require('../src/prompts');

function audio(ms, value) { return Buffer.alloc(ms * 32, value); }

test('a shortcut splits a pending audio frame at the cutoff and preserves the rest', async () => {
  const record = createMeeting({
    startedAudioAt: 1000,
    transcribe: async (pcm) => [{ start: 0, end: pcm.length / 32, text: pcm.includes(48) ? 'After' : 'Before' }],
    onTurn() {},
    onError(speaker, error) { assert.fail(`${speaker} ${error.message}`); }
  });
  record.append('them', Buffer.concat([audio(150, 32), audio(106, 48)]), 1256);
  await record.flush(1150);
  assert.deepEqual(latestExchange(record.getTurns(1150), 1150).map(({ text }) => text), ['Before']);
  await record.flush();
  assert.deepEqual(record.getTurns().map(({ text }) => text), ['Before', 'After']);
  assert.equal(record.getTurns()[1].start, 1150);
});

test('overlapping feeds stay ordered by capture time even when transcription finishes out of order', async () => {
  const completed = [];
  let releaseMic;
  const mic = new Promise((resolve) => { releaseMic = resolve; });
  const record = createMeeting({
    startedAudioAt: 1000,
    transcribe: async (pcm) => {
      if (pcm[0] === 32) await mic;
      return [{ start: 0, end: pcm.length / 32, text: 'Spoken text' }];
    },
    onTurn(turn) { completed.push(turn.speaker); },
    onError(speaker, error) { assert.fail(`${speaker} ${error.message}`); }
  });
  record.append('you', audio(400, 32), 1500);
  record.append('them', audio(400, 48), 1550);
  const draining = record.flush();
  await new Promise(setImmediate);
  assert.deepEqual(completed, ['them']);
  releaseMic();
  await draining;
  assert.deepEqual(record.getTurns().map(({ speaker }) => speaker), ['you', 'them']);
  assert.ok(record.getTurns()[0].end > record.getTurns()[1].start);
});

test('reply uses the latest remote exchange and keeps voice instructions outside the transcript', () => {
  const transcript = [
    { speaker: 'them', start: 10, end: 1000, text: 'Earlier session topic' },
    { speaker: 'them', start: 50_000, end: 51_000, text: 'Previous remote turn' },
    { speaker: 'you', start: 52_000, end: 53_000, text: 'I can send the report.' },
    { speaker: 'them', start: 54_000, end: 55_000, text: 'Could you send it' },
    { speaker: 'them', start: 55_100, end: 56_000, text: 'by Thursday?' },
    { speaker: 'you', start: 56_200, end: 57_000, text: 'Let me check.' },
    { speaker: 'them', start: 58_000, end: 59_000, text: 'This happened after the shortcut' }
  ];
  const exchange = latestExchange(transcript, 57_000);
  const reply = buildMeetingReply(exchange, 'Keep it casual.', transcript);
  const prompt = JSON.parse(reply.text);
  assert.deepEqual(prompt.latestExchange, [
    { speaker: 'You', text: 'I can send the report.' },
    { speaker: 'Them', text: 'Could you send it by Thursday?' },
    { speaker: 'You', text: 'Let me check.' }
  ]);
  assert.match(prompt.earlierInThisSession, /Earlier session topic/);
  assert.match(prompt.earlierInThisSession, /Previous remote turn/);
  assert.doesNotMatch(reply.text, /after the shortcut/);
  assert.match(reply.system, /Keep it casual\./);
  assert.deepEqual(latestExchange(transcript, 110_000), []);
});

test('a pause queues speech for transcription before the shortcut and leaves an unfinished question buffered', async () => {
  const record = createMeeting({
    startedAudioAt: 0,
    transcribe: async (pcm) => [{ start: 0, end: pcm.length / 32, text: pcm.includes(48) ? 'Last part' : 'First part' }],
    onError(speaker, error) { assert.fail(`${speaker} ${error.message}`); }
  });
  record.append('them', audio(300, 32), 300);
  record.flushReady();
  await new Promise(setImmediate);
  assert.deepEqual(record.getTurns(), []);
  record.append('them', audio(500, 0), 800);
  record.flushReady();
  await new Promise(setImmediate);
  assert.deepEqual(record.getTurns().map(({ text }) => text), ['First part']);
  record.append('them', audio(300, 48), 1100);
  assert.equal(record.lastSpeechAt(), 1100);
  await record.flush(1100);
  assert.deepEqual(record.getTurns().map(({ text }) => text), ['First part', 'Last part']);
});

test('a multipart question keeps both speakers and removes matching microphone echo', async () => {
  const lines = {
    16: 'What day are we launching',
    32: 'What day are we launching',
    48: 'It is scheduled for Friday.',
    64: 'and who is sending the announcement?'
  };
  const record = createMeeting({
    startedAudioAt: 0,
    transcribe: async (pcm) => [{ start: 0, end: pcm.length / 32, text: lines[pcm[0]] }],
    onError(speaker, error) { assert.fail(`${speaker} ${error.message}`); }
  });
  record.append('them', audio(800, 16), 1800);
  record.append('you', audio(800, 32), 1900);
  await record.flush();
  record.append('you', audio(500, 48), 2700);
  record.append('them', audio(600, 64), 3200);
  await record.flush();
  assert.deepEqual(latestExchange(record.getTurns(), 3300).map(({ speaker, text }) => [speaker, text]), [
    ['them', lines[16]], ['you', lines[48]], ['them', lines[64]]
  ]);
});

test('a long session reserves room for early relevant details and recent discussion', () => {
  const first = { speaker: 'them', start: 0, end: 2500, text: 'The Atlas budget is exactly $17,500.' };
  const turns = [first];
  for (let index = 1; index < 1400; index++) {
    const start = index * 5000;
    turns.push({ speaker: 'you', start, end: start + 2500, text: `We reviewed the logistics and materials for delivery batch ${index}.` });
  }
  const cutoff = 7_200_000;
  const last = { speaker: 'them', start: cutoff - 2000, end: cutoff, text: 'What budget did we set for Atlas?' };
  turns.push(last);

  const exchange = latestExchange(turns, cutoff);
  const { earlierInThisSession, latestExchange: target } = JSON.parse(buildMeetingReply(exchange, '', turns).text);
  assert.match(earlierInThisSession, /Atlas budget is exactly \$17,500/);
  assert.match(earlierInThisSession, /delivery batch 1399/);
  assert.ok(Buffer.byteLength(earlierInThisSession) <= 4200);
  assert.deepEqual(target, [{ speaker: 'Them', text: last.text }]);

  const question = { userText: 'What is the Atlas budget?' };
  assert.match(MODES.ask.build({ ...question, transcript: turns }), /\$17,500/);
  assert.doesNotMatch(MODES.ask.build({ ...question, transcript: [last] }), /\$17,500/);
});

test('finished transcripts are private, reopen from disk, and can be removed individually', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'cue-history-test-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const folder = join(root, 'transcripts');
  const history = createHistory(folder);
  const record = createMeeting({ startedAt: 1000, startedAudioAt: 1000 });
  const session = record.summary(2000);
  await history.save(session);
  await writeFile(join(folder, 'invalid.json'), 'broken');
  const reopened = createHistory(folder);
  assert.deepEqual(await reopened.open(session.id), session);
  assert.equal((await reopened.list()).length, 1);
  assert.equal((await stat(join(folder, session.id + '.json'))).mode & 0o777, 0o600);
  await assert.rejects(reopened.open('../cue-data'), /Invalid meeting ID/);
  await reopened.remove(session.id);
  assert.deepEqual(await reopened.list(), []);
});
