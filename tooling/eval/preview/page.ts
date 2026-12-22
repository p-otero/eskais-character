// Draws the engine's own GLBs next to the photos they came from.
import * as THREE from "three"
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js"
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js"
import { createScanEngine, type Character } from "../../../src/scan/index.ts"

const engine = createScanEngine()
const bytes = (base64: string) => new Blob([Uint8Array.from(atob(base64), (c) => c.codePointAt(0) ?? 0)])

const views = {
  front: { yaw: 0, whole: false },
  side: { yaw: -0.75, whole: false },
  back: { yaw: Math.PI - 0.5, whole: false },
  body: { yaw: -0.35, whole: true },
}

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
  small.width = 480
  small.height = 640
  const context = small.getContext("2d")!
  context.imageSmoothingQuality = "high"
  context.drawImage(canvas, 0, 0, 480, 640)
  generator.dispose()
  renderer.dispose()
  renderer.forceContextLoss()
  return small.toDataURL("image/png").split(",")[1] ?? ""
}

const preview = {
  async init() {
    await engine.ready
  },
  async run(photo: string, shots: (keyof typeof views)[]) {
    let character: Character | undefined
    const times: Record<string, number> = {}
    for await (const event of engine.scan({ face: bytes(photo) })) {
      if (event.type === "stage" && event.ms !== undefined)
        times[event.stage] = Math.round((times[event.stage] ?? 0) + event.ms)
      if (event.type === "error") throw new Error(event.error.message)
      if (event.type === "done") character = event.character
    }
    if (!character) throw new Error("No character.")
    const seen = await engine.detect("face", bytes(photo))
    const images: Record<string, string> = {}
    for (const shot of shots) images[shot] = await shoot(character, shot)
    const front = images["front"]
    const found = front ? await engine.detect("face", bytes(front)) : null
    const { width, height } = await createImageBitmap(bytes(photo))
    return {
      images,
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
