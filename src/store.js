const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { DEFAULT_MODEL } = require('./llm');

const FILE = path.join(app.getPath('userData'), 'cue-data.json');
let data;

function normalize(saved) {
  const model = typeof saved?.model === 'string' ? saved.model.trim() : '';
  return { model: model || DEFAULT_MODEL, smart: saved?.smart === true, onboarded: saved?.onboarded === true };
}

function save() {
  try { fs.writeFileSync(FILE, JSON.stringify(data, null, 2), { mode: 0o600 }); }
  catch (error) { console.warn('[settings] Could not write Cue preferences:', error.code); }
}

function load() {
  if (data) return data;
  let saved;
  try { saved = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* use defaults */ }
  data = normalize(saved);
  if (saved && Object.keys(saved).some((key) => !Object.hasOwn(data, key))) save();
  return data;
}

module.exports = {
  getSettings: load,
  setSettings(patch) { data = normalize({ ...load(), ...patch }); save(); return data; }
};
