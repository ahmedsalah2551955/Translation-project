// Mozilla Firefox Translations model files for English to Arabic (version 2.2, MPL-2.0, see LICENSES.md).
// They ship inside the extension: Mozilla's attachment CDN answers HTTP 406 to Chrome and Edge user agents,
// and bundling also means no download, no extra permission and full offline use.
// Each file is checked against its SHA-256 (the hash Mozilla publishes in its Remote Settings record) before use.
(() => {
  globalThis.arabicEngineModels = {
    'en-ar': { from: 'en', to: 'ar', version: '2.2', files: {
          "vocab": {
                "path": "engine/models/en-ar/vocab.enar.spm",
                "sha256": "8d93c54aa5e2044c416ec680b5ff9af0227bd698521666e8b1a1ea1b041fbae8",
                "size": 863591,
                "source": "https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models/793d9667-7929-4375-855d-96bbed2f113d.spm"
          },
          "lex": {
                "path": "engine/models/en-ar/lex.50.50.enar.s2t.bin",
                "sha256": "2b7194817c5dd9225ca90c0d908cc92e1d6d1f45625781a5feb037ac568d6a61",
                "size": 3139692,
                "source": "https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models/d821aec4-485b-4747-b643-6e63cda5117d.bin"
          },
          "model": {
                "path": "engine/models/en-ar/model.enar.intgemm.alphas.bin",
                "sha256": "ae659d7045fc2e5d6ba50583586a5d94ee4358d92c019847e37b57a0e627faa8",
                "size": 31561787,
                "source": "https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models/e282aa49-a77e-466e-b1b7-f98f34a9ea58.bin"
          }
    } }
  };
})();
