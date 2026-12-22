// Glasses as their own object: the photo's frame, read off the segmenter's mask on a sheet in front of the eyes. The half
// the photo shows best is used for both sides, so a turned head still gets a whole pair.
import { linearToSrgb, srgbToLinear, type RgbaImage } from "../scan/colors.ts"
import type { Similarity } from "../scan/fit-face.ts"
import { partAt, partClass, type FaceParts } from "./parts.ts"
import type { V3 } from "./vec.ts"

/** Lengths are in eye distances from the middle of the eyes, so they fit any head. */
export interface GlassesShape {
  halfWidth: number
  bottom: number
  top: number
  /** Depth of the sheet from its middle to its end. */
  depth: Float32Array
  /** Where an arm leaves the frame, and the ear it goes to, on the +x side. */
  arm: { from: V3; to: V3 }
  /** Linear. */
  color: V3
}

export interface ReadGlasses extends GlassesShape {
  /** RGBA sRGB, first row at the top: opaque where the frame or a dark lens is, faint on clear lenses. */
  texture: Uint8ClampedArray<ArrayBuffer>
}

export const glassesSize = 320

export interface GlassesInput {
  image: RgbaImage
  parts: FaceParts
  pose: Similarity
  positions: Float32Array
  head: ArrayLike<number>
  eyeMid: V3
  eyeDistance: number
  eyeRadius: number
  gain: readonly number[]
}

/** The frame's last column and the middle row of its last few. */
function outerEnd(solid: Uint8Array, half: number, tall: number): [column: number, row: number] {
  let end = 0
  const middles: number[] = []
  for (let column = 0; column < half; column++) {
    let [count, sum] = [0, 0]
    for (let row = 0; row < tall; row++)
      if (solid[row * half + column]) {
        count++
        sum += row
      }
    middles.push(sum / Math.max(count, 1))
    if (count > 4) end = column
  }
  const last = middles.slice(Math.max(end - 5, 0), end + 1)
  return [end, last.reduce((sum, row) => sum + row, 0) / last.length]
}

/** On a flat sheet the arms of a nodding head stick out like horns, so the frame ends right after its lens. */
function trimArms(
  mask: Float32Array,
  solid: Uint8Array,
  outside: Uint8Array,
  half: number,
  tall: number,
  /** Height of the sheet in eye distances. */
  height: number,
) {
  const spans = Array.from({ length: half }, (_, column) => {
    let [first, last, glass] = [tall, -1, 0]
    for (let row = 0; row < tall; row++) {
      if (solid[row * half + column]) {
        first = Math.min(first, row)
        last = row
      } else if (!outside[row * half + column]) glass++
    }
    return { first, last, glass }
  })
  const lens = spans.slice(Math.floor(half * 0.2), Math.floor(half * 0.6)).filter(({ last }) => last >= 0)
  const highest = Math.min(...lens.map(({ first }) => first))
  const lowest = Math.max(...lens.map(({ last }) => last))
  let end = spans.findLastIndex(({ glass }) => glass > tall * 0.03)
  if (end < half * 0.45) end = spans.findLastIndex(({ first, last }) => last - first > 0.5 * (lowest - highest))
  // No frame is wider than the face.
  end = Math.min(end, half * 0.82)
  const margin = (tall * 0.04) / height
  for (let column = Math.floor(half * 0.5); column < half; column++) {
    const past = Math.max(column - end, 0) / (half * 0.09)
    // Rounds off the corner where the arm was.
    const room = margin - past ** 2 * tall * 0.2
    for (let row = 0; row < tall; row++)
      if (past > 1 || row < highest - room || row > lowest + room) {
        mask[row * half + column] = 0
        solid[row * half + column] = 0
        outside[row * half + column] = 1
      }
  }
}

export function readGlasses(input: GlassesInput): ReadGlasses | null {
  const { image, parts, pose, positions, head, eyeMid, eyeDistance: d, eyeRadius, gain } = input
  const r = pose.rotation
  const half = glassesSize
  const tall = glassesSize
  const halfWidth = 1.22 * d
  const [bottom, top] = [eyeMid[1] - 0.72 * d, eyeMid[1] + 0.5 * d]
  const front = eyeMid[2] + eyeRadius + 0.011
  const curve = (x: number) => front - 2.6 * x * x
  let push = 0
  for (const v of new Set(Array.from(head))) {
    const [x, y, z] = [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!]
    if (Math.abs(x) < 0.2 * d || Math.abs(x) > d || y < eyeMid[1] - 0.45 * d || y > eyeMid[1] + 0.4 * d) continue
    push = Math.max(push, z + 0.0015 - curve(x))
  }
  const depth = (x: number) => curve(x) + Math.min(push, 0.012)
  const onPhoto = (x: number, y: number): [number, number] => {
    const z = depth(x)
    return [
      (r[0] * x + r[1] * y + r[2] * z) * pose.scale + pose.translation[0],
      -((r[3] * x + r[4] * y + r[5] * z) * pose.scale + pose.translation[1]),
    ]
  }
  const sides = [-1, 1].map((side) => {
    const mask = new Float32Array(half * tall)
    let area = 0
    for (let row = 0; row < tall; row++)
      for (let column = 0; column < half; column++) {
        const [px, py] = onPhoto(
          side * ((column + 0.5) / half) * halfWidth,
          top - ((row + 0.5) / tall) * (top - bottom),
        )
        const value = partAt(parts, partClass.other, px, py)
        mask[row * half + column] = value
        if (value > 0.5) area++
      }
    return { side, mask, area }
  })
  // A lone patch on one side is a reflection, an earring or a hand.
  if (
    Math.min(...sides.map(({ area }) => area)) < half * tall * 0.004 ||
    sides[0]!.area + sides[1]!.area < half * tall * 0.03
  )
    return null
  // What also covers the forehead is a fringe, a hat or a scarf.
  let above = 0
  const band = 16
  for (let row = 0; row < band; row++)
    for (let column = 0; column < band; column++) {
      const x = (((column + 0.5) / band) * 2 - 1) * 0.8 * d
      if (partAt(parts, partClass.other, ...onPhoto(x, eyeMid[1] + (0.65 + (0.35 * row) / band) * d)) > 0.5) above++
    }
  if (above > band * band * 0.3) return null
  const best = sides[0]!.area > sides[1]!.area ? sides[0]! : sides[1]!
  const { mask, side } = best
  const solid = Uint8Array.from(mask, (value) => (value > 0.45 ? 1 : 0))

  // Without a frame to both sides of an eye it is not a pair of glasses.
  const [reach] = outerEnd(solid, half, tall)
  if (reach < half * 0.45) return null
  // Locks beside the temples can pass for one, but nothing of them is in front of the eyes.
  let crossed = 0
  const [from, to] = [Math.floor(half * 0.14), Math.floor(half * 0.66)]
  for (let column = from; column < to; column++)
    for (let row = 0; row < tall; row++)
      if (solid[row * half + column]) {
        crossed++
        break
      }
  if (crossed < (to - from) * 0.6) return null

  // Clear lenses: what the frame closes in.
  const outside = new Uint8Array(half * tall)
  const queue: number[] = []
  const visit = (row: number, column: number) => {
    if (row < 0 || column < 0 || row >= tall || column >= half) return
    const index = row * half + column
    if (outside[index] || solid[index]) return
    outside[index] = 1
    queue.push(index)
  }
  for (let column = 0; column < half; column++) {
    visit(0, column)
    visit(tall - 1, column)
  }
  for (let row = 0; row < tall; row++) visit(row, half - 1)
  // The column between the eyes is open above and below the bridge.
  for (let row = 0; row < tall; row++) visit(row, 0)
  for (let index = queue.pop(); index !== undefined; index = queue.pop()) {
    const [row, column] = [Math.floor(index / half), index % half]
    visit(row - 1, column)
    visit(row + 1, column)
    visit(row, column - 1)
    visit(row, column + 1)
  }

  trimArms(mask, solid, outside, half, tall, (top - bottom) / d)
  const colors: V3[] = []
  const texel = (row: number, column: number): V3 => {
    const [px, py] = onPhoto(side * ((column + 0.5) / half) * halfWidth, top - ((row + 0.5) / tall) * (top - bottom))
    const at =
      (Math.min(Math.max(Math.round(py), 0), image.height - 1) * image.width +
        Math.min(Math.max(Math.round(px), 0), image.width - 1)) *
      4
    // Frames are glossy: the skin's full correction would turn black plastic grey.
    return [0, 1, 2].map((k) => Math.min(srgbToLinear(image.data[at + k]!) * gain[k]! ** 0.6, 0.8)) as V3
  }
  for (let row = 0; row < tall; row++)
    for (let column = 0; column < half; column++) {
      const index = row * half + column
      if (mask[index]! > 0.8) colors.push(texel(row, column))
    }
  if (colors.length === 0) return null
  const color = [0, 1, 2].map(
    (k) => colors.map((c) => c[k]!).toSorted((a, b) => a - b)[Math.floor(colors.length * 0.4)]!,
  ) as V3
  const width = half * 2
  const texture = new Uint8ClampedArray(width * tall * 4)
  for (let row = 0; row < tall; row++)
    for (let column = 0; column < half; column++) {
      const index = row * half + column
      const opaque = Math.min(Math.max((mask[index]! - 0.3) / 0.3, 0), 1)
      const glass = !solid[index] && !outside[index] ? 0.07 : 0
      const own = texel(row, column)
      const shade = [0, 1, 2].map((k) =>
        linearToSrgb(own[k]! * 0.45 * mask[index]! + color[k]! * (1 - 0.45 * mask[index]!)),
      )
      for (const x of [half + column, half - 1 - column])
        texture.set([...shade, Math.max(opaque, glass) * 255], (row * width + x) * 4)
    }

  // The arms pass just outside the temples to the top of the ears.
  const earZ = eyeMid[2] - 1.5 * d
  let temple = 0
  for (const v of new Set(Array.from(head))) {
    const [x, y, z] = [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!]
    if (Math.abs(y - eyeMid[1]) < 0.2 * d && z > eyeMid[2] - 0.95 * d && z < eyeMid[2] - 0.65 * d)
      temple = Math.max(temple, Math.abs(x))
  }
  const [end, hinge] = outerEnd(solid, half, tall)
  const hingeX = (end / half) * halfWidth
  const hingeY = Math.max(top - (hinge / tall) * (top - bottom), eyeMid[1] - 0.05 * d)
  const local = ([x, y, z]: V3): V3 => [x / d, (y - eyeMid[1]) / d, (z - eyeMid[2]) / d]
  return {
    texture,
    halfWidth: halfWidth / d,
    bottom: (bottom - eyeMid[1]) / d,
    top: (top - eyeMid[1]) / d,
    depth: Float32Array.from({ length: 33 }, (_, k) => (depth((k / 32) * halfWidth) - eyeMid[2]) / d),
    arm: {
      from: local([hingeX, hingeY, depth(hingeX)]),
      to: local([temple + 0.003, eyeMid[1] + 0.06 * d, earZ]),
    },
    color,
  }
}
