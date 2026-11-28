// Local translation engine host: Mozilla's Bergamot WebAssembly engine (MPL-2.0) in a Web Worker,
// with the bundled en-ar model. Runs in an extension page (Chrome/Edge offscreen document, Firefox event page).
(() => {
  if (globalThis.ArabicEngine) return;
  const models = globalThis.arabicEngineModels;
  const KINDS = ['model', 'lex', 'vocab'];
  let idle, worker, calls = 0, ready, loaded = new Map(), queue = Promise.resolve();
  const pending = new Map();

  class EngineError extends Error {
    constructor(code, detail) { super(detail || code); this.code = code; }
  }

  const hex = buffer => [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join('');

  // The model files ship inside the extension. Read one and check it against its pinned SHA-256.
  async function readFile(pin) {
    let buffer;
    try {
      const response = await fetch(pin.path);
      if (!response.ok) throw new Error();
      buffer = await response.arrayBuffer();
    } catch { throw new EngineError('missing'); }
    if (buffer.byteLength !== pin.size || hex(await crypto.subtle.digest('SHA-256', buffer)) !== pin.sha256) throw new EngineError('verify');
    return buffer;
  }

  function status(pair) {
    return Promise.resolve({ supported: !!models[pair], installed: !!models[pair] });
  }

  function call(name, ...args) {
    return new Promise((resolve, reject) => {
      const id = ++calls;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, name, args });
    });
  }

  function start() {
    ready ??= (async () => {
      worker = new Worker('engine/translator-worker.js');
      worker.onmessage = ({ data: { id, result, error } }) => {
        const entry = pending.get(id);
        pending.delete(id);
        if (error) entry?.reject(new EngineError('engine', error.message)); else entry?.resolve(result);
      };
      worker.onerror = () => { for (const entry of pending.values()) entry.reject(new EngineError('engine')); pending.clear(); };
      try { await call('initialize', { useNativeIntGemm: false, cacheSize: 0 }); }
      catch (error) { worker.terminate(); worker = ready = null; throw error; }
    })();
    return ready;
  }

  async function load(pair) {
    if (!loaded.has(pair)) {
      loaded.set(pair, (async () => {
        const [model, lex, vocab] = await Promise.all(KINDS.map(kind => readFile(models[pair].files[kind])));
        await start();
        await call('loadTranslationModel', { from: models[pair].from, to: models[pair].to },
          { model, shortlist: lex, vocabs: [vocab, vocab] });
      })().catch(error => { loaded.delete(pair); throw error; }));
    }
    return loaded.get(pair);
  }

  // Translations run one request at a time: the engine is synchronous inside its worker.
  function translate(pair, texts) {
    if (!models[pair] || !Array.isArray(texts) || !texts.every(t => typeof t === 'string')) return Promise.reject(new EngineError('request'));
    const run = queue.then(async () => {
      await load(pair);
      const answers = await call('translate', { models: [{ from: models[pair].from, to: models[pair].to }], texts: texts.map(text => ({ text, html: false })) });
      return answers.map(answer => answer.target.text);
    });
    queue = run.catch(() => {});
    clearTimeout(idle);
    queue.then(() => { idle = setTimeout(stop, 120000); });
    return run;
  }

  async function stop() {
    clearTimeout(idle);
    worker?.terminate();
    worker = ready = null;
    loaded.clear();
    pending.clear();
  }

  globalThis.ArabicEngine = { status, translate, stop, EngineError };
})();
