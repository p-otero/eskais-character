# Changelog

## 0.2.0 (2026-12-22)

- Body choice: `hints.body` and `engine.restyle(character, { body })` with `auto`, `masculine` and `feminine`, and
  `character.body` for pickers. Face, hair and height stay.
- Hair from the photo: MediaPipe's hair segmenter (0.8 MB more to download) gives its outline and colour; the catalogue
  style and its volume and length (`character.hair.proportions`) are fitted to it. `quality.hair` is the overlap.
- Beards are found by their texture, not by a darker chin.
- `heightCm` works without a body photo, and brows no longer meet.
- Likeness: the head takes the photo's own shape, its skin and glasses come from the photo, and hair is grown from it
  (`hair.id: "photo"`, first in `hair.options`; `hair.closest` is the nearest catalogue style). Colours are corrected
  for the photo's light. `colors.top` is the colour of what the person wears. New scan stage `likeness` (about 1 s).
- **The character now contains the person's likeness**: a skin texture from the photo, in its GLB and in
  `character.likeness`. Treat both as you would the photo. Nothing leaves the browser, as before.
- Breaking: characters are realistic only. Gone are the drawn styles (`soft-toon`, `cel-outline`, `low-poly`, `clay`),
  the `style` and `stylize` options, `look.styles`, `stylePresets`, `styleIds`, and `@eskais/character/three` with its
  `styleCharacter()`: load the GLB as it is. `restyle({ colors })` takes skin, eyes, hair and top; brows and beard are
  part of the skin.
- Characters scanned by 0.1 can still be restyled, in plain colours; scan the photo again for the likeness.
- 16 MB more to download (MediaPipe's multiclass segmenter), and larger GLBs: 7.6 to 9.5 MB with hair (was 6.4 MB).

## 0.1.0 (2026-11-29)

First release: a local, in-browser engine that turns a face photo (and optionally a full-body photo) into a
stylised, rigged character with a face. Nothing leaves the browser.

Published on npm as `@eskais/character`, under the `eskais` scope; the unscoped `eskais-character` name was never
published.

- `createScanEngine()` / `scanCharacter()`: an async event stream (`stage`, `download`, `landmarks`, `mask`, `model`, `progress`, `done`,
  `error`) from a module worker. MediaPipe Face and Pose Landmarker, a fit of NAVER Anny's body phenotypes and face
  modifiers with learned priors, colour sampling (skin, eyes, hair, brows, beard), and a hair pick.
- The character as a GLB: skinned to Anny's 104-bone rig, with morph targets for the body, face modifiers and the 52
  ARKit-named expressions; eyes and hair as separate meshes.
- Looks: four styles (`soft-toon`, `cel-outline`, `low-poly`, `clay`), a `stylize` amount, an outfit (tee or hoodie,
  joggers, sneakers) and ten hair choices from CC0 MakeHuman assets. `engine.restyle()` changes any of them without the
  photo.
- Nothing runs or downloads until the first scan (or `load()`): safe to import and create while prerendering. Download
  progress, error codes for offline and unsupported browsers, aborts that stop the download, and a `dispose()` that
  frees the memory and leaves the engine usable.
- `mask` events: the person's segmentation mask for each photo (MediaPipe's pose model, at most 256 px, 0–255),
  for transitions that send the photo's person onto the character. `useCharacterScan` exposes them as `masks`.
- Clips: `idle` and a friendly `wave` (arm out to the side, forearm up, palm forward, three swings from the elbow and
  wrist), both from one relaxed stance with the arms down, as far as
  each body has room for. Scanned and restyled characters carry them.
- `@eskais/character/three`: reference three.js materials for the styles (toon ramp, rim light, inverted-hull
  outline). `@eskais/character/react`: `useCharacterScan(engine)`.
- Privacy: photos stay in memory in the worker; the only network requests fetch pinned, SHA-256-checked model files.
