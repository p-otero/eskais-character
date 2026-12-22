// The room hair has around a head: the surface it lies on, seen from inside the head, and how far the photo shows it
// standing off.
import type { Similarity } from "../scan/fit-face.ts"
import type { PhotoHair } from "./photo-hair.ts"
import { add, clamp, dot, unit, type V3 } from "./vec.ts"

const psiCells = 192
const capRows = 64
const dropRows = 128
const dropLength = 0.45

export type HairEnvelope = ReturnType<typeof hairEnvelope>

export interface EnvelopeInput {
  positions: Float32Array
  faces: ArrayLike<number>
  /** Triangles of the head, without eyes and mouth. */
  head: ArrayLike<number>
  eyeMid: V3
  eyeDistance: number
  pose: Similarity
  curly: boolean
}

export function hairEnvelope(
  { positions, faces, head, eyeMid, eyeDistance: d, pose, curly }: EnvelopeInput,
  photo: PhotoHair,
) {
  const r = pose.rotation
  const vertex = (v: number): V3 => [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!]
  const look: V3 = [r[6], r[7], r[8]]
  const right: V3 = [r[0], r[1], r[2]]
  const up: V3 = [r[3], r[4], r[5]]
  const project = (p: V3): V3 => [
    (pose.scale * dot(right, p) + pose.translation[0]) * photo.ratio,
    -(pose.scale * dot(up, p) + pose.translation[1]) * photo.ratio,
    dot(look, p),
  ]
  const cell = (x: number, y: number) => {
    const [px, py] = [Math.round(x), Math.round(y)]
    return px < 0 || py < 0 || px >= photo.width || py >= photo.height ? -1 : py * photo.width + px
  }

  const headDepth = new Float32Array(photo.width * photo.height).fill(-10)
  const centre: V3 = [0, eyeMid[1] + 0.35 * d, eyeMid[2] - 1.45 * d]
  // Around the head: an angle about the vertical, and rows from the crown to the equator and then straight down.
  const rows = capRows + dropRows
  const inner = new Float32Array(psiCells * rows)
  const locate = (p: V3) => {
    const [x, y, z] = [p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]]
    const flat = Math.hypot(x, z)
    const psi = ((Math.atan2(x, z) / Math.PI / 2 + 1) % 1) * psiCells
    return y >= 0
      ? { psi, row: (Math.atan2(flat, y) / (Math.PI / 2)) * capRows, radius: Math.hypot(flat, y) }
      : { psi, row: capRows + (-y / dropLength) * dropRows, radius: flat }
  }
  const outward = (p: V3): V3 => unit([p[0] - centre[0], Math.max(p[1] - centre[1], 0), p[2] - centre[2]])
  const splat = (indices: ArrayLike<number>, depth: boolean) => {
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [vertex(indices[t]!), vertex(indices[t + 1]!), vertex(indices[t + 2]!)]
      if (Math.abs(a[0]) > 0.24 || a[1] < centre[1] - dropLength - 0.02) continue
      const edge = Math.max(Math.hypot(...add(a, b, -1)), Math.hypot(...add(a, c, -1)), Math.hypot(...add(b, c, -1)))
      const parts = clamp(Math.ceil(edge / 0.0011), 1, 40)
      for (let i = 0; i <= parts; i++)
        for (let j = 0; j <= parts - i; j++) {
          const p = add(add(a, add(b, a, -1), i / parts), add(c, a, -1), j / parts)
          const at = locate(p)
          if (at.row < rows) {
            const index = Math.floor(at.row) * psiCells + (Math.floor(at.psi) % psiCells)
            inner[index] = Math.max(inner[index]!, at.radius)
          }
          if (!depth) continue
          const q = project(p)
          const pixel = cell(q[0], q[1])
          if (pixel >= 0) headDepth[pixel] = Math.max(headDepth[pixel]!, q[2])
        }
    }
  }
  splat(faces, false)
  splat(head, true)
  for (let row = 0; row < rows; row++)
    for (let psi = 0; psi < psiCells; psi++) {
      const index = row * psiCells + psi
      if (inner[index]) continue
      for (let reach = 1; reach < psiCells / 2 && !inner[index]; reach++)
        inner[index] = Math.max(
          inner[row * psiCells + ((psi + reach) % psiCells)]!,
          inner[row * psiCells + ((psi - reach + psiCells) % psiCells)]!,
        )
    }
  const sample = (map: Float32Array, at: { psi: number; row: number }) => {
    const row = clamp(at.row - 0.5, 0, rows - 1.001)
    const psi = at.psi - 0.5 + psiCells
    const [r0, p0] = [Math.floor(row), Math.floor(psi)]
    const [tr, tp] = [row - r0, psi - p0]
    const value = (y: number, x: number) => map[y * psiCells + (x % psiCells)]!
    return (
      (value(r0, p0) * (1 - tp) + value(r0, p0 + 1) * tp) * (1 - tr) +
      (value(r0 + 1, p0) * (1 - tp) + value(r0 + 1, p0 + 1) * tp) * tr
    )
  }

  // How far the hair stands off the head along its outline in the photo, for the picture's left and right.
  const across = unit([right[0], 0, right[2]])
  const thickness = [-1, 1].map((side) => {
    const out = new Float32Array(rows)
    for (let row = 0; row < rows; row++) {
      const theta = Math.min(((row + 0.5) / capRows) * (Math.PI / 2), Math.PI / 2)
      const fall = row < capRows ? 0 : ((row + 0.5 - capRows) / dropRows) * dropLength
      const origin: V3 = [centre[0], centre[1] - fall, centre[2]]
      const ray: V3 = [across[0] * side * Math.sin(theta), Math.cos(theta), across[2] * side * Math.sin(theta)]
      let headEdge = 0
      let hairEdge = -1
      let gap = 0
      for (let t = 0; t < 0.32; t += 0.0015) {
        const q = project(add(origin, ray, t))
        const pixel = cell(q[0], q[1])
        if (pixel < 0) break
        if (headDepth[pixel]! > -9) headEdge = t
        if (photo.cover[pixel]! > 0.5) {
          hairEdge = t
          gap = 0
        } else if (t > headEdge && (gap += 0.0015) > 0.02) break
      }
      out[row] = hairEdge < headEdge - 0.012 ? -1 : clamp(hairEdge - headEdge, 0, 0.15)
    }
    return out
  })
  // Straight hair lies on the crown: more than this there is a head that leans further than the fit says.
  const crownRoom = curly ? 0.15 : 0.03
  // How low it hangs beside the face.
  let lowest = 0
  for (const side of thickness) {
    let misses = 0
    for (let row = capRows; row < rows && misses < 10; row++) {
      if (side[row]! > 0.004) {
        lowest = Math.max(lowest, row)
        misses = 0
      } else misses++
    }
  }
  const hang = lowest ? ((lowest - capRows) / dropRows) * dropLength : 0
  const earRow = capRows + Math.round(((0.5 * d) / dropLength) * dropRows)
  const overEars = Math.min(...thickness.map((side) => Math.max(...side.slice(earRow - 2, earRow + 3))))
  // Hair that covers both ears falls, however soon it ends; cropped sides lie flatter there.
  const long = hang > 1.75 * d || (overEars > 0.016 && hang > 0.6 * d)
  const end = centre[1] - hang
  const smoothThickness = thickness.map((side) =>
    side.map((_, row) => {
      let sum = 0
      let count = 0
      for (let k = Math.max(row - 5, 0); k <= Math.min(row + 5, rows - 1); k++) {
        sum += clamp(side[k]!, 0, k < capRows ? crownRoom : 0.15)
        count++
      }
      return sum / count
    }),
  )
  const standOff = (p: V3) => {
    const at = locate(p)
    const row = clamp(Math.floor(at.row), 0, rows - 1)
    const flat = unit([p[0] - centre[0], 0, p[2] - centre[2]])
    const w = 0.5 + 0.5 * dot(flat, across) * Math.min(at.row / 20, 1)
    return smoothThickness[0]![row]! * (1 - w) + smoothThickness[1]![row]! * w
  }

  const shows = (q: V3) => {
    const pixel = cell(q[0], q[1])
    return pixel >= 0 && q[2] > headDepth[pixel]! - 0.004 ? pixel : -1
  }
  return {
    centre,
    look,
    right,
    up,
    vertex,
    project,
    cell,
    shows,
    outward,
    standOff,
    long,
    /** Height at which long hair ends. */
    end,
    locate,
    /** Distance from the head's axis to its surface. */
    wall: (at: { psi: number; row: number }) => sample(inner, at),
    belowEars: (at: { row: number }) => at.row > capRows,
  }
}
