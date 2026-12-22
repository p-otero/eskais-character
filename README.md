# @eskais/character

A local, in-browser engine that turns photos into a **realistic, rigged character that looks like the
person**, with a face that can be animated. Nothing is processed in the cloud.

The engine produces data only: a scan event stream, morph-target weights, colours, a hair choice and a GLB. Screens
live in the Eskais UI component library (`ModelViewer`, `ModelScan`), which consumes that data.

## Install

```sh
npm install @eskais/character
# optional peer: react (for @eskais/character/react)
```

ESM only, for browsers and Electron renderers (WebGL2 required).

## Use

```ts
import { createScanEngine } from "@eskais/character"

const engine = createScanEngine() // nothing runs or downloads until the first scan
const controller = new AbortController()

for await (const event of engine.scan({ face: faceFile, body: bodyFile }, { signal: controller.signal })) {
  if (event.type === "download") showDownload(event.loaded / event.total) // before the first scan only
  if (event.type === "landmarks") drawPoints(event.points) // x, y pairs normalised to the photo
  if (event.type === "mask") setMask(event) // { source, width, height, data }: person confidence 0-255, ≤ 256 px
  if (event.type === "model") viewer.load(event.glb) // once: the base character with every morph target
  if (event.type === "progress") viewer.setWeights(event.weights) // live morphing while the fit converges
  if (event.type === "done") viewer.load(event.character.glb)
  if (event.type === "error") showError(event.error.code) // e.g. "no-face"
}

// Changes, without the photo:
const hoodie = await engine.restyle(character, { outfit: "hoodie", hair: "ponytail" })
const feminine = await engine.restyle(character, { body: "feminine" }) // "masculine", or "auto" for the photos' own
```

- **Start.** Importing the package and creating an engine do nothing, so both are safe while prerendering. The first
  `scan()` starts the worker and downloads the models, with `download` events; `engine.load({ signal, onProgress })`
  does it earlier. Nothing is fetched on a browser that can't scan, or during later scans.
- **Errors** are a final event: `unsupported` (no workers, WebAssembly or OffscreenCanvas, or an insecure page),
  `webgl2-unavailable`, `offline`, `asset-load`, `asset-integrity`, `no-face`, `unreadable-image`, `worker`, `internal`.
  The same engine can scan again after any of them.
- **Cancel** with the `AbortSignal`: the iterator throws its `AbortError`, and a download nobody else waits for stops.
- **Memory.** `engine.dispose()` stops the worker and frees everything; the engine stays usable and loads again from the
  HTTP cache. Photos are scaled to at most 2048 px before processing.
- **Body.** `hints.body` on a scan, or `restyle({ body })` later, rebuilds the body as masculine or feminine; face, hair
  and height stay, and `auto` brings the photos' body back. `character.body.options` lists the choices for a picker.
- **Hair** follows the photo: two segmenters find it, its length picks the styles to try, and the one whose outline
  overlaps the photo's best is stretched to match (`character.hair.proportions`, `quality.hair`).
- **Likeness.** The head takes the photo's own shape, its skin and glasses come from the photo, and the hair is grown
  strand by strand from it, as is a beard that reaches past the chin (`hair.id` is `"photo"`, next to the catalogue in `hair.options`). Colours are corrected for
  the photo's light. For another skin tone, `restyle({ colors: { skin: "#8a5a3c" } })`.
- **The character contains the person's likeness**: its GLB and `character.likeness` carry a skin texture taken from the
  photo. Ask for the person's permission, and store and share both as you would the photo itself.
- **Phones.** Pass `poseModel: "lite"` for a 3.6 MB smaller download.

The character's GLB carries two clips, `idle` and `wave`, posed for its own body: the arms hang as far as that body has
room for, and both clips start and end on the same stance. With no clip playing the skeleton is in its A-pose, so play
`idle` or hold its first frame. The `model` event's GLB (for live morphing) has none.

Materials are glTF's own physically based ones: any renderer draws them as they are, best with an environment map. With
React, `useCharacterScan(engine)` from `@eskais/character/react` maps the events to state.

### Bundlers and where the files come from

| File                                                       | Size                                           | Where it comes from                                                                                  |
| ---------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Scan worker (`dist/worker.js`, MediaPipe Tasks bundled in) | 0.46 MB (0.15 MB gzip)                         | Your bundler, from the package                                                                       |
| Body model (`assets/anny/anny.bin`)                        | 5.2 MB (1.1 MB brotli)                         | Your bundler, from the package; fallback `cdn.jsdelivr.net/npm/@eskais/character@<version>/assets/…` |
| Hair styles (`assets/hair/hair.bin`)                       | 0.37 MB (0.19 MB brotli)                       | Same as the body model                                                                               |
| MediaPipe WASM and loader                                  | 15 MB (2.9 MB brotli)                          | `cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm/`                                           |
| Face and pose models                                       | 3.8 + 9.4 MB (5.8 MB with `poseModel: "lite"`) | `storage.googleapis.com/mediapipe-models/…/float16/1/`                                               |
| Hair segmenter                                             | 0.8 MB                                         | `storage.googleapis.com/mediapipe-models/…/float32/1/`                                               |
| Multiclass segmenter                                       | 16 MB                                          | `storage.googleapis.com/mediapipe-models/…/float32/1/`                                               |

Every file is checked against a pinned size and SHA-256 before use, wherever it comes from. To serve everything
yourself, copy the files and pass `assetUrls` (same bytes, same hashes).

- **Vite** (dev and build), **webpack** and **Next.js** (Turbopack): nothing to configure. The worker and the model
  files are found through `new URL(…, import.meta.url)`, and the bundler emits them.
- **bun build** doesn't emit those files: copy `node_modules/@eskais/character/dist/worker.js` to your static files
  and pass `createScanEngine({ workerUrl: "/worker.js" })`. The model files then come from the pinned CDN copy, or pass
  `assetUrls` for your own copies.
- A Content-Security-Policy needs `worker-src 'self' blob:`, `script-src 'self' 'wasm-unsafe-eval' blob:` and
  `connect-src` for the hosts above (see `demo/index.html`).

## Scope

- **Realistic.** The face shape and body proportions are fitted to the person; the skin and the hair come from the
  photo, and the user can change the hair for one from a CC0 catalogue.
- **Known limits of the likeness.** Dreadlocks, braids and buns come out as loose hair; hats are left out, and what
  they cover is guessed; faces photographed from the side, or in the dark, lose much of the resemblance. A frontal
  photo in even light works best.
- **It has a face**: fitted face modifiers plus the 52 ARKit-named expression morph targets, so it can be animated.
- **Runs entirely in a browser or Electron** on an ordinary PC, and on phones where possible: WASM, WebGL or WebGPU,
  Web Workers. No Python at runtime (Python is used only at build time to bake the Anny assets).
- **Commercial-safe licences only.** See [`LICENSES.md`](LICENSES.md) and [`docs/licences.md`](https://github.com/p-otero/eskais-character/blob/main/docs/licences.md).
  SMPL, SMPL-X and anything trained on SMPL or Max Planck data are forbidden.

| Module                     | What it is                                                     |
| -------------------------- | -------------------------------------------------------------- |
| `@eskais/character`        | `createScanEngine()`, `scanCharacter()`: photos → event stream |
| `@eskais/character/motion` | later: rig, glTF clips, retargeting                            |
| `@eskais/character/react`  | `useCharacterScan(engine)`: maps scan events to props          |

## Privacy rules (hard constraints)

1. Photos are processed in memory, in a worker, and discarded; bitmaps are closed as soon as a stage is done.
2. The output is only the character: parameters, colours, hair and GLB. It carries a skin texture and the glasses
   from the photo, on the device; the photo itself, its background and its landmarks are not kept. During a scan the host page receives normalised landmarks and a person mask of
   at most 256 px (confidence only, no colour) for its transitions.
3. No logging of image data.
4. No network calls except fetching model and asset files from pinned URLs, checked by SHA-256.
5. **No real people's photos anywhere** in this repository: tests, demos, fixtures and screenshots use synthetic
   people rendered by `tooling/synth` from Anny with known parameters. CI fails on any image the generator did not
   produce.

## Try it on your own photo (in a checkout of the repository)

A local-only check with a real photo. Nothing is uploaded, saved or committed.

```sh
bun install
bun run fetch:models    # once: the pinned MediaPipe models into .cache/models (SHA-256 checked)
bun run scan:photo -- --face path/to/face.jpg --body path/to/body.jpg --height 175
```

- `--face` is required; `--body` (front, A-pose, fitted clothes), and `--height` (cm) are optional.
- The engine runs in headless Chrome on this machine with every network request outside the local files aborted;
  the photo is read into memory and never copied or written.
- Output goes to `.local/scans/<time>/`, which git ignores: the GLB, a front and a side render, and
  `character.json` (fitted parameters, colours, hair). Delete the folder when you're done.
- The demo page (`bun run demo`) does the same in a browser tab with file inputs.

Never add a real photo, or anything rendered from one, to the repository or to CI: the image guard rejects any image
the synthetic generator did not produce.

## Status

0.2: early. The API can change between minor versions. How it was built and measured:
[`docs/spike-report.md`](https://github.com/p-otero/eskais-character/blob/main/docs/spike-report.md).

## Licence

MIT. Third-party notices (Anny, MediaPipe and the bundled assets keep their own Apache-2.0 and CC0 licences) are in [`LICENSES.md`](LICENSES.md).
