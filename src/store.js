const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { DEFAULT_MODEL } = require('./llm');

const FILE = path.join(app.getPath('userData'), 'cue-data.json');
const MAX_REPLY_INSTRUCTIONS = 2000;
let data;

function normalize(saved) {
  const model = typeof saved?.model === 'string' ? saved.model.trim() : '';
  const bounds = saved?.windowBounds;
  const hasBounds = bounds && ['x', 'y', 'width', 'height'].every((key) => Number.isInteger(bounds[key]))
    && bounds.width > 0 && bounds.height > 0;
  return {
    model: model || DEFAULT_MODEL,
    smart: saved?.smart === true,
    onboarded: saved?.onboarded === true,
    replyInstructions: typeof saved?.replyInstructions === 'string' ? saved.replyInstructions.trim().slice(0, MAX_REPLY_INSTRUCTIONS) : '',
    windowBounds: hasBounds ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } : null
  };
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
