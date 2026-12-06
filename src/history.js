const { randomUUID } = require('node:crypto');
const { mkdir, readFile, readdir, rename, rm, writeFile } = require('node:fs/promises');
const { join } = require('node:path');

const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function createHistory(directory) {
  function filename(id) {
    if (typeof id !== 'string' || !ID.test(id)) throw new Error('Invalid meeting ID.');
    return join(directory, `${id}.json`);
  }

  async function open(id) {
    const meeting = JSON.parse(await readFile(filename(id), 'utf8'));
    if (meeting.id !== id || !Number.isFinite(meeting.startedAt) || !Array.isArray(meeting.turns)) {
      throw new Error('This transcript could not be read.');
    }
    return meeting;
  }

  async function list() {
    const names = await readdir(directory).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const meetings = [];
    for (const name of names) {
      if (!name.endsWith('.json') || !ID.test(name.slice(0, -5))) continue;
      try {
        const { id, startedAt, endedAt, turns } = await open(name.slice(0, -5));
        meetings.push({ id, startedAt, endedAt, count: turns.length });
      } catch (error) {
        console.warn('[history] Could not read a saved transcript:', error.code || error.name);
      }
    }
    return meetings.sort((a, b) => b.startedAt - a.startedAt);
  }

  async function save(meeting) {
    const destination = filename(meeting.id);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = join(directory, `.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, JSON.stringify(meeting), { flag: 'wx', mode: 0o600 });
      await rename(temporary, destination);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  return { list, open, save, remove: (id) => rm(filename(id), { force: true }) };
}

module.exports = { createHistory };
