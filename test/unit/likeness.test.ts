import { validateBytes } from "gltf-validator"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { beforeAll, describe, expect, it } from "vitest"
import { captureLikeness, readGaze, type Captured } from "../../src/likeness/capture.ts"
import type { EncodedImage, Pixels } from "../../src/likeness/codec.ts"
import { partClass, type FaceParts } from "../../src/likeness/parts.ts"
import { bodyCoefficients, evaluateShape, neutralPhenotype } from "../../src/model/anny.ts"
import { neutralHairProportions } from "../../src/model/hair.ts"
import { photoHairId } from "../../src/model/like-character.ts"
import { linearToSrgb, srgbToLinear } from "../../src/scan/colors.ts"
import { exportCharacter, type ExportInput } from "../../src/scan/export.ts"
import { fitFace, type FaceLandmarkMap } from "../../src/scan/fit-face.ts"
import { restyleInput } from "../../src/scan/look.ts"
import type { Character } from "../../src/scan/types.ts"
import { encodePng } from "../../tooling/synth/png.ts"
import { loadAnny } from "../load-anny.ts"

const model = loadAnny()
const map = JSON.parse(
  readFileSync(join(import.meta.dirname, "../../assets/anny/face-landmarks.json"), "utf8"),
) as FaceLandmarkMap
const body = bodyCoefficients(model, neutralPhenotype)
const size = 512
const scale = 1300

/** Real PNG files, so the glTF validator can read them, remembered decoded because Node has no canvas. */
const decoded = new Map<EncodedImage, Pixels>()
const codec = {
  encode: (pixels: Pixels): Promise<EncodedImage> => {
    const bytes = new Uint8Array(encodePng(pixels.width, pixels.height, new Uint8Array(pixels.data)))
    const image: EncodedImage = { bytes, type: "image/png" }
    decoded.set(image, pixels)
    return Promise.resolve(image)
  },
  decode: (image: EncodedImage): Promise<Pixels> => Promise.resolve(decoded.get(image)!),
}

const person = model.faceModifierLabels.map((_, index) => ((index * 29) % 11) / 11 - 0.45)

/** Someone drawn as flat shapes: skin, dark hair around it, a red top and, when asked, a pair of glasses. */
function photograph(bearded = false) {
  const { vertices, bones } = evaluateShape(model, { body, face: person })
  const eye = model.boneLabels.indexOf("eye.L") * 3
  const eyeY = bones[eye + 1]!
  const landmarks = new Float32Array(478 * 3)
  map.landmarks.forEach(({ v, w }, index) => {
    const at = [0, 1, 2].map((axis) =>
      v.reduce((sum, vertex, k) => sum + (w[k] ?? 0) * vertices[vertex * 3 + axis]!, 0),
    )
    landmarks.set(
      [(at[0]! * scale + size / 2) / size, ((eyeY - at[1]!) * scale + size * 0.4) / size, (-at[2]! * scale) / size],
      index * 3,
    )
  })
  for (const [iris, a, b] of [
    [468, 33, 133],
    [473, 362, 263],
  ] as const)
    for (let axis = 0; axis < 3; axis++)
      landmarks[iris * 3 + axis] = (landmarks[a * 3 + axis]! + landmarks[b * 3 + axis]!) / 2

  const at = (index: number) => [landmarks[index * 3]! * size, landmarks[index * 3 + 1]! * size] as const
  const [top, chin, left, right] = [at(10), at(152), at(234), at(454)]
  const [cx, cy] = [(left[0] + right[0]) / 2, (top[1] + chin[1]) / 2]
  const [rx, ry] = [Math.abs(right[0] - left[0]) / 2, (chin[1] - top[1]) / 2]
  const data = new Uint8ClampedArray(size * size * 4)
  const hair = new Uint8Array(size * size)
  const other = new Float32Array(size * size)
  const beard = new Uint8Array(size * size)
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const face = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 < 1
      const head = ((x - cx) / (rx * 1.25)) ** 2 + ((y - cy + ry * 0.2) / (ry * 1.25)) ** 2 < 1 && y < cy + ry * 0.3
      const color = face ? [205, 160, 135] : head ? [70, 48, 34] : y > chin[1] + 50 ? [150, 30, 30] : [180, 185, 190]
      const tuft = bearded && Math.abs(x - cx) < rx * 0.7 && y > chin[1] - 30 && y < chin[1] + 60
      const strand = x % 2 ? 40 : 90
      data.set([...(tuft ? [strand, strand, strand] : color), 255], (y * size + x) * 4)
      beard[y * size + x] = tuft ? 255 : 0
      hair[y * size + x] = head && !face ? 255 : 0
      for (const iris of [468, 473]) {
        const [ex, ey] = at(iris)
        const ring = Math.max(Math.abs(x - ex) / (rx * 0.36), Math.abs(y - ey) / (rx * 0.28))
        if (ring < 1 && ring > 0.82) other[y * size + x] = 1
      }
      if (Math.abs(y - at(468)[1]) < 4 && Math.abs(x - cx) < rx * 0.2) other[y * size + x] = 1
    }
  const classes = Object.values(partClass).map(() => new Float32Array(size * size))
  classes[partClass.other] = other
  const parts: FaceParts = { left: 0, top: 0, side: size, size, classes }
  return {
    image: { data, width: size, height: size },
    detection: { landmarks, blendshapes: { ...map.blendshapeBaseline }, width: size, height: size },
    hair: { width: size, height: size, data: hair },
    beard: { width: size, height: size, data: beard },
    parts,
  }
}

const photo = photograph()
const fit = fitFace(model, map, body, photo.detection, { iterations: 3 })

function capture(seen = photo): Promise<Captured> {
  return captureLikeness({
    model,
    map,
    body,
    face: fit.face,
    expression: fit.expression,
    pose: fit.pose,
    detection: seen.detection,
    image: seen.image,
    hair: seen.hair,
    beard: seen.beard,
    curly: false,
    colors: { eyes: [60, 80, 110], hair: [70, 48, 34], brows: [60, 40, 30], beard: null },
    parts: seen.parts,
    encode: codec.encode,
  })
}

function dress(captured: Captured, change: Partial<ExportInput> = {}): Promise<Character> {
  const input: ExportInput = {
    body: {
      type: "auto",
      fitted: {
        phenotype: neutralPhenotype,
        face: Object.fromEntries(model.faceModifierLabels.map((label, index) => [label, fit.face[index]!])),
      },
      measured: false,
      stature: null,
    },
    colors: { skin: "#cda087", eyes: "#466ea0", hair: "#463022", brows: "#3c281e", beard: null, top: "#961e1e" },
    hairId: photoHairId,
    hairProportions: neutralHairProportions,
    look: { outfit: "casual" },
    quality: { face: 0, body: null, hair: null } as unknown as Character["quality"],
    likeness: captured.likeness,
    closestHair: "bob",
    ...change,
  }
  return exportCharacter(model, input, codec)
}

interface Gltf {
  meshes: { name: string; extras?: { targetNames?: string[] }; primitives: { targets?: unknown[] }[] }[]
  images?: unknown[]
}
function readJson(glb: Uint8Array): Gltf {
  const length = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true)
  return JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length))) as Gltf
}

/** Viewers derive tangents from the texture coordinates, so the files leave them out to stay small. */
const derivedTangents = "MESH_PRIMITIVE_GENERATED_TANGENT_SPACE"

async function problems(glb: Uint8Array): Promise<string[]> {
  const report = await validateBytes(new Uint8Array(glb), { maxIssues: 20 })
  return report.issues.messages
    .filter((message: { severity: number; code: string }) => message.severity <= 1 && message.code !== derivedTangents)
    .map((message: { code: string; pointer?: string }) => `${message.code} ${message.pointer ?? ""}`)
}

describe("likeness", () => {
  let captured: Captured
  beforeAll(async () => {
    captured = await capture()
  }, 60_000)

  it("moves the head's surface onto the photo's landmarks", () => {
    const fitted = evaluateShape(model, { body, face: fit.face })
    const d = Math.abs(
      fitted.bones[model.boneLabels.indexOf("eye.L") * 3]! - fitted.bones[model.boneLabels.indexOf("eye.R") * 3]!,
    )
    const moved = new Float32Array(fitted.vertices)
    captured.likeness.vertices.forEach((v, index) => {
      for (let axis = 0; axis < 3; axis++) moved[v * 3 + axis]! += captured.likeness.offsets[index * 3 + axis]! * d
    })
    const { rotation: r, translation: t, scale: s } = fit.pose
    const error = (vertices: Float32Array) => {
      let sum = 0
      let count = 0
      map.landmarks.forEach(({ v, w, spreadMm }, index) => {
        if (spreadMm === null || spreadMm > 3 || v.length === 0) return
        const p = [0, 1, 2].map((axis) => v.reduce((a, vertex, k) => a + w[k]! * vertices[vertex * 3 + axis]!, 0))
        const x = (r[0] * p[0]! + r[1] * p[1]! + r[2] * p[2]!) * s + t[0]
        const y = -((r[3] * p[0]! + r[4] * p[1]! + r[5] * p[2]!) * s + t[1])
        sum += Math.hypot(
          x - photo.detection.landmarks[index * 3]! * size,
          y - photo.detection.landmarks[index * 3 + 1]! * size,
        )
        count++
      })
      return sum / count
    }
    expect(error(moved)).toBeLessThan(error(fitted.vertices) * 0.7)
  })

  it("finds the glasses", () => {
    expect(captured.likeness.glasses).not.toBeNull()
  })

  it("grows hair in range and reads the top's colour", () => {
    const { hair } = captured.likeness
    expect(hair).not.toBeNull()
    expect(hair!.points.length).toBeGreaterThan(1000)
    expect(hair!.points.every((value) => Number.isFinite(value) && Math.abs(value) < 12)).toBe(true)
    const [r, g, b] = captured.colors.top!
    expect(r).toBeGreaterThan(2 * Math.max(g, b))
  })

  it("hangs a long beard from the chin, and none from a clean one", async () => {
    expect(captured.likeness.beard).toBeNull()
    const bearded = await capture(photograph(true))
    const { points } = bearded.likeness.beard!
    const heights = points.filter((_, k) => k % 3 === 1)
    expect(Math.min(...heights)).toBeLessThan(-2.2)
    expect(points.every((value) => Number.isFinite(value) && Math.abs(value) < 8)).toBe(true)
    const file = await dress(bearded, { hairId: "none" })
    expect(readJson(file.glb).meshes.map(({ name }) => name)).toContain("beard")
    expect(await problems(file.glb)).toEqual([])
  }, 60_000)

  it("writes valid files that keep every morph target, whatever the hair", async () => {
    const files = await Promise.all([
      dress(captured),
      dress(captured, { hairId: "bob" }),
      dress(captured, { hairId: "none" }),
    ])
    const names = files[0].targetNames
    for (const file of files) {
      expect(await problems(file.glb)).toEqual([])
      const mesh = readJson(file.glb).meshes.find((item) => item.name === "body")!
      expect(mesh.extras?.targetNames).toEqual(names)
      for (const primitive of mesh.primitives) expect(primitive.targets).toHaveLength(names.length)
    }
    expect(files.map((file) => file.hair.id)).toEqual([photoHairId, "bob", "none"])
  }, 60_000)

  it("restyles characters scanned by 0.1, which carry no likeness", async () => {
    const { body: _body, likeness: _likeness, hair, ...rest } = await dress(captured, { likeness: null, hairId: "bob" })
    const stored = { ...rest, hair: { id: hair.id } }
    const hoodie = await exportCharacter(model, restyleInput(stored, { outfit: "hoodie", body: "feminine" }), codec)
    expect(hoodie.look.outfit).toBe("hoodie")
    expect(hoodie.hair.id).toBe("bob")
    expect(await problems(hoodie.glb)).toEqual([])
  }, 60_000)
})

describe("readGaze", () => {
  it("is level for centred irises and turns with them", () => {
    const landmarks = new Float32Array(478 * 3)
    const put = (index: number, x: number, y: number) => landmarks.set([x, y, 0], index * 3)
    const look = (shift: number) => {
      put(33, 0.3, 0.5)
      put(133, 0.4, 0.5)
      put(362, 0.6, 0.5)
      put(263, 0.7, 0.5)
      put(468, 0.35 + shift, 0.5)
      put(473, 0.65 + shift, 0.5)
      return readGaze(landmarks, 1)[0]
    }
    expect(look(0)).toBeCloseTo(0, 5)
    expect(look(0.01)).toBeGreaterThan(0)
    expect(look(-0.01)).toBeCloseTo(-look(0.01), 5)
  })
})

describe("sRGB", () => {
  it("round-trips every level", () => {
    for (let level = 0; level < 256; level++) expect(Math.round(linearToSrgb(srgbToLinear(level)))).toBe(level)
  })
})
