// Prepended only to the temporary test copy, in the isolated content-script world.
(() => {
  if (globalThis.nativeFixture) return;
  const fixture = globalThis.nativeFixture = { checks: [], creates: [], calls: [], gates: [], destroyed: 0 };
  const flags = document.documentElement.dataset;
  if (flags.native === 'absent') { globalThis.Translator = undefined; return; }
  globalThis.Translator = class {
    static async availability(pair) {
      fixture.checks.push(pair);
      if (pair.sourceLanguage === flags.unsupported) return 'unavailable';
      return flags.native || 'available';
    }
    static async create({ sourceLanguage, targetLanguage, monitor }) {
      fixture.creates.push({ sourceLanguage, targetLanguage, activation: navigator.userActivation.isActive });
      if (['downloading', 'downloadable'].includes(flags.native)) {
        if (flags.native === 'downloadable' && !navigator.userActivation.isActive) throw new DOMException('', 'NotAllowedError');
        if (flags.failPack) throw new Error();
        const events = new EventTarget();
        monitor(events);
        events.dispatchEvent(new ProgressEvent('downloadprogress', { loaded: 50, total: 100 }));
        await new Promise(resolve => fixture.gates.push(resolve));
      }
      return {
        async translate(text) {
          fixture.calls.push({ text, sourceLanguage });
          if (flags.delay && text.includes(flags.delay)) await new Promise(resolve => fixture.gates.push(resolve));
          return `ترجمة ${text}`;
        },
        destroy() { fixture.destroyed++; }
      };
    }
  };
})();
