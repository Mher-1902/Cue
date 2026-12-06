const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { findExecutable } = require('./local-tools');

const OLLAMA_HOST = '127.0.0.1:11434';
const DEFAULT_MODEL = 'gemma4:26b-nvfp4';
const CONTEXT_TOKENS = 12_288;
const MEETING_KEEP_ALIVE = '30m';
let ownedServer = null;
let starting = null;

async function ollamaRunning() {
  try {
    const response = await fetch(`http://${OLLAMA_HOST}/api/version`, {
      signal: AbortSignal.timeout(1000), redirect: 'error'
    });
    if (!response.ok) { await response.body?.cancel(); return false; }
    return typeof (await response.json()).version === 'string';
  } catch { return false; }
}

function stopOllama() {
  const instance = ownedServer;
  ownedServer = null;
  instance?.kill();
}

async function startOllama() {
  const binary = findExecutable('ollama');
  if (!binary) throw new Error('Install Ollama on this Mac to use local models.');
  const instance = spawn(binary, ['serve'], {
    env: { ...process.env, OLLAMA_HOST, OLLAMA_NO_CLOUD: '1', OLLAMA_NOPRUNE: '1' },
    stdio: 'ignore'
  });
  ownedServer = instance;
  let spawnError;
  instance.once('error', (error) => { spawnError = error; });
  instance.once('close', () => { if (ownedServer === instance) ownedServer = null; });

  for (let attempt = 0; attempt < 30; attempt++) {
    if (await ollamaRunning()) return;
    if (spawnError) throw new Error(`Could not start Ollama. ${spawnError.message}`);
    if (ownedServer !== instance) break;
    await delay(250);
  }
  if (ownedServer === instance) stopOllama();
  throw new Error(`Ollama could not start on ${OLLAMA_HOST}. Check that the port is available.`);
}

async function ensureOllama() {
  if (await ollamaRunning()) return;
  if (!starting) starting = startOllama().finally(() => { starting = null; });
  await starting;
}

async function post(endpoint, payload, timeout) {
  const response = await fetch(`http://${OLLAMA_HOST}/api/${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    redirect: 'error',
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeout)
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    if (endpoint === 'show' && response.status === 404) {
      throw new Error(`Install this model locally with ollama pull ${payload.model}.`);
    }
    throw new Error(detail?.error || `Ollama returned HTTP ${response.status}.`);
  }
  return response;
}

async function modelCapabilities(model) {
  if (!/^[\w./-]+(?::[\w.-]+)?$/.test(model) || /(?:-cloud|:cloud)(?:$|[-.])/i.test(model)) {
    throw new Error('Enter an installed local Ollama model in Settings.');
  }
  await ensureOllama();
  const response = await post('show', { model }, 10000);
  const info = await response.json();
  if (info.remote_host || info.remote_model) throw new Error('Choose a model stored on this Mac.');
  return info.capabilities || [];
}

function createLLM({ model, smart }) {
  let capabilitiesPromise;
  const capabilities = () => capabilitiesPromise ??= modelCapabilities(model);

  return {
    async supportsImages() { return (await capabilities()).includes('vision'); },
    async warm() {
      await capabilities();
      const response = await post('generate', {
        model, stream: false, keep_alive: MEETING_KEEP_ALIVE, options: { num_ctx: CONTEXT_TOKENS }
      }, 60_000);
      const result = await response.json();
      if (result.error) throw new Error(result.error);
    },
    async stream({ system, turns, imageDataUrl, onToken, live = false }) {
      const features = await capabilities();
      const messages = [{ role: 'system', content: system }];
      for (const { role, text } of turns) messages.push({ role, content: text });
      if (imageDataUrl && features.includes('vision')) {
        messages.at(-1).images = [imageDataUrl.slice(imageDataUrl.indexOf(',') + 1)];
      }

      const payload = {
        model, messages, stream: true,
        options: { num_ctx: CONTEXT_TOKENS, num_predict: live ? 700 : smart ? 3600 : 2400 }
      };
      if (live) payload.keep_alive = MEETING_KEEP_ALIVE;
      if (features.includes('thinking')) payload.think = smart && !live;
      const response = await post('chat', payload, 180000);
      if (!response.body) throw new Error('Ollama returned an empty stream.');

      let pending = '';
      let full = '';
      let done = false;
      let stoppedAtLimit = false;
      function consume(line) {
        if (!line.trim()) return;
        const event = JSON.parse(line);
        if (event.error) throw new Error(event.error);
        if (event.done) {
          done = true;
          stoppedAtLimit = event.done_reason === 'length';
        }
        const text = event.message?.content;
        if (text) { full += text; onToken(text); }
      }

      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        const lines = (pending + chunk).split('\n');
        pending = lines.pop();
        for (const line of lines) consume(line);
      }
      consume(pending);
      if (!done) throw new Error('Ollama stopped streaming before the response finished.');
      if (!full) throw new Error('The local model returned no answer. Try a shorter prompt or turn off Smart.');
      if (stoppedAtLimit) throw new Error('The reply reached its length limit.');
      return full;
    }
  };
}

module.exports = { createLLM, DEFAULT_MODEL, stopOllama };
