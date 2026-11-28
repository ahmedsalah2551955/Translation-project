# Third-party components in `extension/engine/`

## Bergamot translator (WebAssembly engine)

- Files: `bergamot-translator-worker.js`, `bergamot-translator-worker.wasm`, `translator-worker.js`
- Source: npm package `@browsermt/bergamot-translator` 0.4.9, https://github.com/browsermt/bergamot-translator (build banner `v0.4.5+4917c11`)
- Licence: Mozilla Public License 2.0, full text in `LICENSE-MPL-2.0.txt`. The files are unmodified copies.

## English to Arabic model

- Files: `models/en-ar/model.enar.intgemm.alphas.bin`, `models/en-ar/lex.50.50.enar.s2t.bin`, `models/en-ar/vocab.enar.spm`
- Source: Mozilla Firefox Translations models, version 2.2, Remote Settings collection `translations-models`
  (https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models/records).
  Project: https://github.com/mozilla/translations. The files are unmodified. Their SHA-256 values are pinned in `models.js`.
- Licence: Mozilla Public License 2.0 (`LICENSE-MPL-2.0.txt`). A Mozilla maintainer confirmed that the released model weights use the same
  licence as the project (https://github.com/mozilla/translations/issues/1434, June 2026). The Remote Settings records carry no licence field.
- Quality: Mozilla reports a BLEU score of 25.4 for English to Arabic, against 28.7 for Google Translate on the same benchmark.

The models are bundled because Mozilla's attachment CDN answers HTTP 406 to Chrome and Edge user agents, so a runtime download would fail there.
