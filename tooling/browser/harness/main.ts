// Test-only page: exposes the engine to Playwright. Images arrive as PNG bytes from the test runner and are synthetic
// (tooling/synth).
import * as THREE from "three"
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js"
import { createScanEngine, type ScanEngine } from "../../../src/scan/engine.ts"
import type { CompactOptions } from "../../../src/model/glb.ts"
import { decodeImage, encodeImage } from "../../../src/likeness/codec.ts"
import { bundledAssetUrls } from "../../../src/scan/asset-urls.ts"
import { exportCharacter } from "../../../src/scan/export.ts"
import { loadHairAsset } from "../../../src/scan/hair-asset.ts"
import { restyleInput } from "../../../src/scan/look.ts"
import { loadModel } from "../../../src/scan/pipeline.ts"
import type { BodyType, Character, Hex, OutfitId, RestyleOptions, ScanEvent } from "../../../src/scan/types.ts"

let engine: ScanEngine | undefined
let lastCharacter: Character | undefined
const longTasks: number[] = []
new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) longTasks.push(entry.duration)
}).observe({ type: "longtask", buffered: true })

function blob(bytes: number[]): Blob {
  return new Blob([new Uint8Array(bytes)], { type: "image/png" })
}

/** Landmarks as x, y pairs in units of the image's height. */
function square(points: ArrayLike<number>, stride: number, aspect: number): number[] {
  return Array.from({ length: points.length / stride }, (_, k) => [
    (points[k * stride] ?? 0) * aspect,
    points[k * stride + 1] ?? 0,
  ]).flat()
}

/** Large binaries cross to Playwright as base64: a number array of a 6 MB GLB would be far bigger. */
async function base64(bytes: Uint8Array): Promise<string> {
  const url = await new Promise<string>((resolve) => {
    const reader = new FileReader()
    reader.addEventListener("load", () => resolve(String(reader.result)))
    reader.readAsDataURL(new Blob([bytes.slice()]))
  })
  return url.slice(url.indexOf(",") + 1)
}

/** The head and shoulders, framed like SynthHuman's face photos (tooling/eval/likeness.ts). */
async function renderPortrait(character: Character): Promise<HTMLCanvasElement> {
  const canvas = document.createElement("canvas")
  canvas.width = 384
  canvas.height = 512
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
  renderer.setClearColor(0xdde3ea)
  const gltf = await new GLTFLoader().parseAsync(character.glb.slice().buffer, "")
  const scene = new THREE.Scene()
  const sun = new THREE.DirectionalLight(0xffffff, 2.2)
  sun.position.set(1.5, 2.5, 3)
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 1.2), sun, gltf.scene)
  scene.updateMatrixWorld(true)
  const head = new THREE.Vector3()
  gltf.scene.getObjectByName("head")?.getWorldPosition(head)
  const camera = new THREE.PerspectiveCamera(24, 384 / 512, 0.1, 20)
  camera.position.set(0, head.y + 0.03, head.z + 1.45)
  camera.lookAt(0, head.y + 0.03, head.z)
  renderer.render(scene, camera)
  renderer.dispose()
  return canvas
}

async function renderCharacter(glb: Uint8Array, clip: string | null, time: number, angle: number) {
  const canvas = document.createElement("canvas")
  canvas.width = 360
  canvas.height = 640
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
  renderer.setClearColor(0xdde3ea)
  const gltf = await new GLTFLoader().parseAsync(glb.slice().buffer, "")
  const scene = new THREE.Scene()
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 1.2))
  const sun = new THREE.DirectionalLight(0xffffff, 2.2)
  sun.position.set(1.5, 2.5, 3)
  scene.add(sun, gltf.scene)
  if (clip) {
    const mixer = new THREE.AnimationMixer(gltf.scene)
    const action = gltf.animations.find((item) => item.name === clip)
    if (action) mixer.clipAction(action).play()
    mixer.setTime(time)
  }
  const camera = new THREE.PerspectiveCamera(30, 360 / 640, 0.1, 20)
  camera.position.set(Math.sin(angle) * 4.6, 0.15, Math.cos(angle) * 4.6)
  camera.lookAt(0, 0, 0)
  renderer.render(scene, camera)
  const pixels = new Uint8Array(360 * 640 * 4)
  const gl = renderer.getContext()
  gl.readPixels(0, 0, 360, 640, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
  let covered = 0
  for (let index = 0; index < pixels.length; index += 4)
    if (
      Math.abs((pixels[index] ?? 0) - 0xdd) +
        Math.abs((pixels[index + 1] ?? 0) - 0xe3) +
        Math.abs((pixels[index + 2] ?? 0) - 0xea) >
      24
    )
      covered++
  const url = canvas.toDataURL("image/png")
  renderer.dispose()
  return { url, covered, clips: gltf.animations.map((item) => item.name) }
}

const harness = {
  async init(delegate: "CPU" | "GPU" | "auto", poseModel: "lite" | "full") {
    engine = createScanEngine({ delegate, poseModel })
    return engine.ready
  },
  async detect(kind: "face" | "body", bytes: number[]) {
    const result = await engine!.detect(kind, blob(bytes))
    return {
      landmarks: result.landmarks ? Array.from(result.landmarks) : null,
      blendshapes: result.blendshapes,
      features: result.features,
      ms: result.ms,
    }
  },
  /**
   * Draws a GLB (WebGL, SwiftShader in tests), or the last scanned character with the given changes, and returns a PNG
   * data URL plus how many pixels differ from the background.
   */
  async renderGlb(bytes: number[], clip: string | null, time: number, angle: number, restyle?: { hair?: string }) {
    let glb: Uint8Array = new Uint8Array(bytes)
    if (restyle && lastCharacter) glb = (await engine!.restyle(lastCharacter, restyle)).glb
    return renderCharacter(glb, clip, time, angle)
  },
  /** Scans one face and reads the finished character's portrait with the same detector as the photo. */
  async portrait(face: string, { body }: { body?: BodyType }) {
    const bytes = Array.from(Uint8Array.from(atob(face), (char) => char.codePointAt(0) ?? 0))
    const hints = body ? { hints: { body } } : {}
    let photo: number[] = []
    let aspect = 1
    for await (const event of engine!.scan({ face: blob(bytes) }, hints)) {
      if (event.type === "error") return { error: event.error.message }
      if (event.type === "landmarks" && event.source === "face") {
        photo = Array.from(event.points)
        aspect = event.aspect
      }
      if (event.type !== "done") continue
      const { character } = event
      const canvas = await renderPortrait(character)
      const found = await engine!.detect("face", await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!))))
      return {
        hair: {
          id: character.hair.id,
          length: character.hair.length,
          overlap: character.quality.hair,
          beard: character.colors.beard !== null,
        },
        photo: square(photo, 2, aspect),
        render: found.landmarks ? square(found.landmarks, 3, canvas.width / canvas.height) : null,
        image: canvas.toDataURL("image/png").split(",")[1] ?? "",
      }
    }
    return { error: "No character." }
  },
  /** The local real-photo flow (tooling/local/scan-photo.ts): scan, then render front and side. */
  async scanPhotos(
    face: { bytes: number[]; type: string },
    body: { bytes: number[]; type: string } | null,
    heightCm: number | null,
  ) {
    const started = performance.now()
    let character: Character | undefined
    for await (const event of engine!.scan(
      {
        face: new Blob([new Uint8Array(face.bytes)], { type: face.type }),
        ...(body ? { body: new Blob([new Uint8Array(body.bytes)], { type: body.type }) } : {}),
      },
      heightCm ? { hints: { heightCm } } : {},
    )) {
      if (event.type === "error") return { error: event.error }
      if (event.type === "done") character = event.character
    }
    if (!character) return { error: { code: "internal", message: "No character." } }
    const scanMs = performance.now() - started
    const front = await renderCharacter(character.glb, null, 0, 0)
    const side = await renderCharacter(character.glb, null, 0, Math.PI / 2.5)
    return {
      params: character.params,
      colors: character.colors,
      hair: character.hair.id,
      glb: await base64(character.glb),
      front: front.url,
      side: side.url,
      timings: { scanMs },
    }
  },
  async restyleLast(options: { outfit?: OutfitId; hair?: string; body?: BodyType; colors?: { skin?: Hex } }) {
    if (!lastCharacter) throw new Error("Scan first.")
    const next = await engine!.restyle(lastCharacter, options)
    return { look: next.look, hair: next.hair.id, body: next.body, params: next.params, glb: await base64(next.glb) }
  },
  /** The full event stream of one scan with its data (no GLB bytes), for the docs' offline replay. */
  async scanStream(face: number[], body: number[]) {
    const started = performance.now()
    const events: Record<string, unknown>[] = []
    let character: Character | undefined
    for await (const event of engine!.scan({ face: blob(face), body: blob(body) })) {
      const at = Math.round(performance.now() - started)
      if (event.type === "landmarks")
        events.push({
          type: event.type,
          at,
          source: event.source,
          aspect: event.aspect,
          points: Array.from(event.points),
        })
      else if (event.type === "progress")
        events.push({ type: event.type, at, value: event.value, weights: Array.from(event.weights) })
      else if (event.type === "mask")
        events.push({
          type: event.type,
          at,
          source: event.source,
          width: event.width,
          height: event.height,
          data: await base64(event.data),
        })
      else if (event.type === "stage")
        events.push({
          type: event.type,
          at,
          stage: event.stage,
          ...(event.ms === undefined ? {} : { ms: Math.round(event.ms) }),
        })
      else if (event.type === "model") events.push({ type: event.type, at })
      else if (event.type === "done") {
        character = event.character
        events.push({ type: event.type, at, weights: Array.from(event.character.weights) })
      } else events.push({ type: event.type, at })
    }
    if (!character) throw new Error("No character.")
    lastCharacter = character
    const { params, colors, hair, look } = character
    return {
      events,
      character: {
        params,
        colors,
        hair: hair.id,
        look: { outfit: look.outfit },
      },
    }
  },
  /** Small files of the last scanned character, one per set of changes, for the docs. */
  async compactGlbs(changes: RestyleOptions[], compact: CompactOptions) {
    if (!lastCharacter) throw new Error("Scan first.")
    const urls = bundledAssetUrls()
    const [model] = await Promise.all([loadModel(urls), loadHairAsset(urls)])
    const files = []
    for (const change of changes) {
      const { glb, targetNames } = await exportCharacter(model, restyleInput(lastCharacter, change), {
        encode: encodeImage,
        decode: decodeImage,
        compact,
      })
      files.push({ glb: await base64(glb), targetNames })
    }
    return files
  },
  longTasks: () => [...longTasks],
  resetLongTasks: () => void longTasks.splice(0),
  async memory() {
    const measure = (performance as unknown as { measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }> })
      .measureUserAgentSpecificMemory
    return measure && crossOriginIsolated ? (await measure.call(performance)).bytes : null
  },
  /** A scan of a blank, faceless image drawn here: the error path, with no image file involved. */
  async scanBlank() {
    const canvas = new OffscreenCanvas(320, 320)
    const context = canvas.getContext("2d")!
    context.fillStyle = "#9aa"
    context.fillRect(0, 0, 320, 320)
    const blank = await canvas.convertToBlob({ type: "image/png" })
    const events: ScanEvent[] = []
    for await (const event of engine!.scan({ face: blank })) events.push(event)
    return events.map((event) => (event.type === "error" ? event : { type: event.type }))
  },
  async scan(face: number[], body: number[] | null, heightCm?: number, light = false) {
    const events: { type: string; at: number; detail: unknown }[] = []
    const started = performance.now()
    let done: Extract<ScanEvent, { type: "done" }> | undefined
    for await (const event of engine!.scan(
      { face: blob(face), ...(body ? { body: blob(body) } : {}) },
      heightCm ? { hints: { heightCm } } : {},
    )) {
      const at = performance.now() - started
      if (event.type === "done") done = event
      events.push({
        type: event.type,
        at,
        detail:
          event.type === "stage"
            ? { stage: event.stage, ms: event.ms }
            : event.type === "progress"
              ? { value: event.value }
              : event.type === "model"
                ? { bytes: event.glb.byteLength, targets: event.targetNames.length }
                : event.type === "mask"
                  ? {
                      source: event.source,
                      width: event.width,
                      height: event.height,
                      mean: event.data.reduce((sum, value) => sum + value, 0) / event.data.length,
                    }
                  : event.type === "landmarks"
                    ? { source: event.source, aspect: event.aspect }
                    : null,
      })
    }
    if (!done) throw new Error("The scan ended without a character.")
    const { character } = done
    lastCharacter = character
    return {
      events,
      totalMs: performance.now() - started,
      params: character.params,
      colors: character.colors,
      hair: character.hair.id,
      closestHair: character.hair.closest,
      hairProportions: character.hair.proportions,
      quality: character.quality,
      glb: light ? [] : Array.from(character.glb),
      glbBytes: character.glb.byteLength,
      weights: Array.from(character.weights),
      targetNames: character.targetNames,
    }
  },
}

Object.assign(globalThis, { harness })
