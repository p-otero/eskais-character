# Third-party notices

@eskais/character is licensed under MIT (see `LICENSE`). It ships or downloads the following third-party
works. Details, sources and the dates they were checked are in [`docs/licences.md`](docs/licences.md).

- **NAVER Anny** — Copyright (c) 2025 NAVER Corp., Apache License 2.0. <https://github.com/naver/anny>.
  `assets/anny/anny.bin` is baked from Anny 0.6.2 (default `anny` topology and rig).
- **MakeHuman / MPFB2 assets** (via Anny `data/mpfb2`) — CC0 1.0 Universal. <https://static.makehumancommunity.org/>
- **Face Units asset pack** by Mika Suominen (via Anny `data/faceunits01`) — CC0 1.0 Universal.
- **MediaPipe Tasks for Web** (`@mediapipe/tasks-vision` 1.2.3: its JavaScript is bundled, minified, in
  `dist/worker.js`; its WASM and loader are downloaded at runtime from a pinned URL) — Copyright Google LLC,
  Apache License 2.0. <https://github.com/google-ai-edge/mediapipe>
- **MediaPipe Face Landmarker, Pose Landmarker, Hair Segmenter and Multiclass Segmenter models** (`.task` and `.tflite` files, downloaded at runtime from pinned URLs) —
  Copyright Google LLC, Apache License 2.0 per their model cards.

The Apache License 2.0 text is in `LICENSE-APACHE-2.0.txt`. No upstream NOTICE files are required by these components at the
versions used; if one is added upstream, it must be reproduced here.
