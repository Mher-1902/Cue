const { accessSync, constants } = require('node:fs');
const { delimiter, join } = require('node:path');

function findExecutable(name) {
  const folders = (process.env.PATH || '').split(delimiter).filter(Boolean);
  folders.push('/opt/homebrew/bin', '/usr/local/bin', '/Applications/Ollama.app/Contents/Resources');
  for (const folder of folders) {
    const file = join(folder, name);
    try { accessSync(file, constants.X_OK); return file; } catch { /* try the next folder */ }
  }
  return null;
}

module.exports = { findExecutable };
