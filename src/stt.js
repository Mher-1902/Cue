const { execFile } = require('node:child_process');
const { access, constants, mkdtemp, readFile, rm } = require('node:fs/promises');
const { homedir, tmpdir } = require('node:os');
const { join } = require('node:path');
const { findExecutable } = require('./local-tools');
const { pcmToWav } = require('./wav');

const MODEL_PATH = process.env.CUE_WHISPER_MODEL || join(homedir(), '.cache', 'whisper.cpp', 'ggml-base.bin');
const useMetal = process.platform === 'darwin' && process.arch === 'arm64';

async function transcribeSegments(pcm) {
  const binary = findExecutable('whisper-cli');
  if (!binary) throw new Error('Install whisper.cpp to transcribe audio locally.');
  try { await access(MODEL_PATH, constants.R_OK); }
  catch { throw new Error(`The local speech model is missing from ${MODEL_PATH}.`); }

  // Stream WAV through stdin without saving audio files.
  const directory = await mkdtemp(join(tmpdir(), 'cue-speech-'));
  const output = join(directory, 'transcript');
  const args = ['-m', MODEL_PATH, '-f', '-', '-oj', '-of', output, '-l', 'auto', '-np'];
  const wav = pcmToWav(pcm);
  function run(acceleration) {
    return new Promise((resolve, reject) => {
      const child = execFile(binary, [...args, ...acceleration], { timeout: 30000 }, (error) => {
        if (error) reject(error);
        else resolve();
      });
      child.stdin.on('error', () => {}); // execFile reports child failures through its callback.
      child.stdin.end(wav);
    });
  }
  try {
    const cpu = ['-ng', '-t', '4'];
    if (useMetal) {
      try { await run(['-t', '2']); }
      catch (error) {
        if (error.killed) throw error;
        await run(cpu);
      }
    } else await run(cpu);
    const result = JSON.parse(await readFile(`${output}.json`, 'utf8'));
    return result.transcription.map(({ offsets, text }) => ({
      start: offsets.from, end: offsets.to, text: text.trim()
    })).filter(({ text }) => text && !/^[\[(](?:blank[_ ]audio|inaudible|silence|music)[\])]$/i.test(text));
  } catch (error) {
    throw new Error('Local transcription failed.', { cause: error });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function transcribe(pcm) {
  return (await transcribeSegments(pcm)).map(({ text }) => text).join(' ');
}

module.exports = { transcribe, transcribeSegments };
