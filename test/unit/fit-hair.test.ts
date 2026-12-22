import { describe, expect, it } from "vitest"
import { partClass } from "../../src/likeness/parts.ts"
import { bodyCoefficients, evaluateShape, neutralPhenotype } from "../../src/model/anny.ts"
import { fitHair, type HairProportions } from "../../src/model/hair.ts"
import type { RgbaImage } from "../../src/scan/colors.ts"
import type { PersonMask } from "../../src/scan/detect.ts"
import type { Similarity } from "../../src/scan/fit-face.ts"
import { fitHairToPhoto, viewHead } from "../../src/scan/fit-hair.ts"
import { readHairMasks } from "../../src/scan/hair-mask.ts"
import { readHairOutline } from "../../src/scan/hair-outline.ts"
import { readHairTexture, textureThresholds } from "../../src/scan/texture.ts"
import { loadAnny } from "../load-anny.ts"
import { loadHair } from "../load-hair.ts"

const model = loadAnny()
const asset = loadHair()
const person = evaluateShape(model, { body: bodyCoefficients(model, neutralPhenotype) })
const photo = { width: 480, height: 640 }
const head = model.boneLabels.indexOf("head") * 3
// Head and shoulders, 0.6 m tall, seen from the front.
const scale = photo.height / 0.6
const pose: Similarity = {
  scale,
  rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  translation: [
    photo.width / 2 - scale * (person.bones[head] ?? 0),
    -photo.height / 2 - scale * (person.bones[head + 1] ?? 0),
    0,
  ],
}

const view = viewHead(model, person, pose, photo)

/** The mask a perfect segmenter would give for a style: its triangles' pixels, minus the ones behind the body. */
function maskOf(id: string, proportions: HairProportions): PersonMask {
  const { width, height } = photo
  const depth = new Float32Array(width * height).fill(Number.NEGATIVE_INFINITY)
  const data = new Uint8Array(width * height)
  const draw = (points: Float32Array, indices: ArrayLike<number>, value: number) => {
    for (let t = 0; t < indices.length; t += 3) {
      const corners = [0, 1, 2].map((k) => {
        const v = (indices[t + k] ?? 0) * 3
        return [
          scale * (points[v] ?? 0) + pose.translation[0],
          -(scale * (points[v + 1] ?? 0) + pose.translation[1]),
          points[v + 2] ?? 0,
        ] as const
      })
      const [a, b, c] = corners as [(typeof corners)[0], (typeof corners)[0], (typeof corners)[0]]
      const longest = Math.max(
        Math.hypot(a[0] - b[0], a[1] - b[1]),
        Math.hypot(a[0] - c[0], a[1] - c[1]),
        Math.hypot(b[0] - c[0], b[1] - c[1]),
      )
      const steps = Math.ceil(longest) + 1
      for (let i = 0; i <= steps; i++)
        for (let j = 0; j <= steps - i; j++) {
          const [u, w] = [i / steps, j / steps]
          const at = (axis: 0 | 1 | 2) => a[axis] * (1 - u - w) + b[axis] * u + c[axis] * w
          const [x, y] = [Math.floor(at(0)), Math.floor(at(1))]
          const index = y * width + x
          if (x < 0 || y < 0 || x >= width || y >= height || at(2) <= (depth[index] ?? 0)) continue
          depth[index] = at(2)
          data[index] = value
        }
    }
  }
  draw(person.vertices, model.faces, 0)
  const hair = fitHair(asset, id, person.vertices, { proportions })
  draw(hair.positions, hair.indices, 255)
  return { width, height, data }
}

const noise = (x: number, y: number) =>
  ((Math.imul(x * 374_761_393 + y * 668_265_263, 1_274_126_177) >>> 24) & 255) / 255

describe("fitHairToPhoto", () => {
  it("leaves a bald head bald", () => {
    const mask = { ...photo, data: new Uint8Array(photo.width * photo.height) }
    const outline = { length: "none", area: 0, curly: false } as const
    expect(fitHairToPhoto(asset, view, mask, outline).id).toBe("none")
  })

  it.each([
    ["bob", "medium"],
    ["fringe-bob", "medium"],
    ["long", "long"],
  ] as const)("finds %s from its own outline", (id, length) => {
    const mask = maskOf(id, { volume: 1, length: 1 })
    const fit = fitHairToPhoto(asset, view, mask, { length, area: 1, curly: false })
    expect(fit.id).toBe(id)
    expect(fit.overlap).toBeGreaterThan(0.8)
  })

  it("grows an afro to the size in the photo", () => {
    const outline = { length: "medium", area: 1, curly: true } as const
    const fits = [1.3, 3].map((volume) => fitHairToPhoto(asset, view, maskOf("afro", { volume, length: 1 }), outline))
    expect(fits.map((fit) => fit.id)).toEqual(["afro", "afro"])
    expect(fits[1]!.proportions.volume).toBeGreaterThan(fits[0]!.proportions.volume)
  })
})

const inFace = (x: number, y: number) => Math.abs(x - 100) < 30 && y > 50 && y < 170
const hairCap = (x: number, y: number) => Math.abs(x - 100) < 35 && y > 25 && y <= 50

describe("readHairMasks", () => {
  const size = 200
  const landmarks = new Float32Array(478 * 3).fill(0.5)
  const place = (index: number, x: number, y: number) => landmarks.set([x / size, y / size, 0], index * 3)
  place(10, 100, 50)
  place(152, 100, 130)
  place(234, 70, 90)
  place(454, 130, 90)
  const draw = (shows: (x: number, y: number) => boolean) =>
    Float32Array.from({ length: size * size }, (_, k) => (shows(k % size, Math.floor(k / size)) ? 1 : 0))
  const masks = (hair: (x: number, y: number) => boolean, segmented: (x: number, y: number) => boolean) => {
    const classes = Object.values(partClass).map(() => new Float32Array(size * size))
    classes[partClass.hair] = draw(hair)
    classes[partClass.face] = draw(inFace)
    const data = Uint8Array.from(draw(segmented), (value) => value * 255)
    const parts = { left: 0, top: 0, side: size, size, classes }
    return readHairMasks({ width: size, height: size, data }, parts, landmarks, { width: size, height: size })
  }
  const at = (mask: PersonMask, x: number, y: number) => mask.data[y * size + x]!

  it("keeps the hair either segmenter finds", () => {
    const left = masks(hairCap, (x, y) => hairCap(x, y) && x < 100)
    const right = masks((x, y) => hairCap(x, y) && x < 100, hairCap)
    for (const { hair } of [left, right]) expect([at(hair, 80, 40), at(hair, 120, 40)]).toEqual([255, 255])
  })

  it("tells a beard from the hair", () => {
    const { hair, beard } = masks(hairCap, (x, y) => hairCap(x, y) || (inFace(x, y) && y > 120))
    expect([at(beard, 100, 150), at(beard, 100, 40)]).toEqual([255, 0])
    expect([at(hair, 100, 150), at(hair, 100, 40)]).toEqual([0, 255])
  })

  it("finds no hair on a bald head", () => {
    expect(
      Math.max(
        ...masks(
          () => false,
          () => false,
        ).hair.data,
      ),
    ).toBe(0)
  })
})

/** A cap of hair `thick` over a face 60 wide and 80 tall that hangs beside it down to `bottom`. */
const cap = (thick: number, bottom: number) => (x: number, y: number) =>
  y < bottom && Math.hypot(x / (30 + thick), Math.min(y, 0) / (45 + thick)) < 1 && (Math.abs(x) > 30 || y < -30)

describe("readHairOutline", () => {
  const size = 200
  const middle = [100, 110] as const
  /** A face 60 wide and 80 tall in the middle of the picture, turned by `roll`. */
  const turned = (x: number, y: number, roll: number) =>
    [
      middle[0] + (x * Math.cos(roll) - y * Math.sin(roll)),
      middle[1] + (x * Math.sin(roll) + y * Math.cos(roll)),
    ] as const
  const read = (isHair: (x: number, y: number) => boolean, roll = 0) => {
    const landmarks = new Float32Array(478 * 3)
    for (const [index, x, y] of [
      [10, 0, -40],
      [152, 0, 40],
      [234, -30, 0],
      [454, 30, 0],
    ] as const) {
      const [px, py] = turned(x, y, roll)
      landmarks.set([px / size, py / size, 0], index * 3)
    }
    const data = Uint8Array.from({ length: size * size }, (_, k) => {
      const dx = (k % size) + 0.5 - middle[0]
      const dy = Math.floor(k / size) + 0.5 - middle[1]
      const x = dx * Math.cos(roll) + dy * Math.sin(roll)
      const y = dy * Math.cos(roll) - dx * Math.sin(roll)
      return isHair(x, y) ? 255 : 0
    })
    return readHairOutline({ width: size, height: size, data }, landmarks, { width: size, height: size }).length
  }

  it.each([0, 0.3, -0.3])("reads the length whatever the head's tilt (%s rad)", (roll) => {
    expect(read(() => false, roll)).toBe("none")
    expect(read(cap(10, -20), roll)).toBe("short")
    expect(read(cap(15, 30), roll)).toBe("medium")
    expect(read(cap(15, 75), roll)).toBe("long")
  })

  it("ignores a collar below short hair", () => {
    const hair = cap(10, -20)
    expect(read((x, y) => hair(x, y) || (y > 45 && y < 60))).toBe("short")
  })

  it("reads hair at the sides only as bald", () => {
    expect(read((x, y) => Math.abs(x) > 28 && Math.abs(x) < 36 && y > -20 && y < 0)).toBe("none")
  })
})

describe("readHairTexture", () => {
  const size = 360
  /** Every landmark the reader uses, on a face 180 px wide in the middle of the picture. */
  const landmarks = new Float32Array(478 * 3).fill(0.5)
  const place = (index: number, x: number, y: number) => landmarks.set([x / size, y / size, 0], index * 3)
  place(234, 90, 200)
  place(454, 270, 200)
  place(17, 180, 270)
  place(152, 180, 320)
  for (const [k, index] of [150, 379, 136, 365].entries()) place(index, k % 2 ? 240 : 120, 290)
  for (const [k, index] of [50, 280, 205, 425].entries()) place(index, k % 2 ? 235 : 125, 215)
  const picture = (light: (x: number, y: number) => number): RgbaImage => ({
    width: size,
    height: size,
    data: Uint8ClampedArray.from({ length: size * size * 4 }, (_, k) =>
      k % 4 === 3 ? 255 : light((k >> 2) % size, Math.floor((k >> 2) / size)),
    ),
  })
  const mask: PersonMask = {
    width: size,
    height: size,
    data: Uint8Array.from({ length: size * size }, (_, k) => (Math.floor(k / size) < 120 ? 255 : 0)),
  }
  const none: PersonMask = { ...mask, data: new Uint8Array(size * size) }

  it("tells strands that run together from curls", () => {
    const straight = readHairTexture(
      picture((x) => 120 + 60 * Math.sin(x / 2)),
      landmarks,
      mask,
      none,
    )
    const curly = readHairTexture(
      picture((x, y) => 80 + 100 * noise(x >> 2, y >> 2)),
      landmarks,
      mask,
      none,
    )
    expect(straight.coherence).toBeGreaterThan(0.8)
    expect(curly.coherence).toBeLessThan(textureThresholds.curly)
  })

  it("sees a beard by its detail, not by a tint or a shadow", () => {
    const shadowed = picture((_, y) => (y > 260 ? 90 : 180))
    const bearded = picture((x, y) => (y > 260 ? 60 + 90 * noise(x, y) : 180))
    expect(readHairTexture(shadowed, landmarks, mask, none).beard).toBe(false)
    expect(readHairTexture(bearded, landmarks, mask, none).beard).toBe(true)
  })
})
