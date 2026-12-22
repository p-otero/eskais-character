// Upper lashes, as slivers rooted on the edge of the lid. They are part of the body's mesh, so they blink with it.
import { add, randomizer, unit, type V3 } from "../likeness/vec.ts"
import type { AnnyModel } from "./anny.ts"
import { targetVectors, type HeadFrame } from "./regions.ts"

const perEye = 46
const pointsPerLash = 5

export interface Lashes {
  positions: number[]
  normals: number[]
  indices: number[]
  /** The lid's vertex each point moves with. */
  follow: number[]
}

/** Vertices along the upper lid's edge, inner to outer: the lowest ones that a blink moves. */
function lidEdge(
  model: AnnyModel,
  vertices: Float32Array,
  parts: Uint8Array,
  centre: V3,
  radius: number,
  blink: Float32Array,
) {
  const moved = (v: number) => -blink[v * 3 + 1]!
  const near: number[] = []
  for (let v = 0; v < model.vertexCount; v++) {
    if (parts[v] !== 0 || moved(v) <= 0) continue
    const [x, y, z] = [0, 1, 2].map((axis) => vertices[v * 3 + axis]! - centre[axis]!) as V3
    if (z > 0.2 * radius && Math.hypot(x, y, z) < 1.3 * radius) near.push(v)
  }
  const most = Math.max(...near.map(moved))
  const lid = near.filter((v) => moved(v) > 0.45 * most)
  const columns = 9
  const xs = lid.map((v) => vertices[v * 3]!)
  const [from, to] = [Math.min(...xs), Math.max(...xs)]
  const edge: number[] = []
  for (let c = 0; c < columns; c++) {
    const inside = lid.filter(
      (v) => Math.min(Math.floor(((vertices[v * 3]! - from) / (to - from)) * columns), columns - 1) === c,
    )
    if (inside.length) edge.push(inside.reduce((low, v) => (vertices[v * 3 + 1]! < vertices[low * 3 + 1]! ? v : low)))
  }
  return edge.toSorted((a, b) => Math.abs(vertices[a * 3]!) - Math.abs(vertices[b * 3]!))
}

export function growLashes(model: AnnyModel, vertices: Float32Array, parts: Uint8Array, frame: HeadFrame): Lashes {
  const out: Lashes = { positions: [], normals: [], indices: [], follow: [] }
  const random = randomizer(17)
  const scale = frame.eyeRadius / 0.0125
  for (const [label, centre] of [
    ["eyeBlinkLeft", frame.eyeLeft],
    ["eyeBlinkRight", frame.eyeRight],
  ] as const) {
    const blink = targetVectors(model, label)
    const edge = lidEdge(model, vertices, parts, centre, frame.eyeRadius, blink)
    if (edge.length < 4) continue
    const point = (v: number): V3 => [vertices[v * 3]!, vertices[v * 3 + 1]!, vertices[v * 3 + 2]!]
    const outer = Math.sign(centre[0]) || 1
    for (let lash = 0; lash < perEye; lash++) {
      const t = (lash + random()) / perEye
      const along = t * (edge.length - 1)
      const i = Math.min(Math.floor(along), edge.length - 2)
      const [a, b] = [point(edge[i]!), point(edge[i + 1]!)]
      const root = add(a, add(b, a, -1), along - i)
      const away = unit(add(root, centre, -1))
      const side = unit(add(b, a, -1))
      const length = (0.0035 + 0.003 * Math.sin(Math.PI * Math.min(0.25 + 0.6 * t, 1))) * (0.8 + 0.4 * random()) * scale
      const lean = outer * (0.7 * t - 0.1) + (random() - 0.5) * 0.25
      const low = unit([away[0] + lean, away[1] * 0.4 - 0.05, away[2]])
      const high = unit([away[0] + lean, away[1] * 0.4 + 0.75, away[2]])
      const middle = add(root, low, length * 0.5)
      const tip = add(middle, high, length * 0.6)
      const half = 0.00016 * scale
      const base = out.positions.length / 3
      for (const p of [
        add(root, side, -half),
        add(root, side, half),
        add(middle, side, -half * 0.7),
        add(middle, side, half * 0.7),
        tip,
      ])
        out.positions.push(...p)
      for (let k = 0; k < pointsPerLash; k++) {
        out.normals.push(...away)
        out.follow.push(edge[along - i > 0.5 ? i + 1 : i]!)
      }
      // Both ways round: the body's material hides what faces away.
      for (const [p, q, s] of [
        [0, 1, 2],
        [1, 3, 2],
        [2, 3, 4],
      ] as const)
        out.indices.push(base + p, base + q, base + s, base + q, base + p, base + s)
    }
  }
  return out
}
