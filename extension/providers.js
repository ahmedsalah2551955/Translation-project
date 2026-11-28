(() => {
  const reader = globalThis.arabicReader;
  if (reader.LocalPairs) return;
  const names = new Intl.DisplayNames(['ar'], { type: 'language' });

  class LocalPairs {
    constructor(signal, changed) {
      this.signal = signal;
      this.changed = changed;
      this.pairs = new Map();
      this.rows = new Map();
    }

    async get(lang) {
      let pair = this.pairs.get(lang);
      if (!pair) {
        pair = { lang, options: { sourceLanguage: lang, targetLanguage: 'ar' }, state: 'checking', progress: null };
        this.pairs.set(lang, pair);
        pair.check = this.check(pair);
      }
      await pair.check;
      return pair;
    }

    // Mozilla's bundled engine covers English only. Everything else needs the browser's own translator.
    useEngine(pair) {
      if (pair.lang.split('-')[0] !== 'en') return false;
      pair.handle = {
        translate: async (text, { signal } = {}) => {
          const reply = await chrome.runtime.sendMessage({ scope: 'engine', action: 'translate', pair: 'en-ar', texts: [text] });
          if (signal?.aborted) throw new DOMException('', 'AbortError');
          if (typeof reply?.results?.[0] !== 'string') throw new Error();
          return reply.results[0];
        },
        destroy() {}
      };
      pair.state = 'ready';
      return true;
    }

    async check(pair) {
      const api = globalThis.Translator;
      if (!api?.availability || !api.create) { if (!this.useEngine(pair)) pair.state = 'absent'; return; }
      try {
        const availability = await api.availability(pair.options);
        if (this.signal.aborted) return;
        switch (availability) {
          case 'available': this.create(pair, false, false); break;
          case 'downloading': this.create(pair, true, false); break;
          case 'downloadable': pair.state = 'pack'; this.prompt(); break;
          default: if (!this.useEngine(pair)) pair.state = 'unsupported';
        }
      } catch { if (!this.useEngine(pair)) pair.state = 'unsupported'; }
    }

    async create(pair, download, fromClick) {
      pair.state = download ? 'downloading' : 'starting';
      pair.progress = null;
      try {
        // No await before create(): for a first-use pack this is the real page click.
        const handle = await globalThis.Translator.create({ ...pair.options, signal: this.signal, monitor: monitor => {
          monitor.addEventListener('downloadprogress', e => {
            if (this.signal.aborted) return;
            pair.state = 'downloading';
            pair.progress = Math.round(100 * e.loaded / (e.total || 1));
            this.prompt();
          });
        } });
        if (this.signal.aborted) { handle.destroy(); return; }
        pair.handle = handle;
        pair.state = 'ready';
      } catch (error) {
        if (this.signal.aborted) return;
        if (!fromClick && error.name === 'NotAllowedError') pair.state = 'pack';
        else pair.state = download ? 'download-error' : 'local-error';
      }
      this.prompt();
      this.changed(pair.lang);
    }

    status() {
      return [...this.pairs.values()].filter(p => ['pack', 'downloading', 'download-error'].includes(p.state))
        .map(({ lang, state, progress }) => ({ lang, state, progress }));
    }

    prompt() {
      const packs = this.status();
      if (!packs.length) { this.host?.remove(); this.rows.clear(); this.host = null; return; }
      if (!this.host) {
        this.host = document.createElement('div');
        this.host.setAttribute('translate', 'no');
        this.host.lang = 'ar';
        this.host.dir = 'rtl';
        this.host.style.cssText = 'all:initial;position:fixed;bottom:12px;right:12px;z-index:2147483647';
        this.panel = this.host.attachShadow({ mode: 'closed' });
        const style = document.createElement('style');
        style.textContent = ':host{color-scheme:light dark} div{direction:rtl;background:Canvas;color:CanvasText;padding:.5em .8em;border:1px solid GrayText;font:16px/1.6 system-ui}button{font:inherit;cursor:pointer}';
        this.panel.append(style);
      }
      if (!this.host.isConnected) document.documentElement.append(this.host);
      for (const [lang, row] of this.rows) {
        if (!packs.some(p => p.lang === lang)) { row.remove(); this.rows.delete(lang); }
      }
      for (const { lang, state, progress } of packs) {
        const pair = this.pairs.get(lang);
        if (!this.rows.has(lang)) {
          const row = document.createElement('div');
          const button = document.createElement('button');
          button.type = 'button';
          button.addEventListener('click', event => {
            if (!event.isTrusted || this.signal.aborted || pair.state === 'downloading') return;
            this.create(pair, true, true);
            this.prompt();
            this.changed(lang);
          });
          row.append(button);
          this.panel.append(row);
          this.rows.set(lang, row);
        }
        const button = this.rows.get(lang).firstChild;
        button.disabled = state === 'downloading';
        const label = state === 'downloading' ? `جارٍ تنزيل حزمة ${names.of(lang)}${progress == null ? '…' : `: ${progress}٪`}` :
          `${state === 'pack' ? 'تنزيل حزمة' : 'إعادة محاولة تنزيل حزمة'} ${names.of(lang)} للترجمة إلى العربية`;
        if (label !== button.textContent) button.textContent = label;
      }
    }

    retry() {
      for (const [lang, pair] of this.pairs) if (pair.state === 'local-error') this.pairs.delete(lang);
    }

    stop() {
      this.host?.remove();
      this.rows.clear();
      for (const pair of this.pairs.values()) {
        try { pair.handle?.destroy(); } catch { /* Aborting create's signal can already destroy the handle. */ }
      }
      this.pairs.clear();
    }
  }

  reader.LocalPairs = LocalPairs;
})();
