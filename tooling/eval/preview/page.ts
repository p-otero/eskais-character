// Draws the engine's own GLBs next to the photos they came from.
import * as THREE from "three"
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js"
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js"
import { createScanEngine, type Character } from "../../../src/scan/index.ts"

const engine = createScanEngine()
const bytes = (base64: string) => new Blob([Uint8Array.from(atob(base64), (c) => c.codePointAt(0) ?? 0)])

const views = {
  front: { yaw: 0, whole: false },
  close: { yaw: 0, whole: false },
  side: { yaw: -0.75, whole: false },
  back: { yaw: Math.PI - 0.5, whole: false },
  body: { yaw: -0.35, whole: true },
}

const linear = (value: number) =>
  value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4

/** Median linear colour of what each mesh shows in the picture. */
function readDrawn(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, model: THREE.Object3D) {
  const { width, height } = renderer.domElement
  const read = () => {
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext("2d")!
    context.drawImage(renderer.domElement, 0, 0)
    return context.getImageData(0, 0, width, height).data
  }
  const lit = read()
  const flat: Record<string, THREE.Material> = {}
  const tints: Record<string, number> = { hair: 0xff0000, beard: 0xff0000, body: 0x00ff00 }
  model.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return
    const own = object.material as THREE.MeshStandardMaterial
    flat[own.uuid] ??= new THREE.MeshBasicMaterial({
      color: tints[own.name === "skin" ? "body" : own.name] ?? 0x0000ff,
      alphaMap: null,
      alphaTest: own.alphaTest,
      side: own.side,
      toneMapped: false,
      ...(own.alphaTest > 0 && own.map ? { map: own.map } : {}),
    })
    object.material = flat[own.uuid]!
  })
  renderer.render(scene, camera)
  const ids = read()
  const median = (keep: (r: number, g: number, x: number, y: number) => boolean) => {
    const values: number[][] = [[], [], []]
    for (let i = 0; i < width * height; i += 3)
      if (keep(ids[i * 4]!, ids[i * 4 + 1]!, i % width, Math.floor(i / width)))
        for (let k = 0; k < 3; k++) values[k]!.push(linear(lit[i * 4 + k]!))
    return values.map((v) => v.toSorted((a, b) => a - b)[v.length >> 1] ?? 0)
  }
  return {
    hair: median((r, g) => r > 90 && g < 60),
    skin: median(
      (r, g, x, y) =>
        g > 200 && r < 60 && y > height * 0.4 && y < height * 0.62 && Math.abs(x - width / 2) < width * 0.17,
    ),
  }
}
let drawn: ReturnType<typeof readDrawn> | null = null

async function shoot(character: Character, view: keyof typeof views): Promise<string> {
  const { yaw, whole } = views[view]
  const { scene: model } = await new GLTFLoader().parseAsync(character.glb.slice().buffer, "")
  const canvas = document.createElement("canvas")
  canvas.width = 960
  canvas.height = 1280
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
  renderer.toneMapping = THREE.LinearToneMapping
  renderer.shadowMap.enabled = true
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x8c9298)
  const generator = new THREE.PMREMGenerator(renderer)
  scene.environment = generator.fromScene(new RoomEnvironment(), 0.04).texture
  scene.environmentIntensity = 0.5
  model.updateMatrixWorld(true)
  const at = (name: string) => model.getObjectByName(name)!.getWorldPosition(new THREE.Vector3())
  const target = at("eyeL").add(at("eyeR")).multiplyScalar(0.5)
  if (whole) target.set(0, target.y * 0.54, 0)
  else target.add(new THREE.Vector3(0, -0.02, -0.06))
  model.position.copy(target).negate()
  model.traverse((object) => {
    object.castShadow = object.receiveShadow = true
    object.frustumCulled = false
  })
  const pivot = new THREE.Group()
  pivot.add(model)
  pivot.rotation.y = yaw
  scene.add(pivot)
  const key = new THREE.DirectionalLight(0xffffff, 1.5)
  key.position.set(0.6, 0.7, 1.2)
  key.castShadow = true
  key.shadow.mapSize.set(2048, 2048)
  key.shadow.bias = -0.0004
  key.shadow.normalBias = 0.002
  key.shadow.radius = 5
  key.shadow.intensity = 0.55
  const reach = whole ? 1.2 : 0.4
  Object.assign(key.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 0.1, far: 3 })
  scene.add(key)
  const rim = new THREE.DirectionalLight(0xcfe0ff, 1.2)
  rim.position.set(-1, 0.6, -0.8)
  scene.add(rim)
  const camera = new THREE.PerspectiveCamera(20, 480 / 640, 0.1, 20)
  camera.position.set(0, whole ? 0 : -0.02, whole ? 5.6 : 1.35)
  camera.lookAt(0, whole ? 0 : -0.02, 0)
  renderer.render(scene, camera)
  const small = document.createElement("canvas")
  small.width = view === "close" ? 960 : 480
  small.height = view === "close" ? 1280 : 640
  const context = small.getContext("2d")!
  context.imageSmoothingQuality = "high"
  context.drawImage(canvas, 0, 0, small.width, small.height)
  if (view === "front") drawn = readDrawn(renderer, scene, camera, model)
  generator.dispose()
  renderer.dispose()
  renderer.forceContextLoss()
  return small.toDataURL("image/png").split(",")[1] ?? ""
}

const preview = {
  async init() {
    await engine.ready
  },
  async landmarks(photo: string) {
    const found = await engine.detect("face", bytes(photo))
    return found.landmarks ? [...found.landmarks] : null
  },
  async run(photo: string, shots: (keyof typeof views)[], changes?: Parameters<typeof engine.restyle>[1]) {
    let character: Character | undefined
    const times: Record<string, number> = {}
    for await (const event of engine.scan({ face: bytes(photo) })) {
      if (event.type === "stage" && event.ms !== undefined)
        times[event.stage] = Math.round((times[event.stage] ?? 0) + event.ms)
      if (event.type === "error") throw new Error(event.error.message)
      if (event.type === "done") character = event.character
    }
    if (!character) throw new Error("No character.")
    if (changes) character = await engine.restyle(character, changes)
    const seen = await engine.detect("face", bytes(photo))
    const images: Record<string, string> = {}
    for (const shot of shots) images[shot] = await shoot(character, shot)
    const skin = character.likeness?.skin.color.bytes
    if (skin) images["skin"] = btoa(Array.from(skin, (byte) => String.fromCodePoint(byte)).join(""))
    const front = images["front"]
    const found = front ? await engine.detect("face", bytes(front)) : null
    const { width, height } = await createImageBitmap(bytes(photo))
    return {
      images,
      drawnColors: drawn,
      drawn: found?.landmarks ? [...found.landmarks] : null,
      seen: [...(seen.landmarks ?? [])],
      aspect: width / height,
      size: character.glb.length,
      times,
      hair: character.hair.id,
      closest: character.hair.closest,
      colors: character.colors,
      glasses: character.likeness?.glasses !== null,
    }
  },
}
Object.assign(globalThis, { preview })
export type Preview = typeof preview
