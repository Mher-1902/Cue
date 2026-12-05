const { execFile } = require('node:child_process');
const { access, constants, mkdtemp, readFile, rm } = require('node:fs/promises');
const { homedir, tmpdir } = require('node:os');
const { join } = require('node:path');
const { findExecutable } = require('./local-tools');
const { pcmToWav } = require('./wav');

const MODEL_PATH = process.env.CUE_WHISPER_MODEL || join(homedir(), '.cache', 'whisper.cpp', 'ggml-base.bin');

async function transcribe(pcm) {
  const binary = findExecutable('whisper-cli');
  if (!binary) throw new Error('Install whisper.cpp to transcribe audio locally.');
  try { await access(MODEL_PATH, constants.R_OK); }
  catch { throw new Error(`The local speech model is missing from ${MODEL_PATH}.`); }

  // Keep the GPU available for Ollama. Stream WAV through stdin without saving audio files.
  const directory = await mkdtemp(join(tmpdir(), 'cue-speech-'));
  const output = join(directory, 'transcript');
  const args = ['-m', MODEL_PATH, '-f', '-', '-otxt', '-of', output, '-l', 'auto', '-np', '-ng', '-t', '2'];
  try {
    await new Promise((resolve, reject) => {
      const child = execFile(binary, args, { timeout: 30000 }, (error) => {
        if (error) reject(new Error('Local transcription failed.', { cause: error }));
        else resolve();
      });
      child.stdin.on('error', () => {}); // execFile reports child failures through its callback.
      child.stdin.end(pcmToWav(pcm));
    });
    return (await readFile(`${output}.txt`, 'utf8')).trim();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

module.exports = { transcribe };
