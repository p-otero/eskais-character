// Teeth and the dark behind them. They are part of the body's mesh: the upper row follows the skin under the nose, the
// lower one the inside of the jaw, so both move with whatever opens the mouth.
import { randomizer, unit, type V3 } from "../likeness/vec.ts"
import type { AnnyModel } from "./anny.ts"
import { headFrame, targetVectors, type HeadFrame } from "./regions.ts"

/** Half widths in millimetres, from the middle outwards. */
const upperWidths = [4.2, 3.3, 3.8, 3.5, 3.4]
const lowerWidths = [2.7, 2.9, 3.4, 3.5, 3.5]
/** How fast the dental arch turns back, per millimetre. */
const bend = 0.045
const across = 4
const down = 3
const enamel: V3 = [0.5, 0.43, 0.33]
const gum: V3 = [0.2, 0.05, 0.045]
const dark: V3 = [0.012, 0.003, 0.003]

export interface Teeth {
  positions: number[]
  normals: number[]
  colors: number[]
  indices: number[]
  /** The body's vertex each point moves with. */
  follow: number[]
}

/** How far sideways a point `length` millimetres along the arch is. */
function alongArch(length: number): number {
  let x = 0
  const step = Math.abs(length) / 24
  for (let k = 0; k < 24; k++) x += step / Math.hypot(1, 2 * bend * x)
  return Math.sign(length) * x
}

const distance = (positions: ArrayLike<number>, v: number, at: V3) =>
  Math.hypot(...at.map((value, axis) => positions[v * 3 + axis]! - value))

function nearest(positions: ArrayLike<number>, among: number[], at: V3): number {
  return among.reduce((best, v) => (distance(positions, v, at) < distance(positions, best, at) ? v : best))
}

export interface Mouth {
  /** 1 on the skin that a shut mouth hides. */
  inside: Uint8Array
  teeth: Teeth
}

/** Skin with more skin in front of it: the inside of the lips and cheeks. */
function hiddenSkin(model: AnnyModel, parts: Uint8Array, near: (v: number) => boolean): Uint8Array {
  const rest = model.meanVertices
  const triangles: number[] = []
  for (let t = 0; t < model.faces.length; t += 3) if (near(model.faces[t]!)) triangles.push(t)
  const inside = new Uint8Array(model.vertexCount)
  for (let v = 0; v < model.vertexCount; v++) {
    if (parts[v] !== 0 || !near(v)) continue
    const [x, y, z] = [rest[v * 3]!, rest[v * 3 + 1]!, rest[v * 3 + 2]!]
    for (const t of triangles) {
      const [a, b, c] = [model.faces[t]! * 3, model.faces[t + 1]! * 3, model.faces[t + 2]! * 3]
      const [bx, by] = [rest[b]! - rest[a]!, rest[b + 1]! - rest[a + 1]!]
      const [cx, cy] = [rest[c]! - rest[a]!, rest[c + 1]! - rest[a + 1]!]
      const area = bx * cy - by * cx
      if (Math.abs(area) < 1e-12) continue
      const [px, py] = [x - rest[a]!, y - rest[a + 1]!]
      const s = (px * cy - py * cx) / area
      const u = (bx * py - by * px) / area
      if (s < 0 || u < 0 || s + u > 1) continue
      if (rest[a + 2]! + s * (rest[b + 2]! - rest[a + 2]!) + u * (rest[c + 2]! - rest[a + 2]!) > z + 0.0045) {
        inside[v] = 1
        break
      }
    }
  }
  return inside
}

interface Landmarks {
  inside: Uint8Array
  /** The upper lip's outer skin. */
  upperLip: number[]
  /** Where the lips meet, and the front of the upper lip above it. */
  edge: number
  lip: number
  /** What the upper and the lower teeth move with. */
  nose: number
  floor: number
}

/** Found on the model's mean head: the vertices are the same on every other. */
function findMouth(model: AnnyModel, parts: Uint8Array): Landmarks {
  const rest = model.meanVertices
  const { eyeMid, eyeDistance: d } = headFrame(model, model.meanBones)
  const jaw = targetVectors(model, "jawOpen")
  const near = (v: number) => {
    const [x, y, z] = [0, 1, 2].map((axis) => (rest[v * 3 + axis]! - eyeMid[axis]!) / d) as V3
    return Math.abs(x) < 0.62 && y < -0.7 && y > -1.85 && z > -0.8
  }
  // Nostrils above and the throat below hide skin too, but not the mouth's.
  const inside = hiddenSkin(model, parts, near).map((hidden, v) => {
    const [y, z] = [1, 2].map((axis) => (rest[v * 3 + axis]! - eyeMid[axis]!) / d) as [number, number]
    return hidden && y < -0.88 && y > -1.6 && z > -0.3 ? 1 : 0
  })
  const skin = Array.from({ length: model.vertexCount }, (_, v) => v).filter((v) => parts[v] === 0 && near(v))
  const drops = (v: number) => jaw[v * 3 + 1]! < -0.02
  const height = (v: number) => rest[v * 3 + 1]!
  // The lips meet where the skin that stays borders on the skin that drops.
  const upper = skin.filter((v) => !drops(v) && !inside[v] && height(v) > eyeMid[1] - 1.35 * d)
  const middle = upper.filter((v) => Math.abs(rest[v * 3]! - eyeMid[0]) < 0.025 * d)
  const edge = middle.reduce((low, v) => (height(v) < height(low) ? v : low))
  const lip = middle
    .filter((v) => height(v) < height(edge) + 0.08 * d)
    .reduce((out, v) => (rest[v * 3 + 2]! > rest[out * 3 + 2]! ? v : out))
  const at = (y: number, z: number): V3 => [eyeMid[0], height(edge) + y * d, rest[lip * 3 + 2]! + z * d]
  return {
    inside,
    upperLip: upper.filter((v) => height(v) < height(edge) + 0.16 * d),
    edge,
    lip,
    nose: nearest(rest, upper, at(0.3, 0)),
    floor: nearest(rest, skin.filter(drops), at(-0.32, -0.17)),
  }
}

/** `fitted` is the head before the photo's own shape: teeth stay where the skull has them, however the lips are held. */
export function growTeeth(
  model: AnnyModel,
  fitted: Float32Array,
  vertices: Float32Array,
  parts: Uint8Array,
  frame: HeadFrame,
): Mouth {
  const { inside, upperLip, edge, lip, nose, floor } = findMouth(model, parts)
  const d = frame.eyeDistance
  const mx = frame.eyeMid[0]
  const moved = (axis: number) => vertices[nose * 3 + axis]! - fitted[nose * 3 + axis]!
  const line = fitted[edge * 3 + 1]! + moved(1)
  const front = Math.min(vertices[lip * 3 + 2]!, fitted[lip * 3 + 2]! + moved(2))
  const scale = d / 0.062
  const out: Teeth = { positions: [], normals: [], colors: [], indices: [], follow: [] }
  const random = randomizer(23)

  // A pout or a turned photo can leave a lip flatter than the teeth.
  const flat = Math.min(
    0,
    ...upperLip.map((v) => {
      const x = ((vertices[v * 3]! - mx) / scale) * 1000
      const behind = vertices[v * 3 + 2]! - 0.0055 * scale
      return Math.abs(x) < 17 ? behind - (front - (0.0105 + (bend * x * x) / 1000) * scale) : 0
    }),
  )
  /** Depth of the dental arch at `x` millimetres from the middle, behind the lips. */
  const arch = (x: number, set: number) => front + flat - (0.0105 + set + (bend * x * x) / 1000) * scale
  const grid = (rows: number, columns: number, point: (row: number, column: number) => [V3, V3, V3, number]) => {
    const base = out.positions.length / 3
    for (let row = 0; row <= rows; row++)
      for (let column = 0; column <= columns; column++) {
        const [at, normal, color, follow] = point(row, column)
        out.positions.push(...at)
        out.normals.push(...normal)
        out.colors.push(...color)
        out.follow.push(follow)
      }
    for (let row = 0; row < rows; row++)
      for (let column = 0; column < columns; column++) {
        const a = base + row * (columns + 1) + column
        const [b, c, e] = [a + 1, a + columns + 1, a + columns + 2]
        out.indices.push(a, c, b, b, c, e)
      }
  }
  const row = (widths: number[], biting: number, tall: number, up: 1 | -1, set: number, follow: number) => {
    for (const side of [-1, 1]) {
      let from = 0
      widths.forEach((half) => {
        const centre = from + half
        from += half * 2
        const uneven = (random() - 0.5) * 0.0006
        const tone = 0.94 + 0.12 * random()
        const corner = 1 - 0.62 * Math.min(centre / 24, 1)
        grid(down, across, (r, c) => {
          const u = (c / across) * 2 - 1
          const t = r / down
          const x = alongArch(side * centre + u * half * 0.97)
          const slope = -2 * bend * x
          // Rounded towards its neighbours and at the corners of the biting edge.
          const bulge = -0.0009 * u ** 4 - 0.0012 * (up > 0 ? t : 1 - t) ** 4
          const bitten = (up > 0 ? t : 1 - t) ** 3 * Math.abs(u) ** 3 * 0.0009
          const y = biting + tall - t * tall + (up > 0 ? bitten : -bitten) + uneven
          const gumline = (up > 0 ? 1 - t : t) > 0.8 ? 1 : 0
          const shade = tone * corner * (1 - 0.3 * u ** 4)
          return [
            [mx + (x / 1000) * scale, line + y * scale, arch(x, set) + bulge * scale],
            unit([-slope + 0.55 * u ** 3, 0.12 * up, 1]),
            (gumline ? gum : enamel).map((value) => value * shade) as V3,
            follow,
          ]
        })
      })
    }
  }
  row(upperWidths, -0.0012, 0.0105, 1, 0, nose)
  row(lowerWidths, -0.0135, 0.0095, -1, 0.0024, floor)

  // Between the tongue and the throat; its normals look down, away from any light.
  grid(5, 6, (r, c) => {
    // Narrower below, where a dropped jaw would push its corners out through the neck.
    const x = ((c / 6) * 70 - 35) * (r < 3 ? 1 : 1 - 0.2 * (r - 2))
    const y = r < 3 ? 0.026 - 0.013 * r : -0.008 - 0.003 * (r - 3)
    return [
      [mx + (x / 1000) * scale, line + y * scale, arch(x * 0.72, 0.0165)],
      [0, -1, 0.05],
      dark,
      r < 3 ? nose : floor,
    ]
  })
  return { inside, teeth: out }
}
