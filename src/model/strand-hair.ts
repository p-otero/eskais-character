// The photo's hair as geometry: cards that carry a texture of strands.
import { guidePoints } from "../likeness/grow.ts"
import { hairColumns } from "../likeness/small-textures.ts"
import { add, cross, dot, randomizer, unit, type V3 } from "../likeness/vec.ts"
import type { HairStrands } from "./likeness.ts"

export interface StrandHair {
  positions: Float32Array
  normals: Float32Array
  /** Brightness per vertex, relative to the hair's colour. */
  shades: Float32Array
  uvs: Float32Array
  indices: Uint32Array
}

export interface StrandPlace {
  /** From eye distances around the eyes to metres. */
  at: (x: number, y: number, z: number) => V3
  /** The middle of the head: hair faces away from it. */
  centre: V3
  /** Size of this head next to an average one. */
  scale: number
}

function outwards(centre: V3, p: V3): V3 {
  return unit([p[0] - centre[0], Math.max(p[1] - centre[1], 0), p[2] - centre[2]])
}

/** A strand's points, evenly resampled. */
function strandLine({ points }: HairStrands, strand: number, count: number, { at }: StrandPlace): V3[] {
  const read = (k: number): V3 => {
    const from = (strand * guidePoints + k) * 3
    return at(points[from]!, points[from + 1]!, points[from + 2]!)
  }
  const guide = Array.from({ length: guidePoints }, (_, k) => read(k))
  return Array.from({ length: count }, (_, k) => {
    const along = (k / (count - 1)) * (guidePoints - 1)
    const i = Math.min(Math.floor(along), guidePoints - 2)
    const t = along - i
    // Catmull-Rom: straight segments would show as corners along the outline.
    const [a, b, c, e] = [
      guide[Math.max(i - 1, 0)]!,
      guide[i]!,
      guide[i + 1]!,
      guide[Math.min(i + 2, guidePoints - 1)]!,
    ]
    return [0, 1, 2].map(
      (axis) =>
        b[axis]! +
        (t / 2) *
          (c[axis]! -
            a[axis]! +
            t *
              (2 * a[axis]! -
                5 * b[axis]! +
                4 * c[axis]! -
                e[axis]! +
                t * (3 * (b[axis]! - c[axis]!) + e[axis]! - a[axis]!))),
    ) as V3
  })
}

const shadeAt = ({ shades }: HairStrands, strand: number, t: number) =>
  shades[strand * guidePoints + Math.round(t * (guidePoints - 1))]!

/** Swings a line around itself, more towards the tip. */
function curl(line: V3[], centre: V3, size: number, wave: number, phase: number): V3[] {
  let distance = 0
  return line.map((p, k) => {
    const next = line[Math.min(k + 1, line.length - 1)]!
    const before = line[Math.max(k - 1, 0)]!
    distance += Math.hypot(...add(p, before, -1))
    const n = outwards(centre, p)
    const side = unit(cross(unit(add(next, before, -1)), n))
    const angle = (distance / wave) * Math.PI * 2 + phase
    const grown = size * Math.min(distance / 0.02, 1)
    return add(add(p, side, grown * Math.cos(angle)), n, grown * (1 + Math.sin(angle)))
  })
}

export function hairCards(hair: HairStrands, place: StrandPlace): StrandHair {
  const random = randomizer(5)
  const strands = hair.layers.length
  const rows = hair.curly ? 14 : hair.long ? 15 : 9
  const every = hair.curly || hair.long ? 0.62 : 1
  const positions: number[] = []
  const normals: number[] = []
  const shades: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  for (let strand = 0; strand < strands; strand++) {
    if (random() > every) continue
    let line = strandLine(hair, strand, rows, place)
    if (hair.curly) line = curl(line, place.centre, 0.004 * place.scale, 0.02 + 0.01 * random(), random() * 6)
    const width = (hair.long ? 0.0105 : 0.0075) * place.scale * (0.75 + 0.5 * random())
    // Stubble and fringes in cards as wide as a mane's would look cut with scissors.
    let length = 0
    for (let k = 1; k < rows; k++) length += Math.hypot(...add(line[k]!, line[k - 1]!, -1))
    const slim = Math.min(0.45 + length / (0.05 * place.scale), 1)
    const twist = (random() - 0.5) * 0.9
    const own = 0.86 + 0.28 * random()
    const column = Math.floor(random() * hairColumns)
    const base = positions.length / 3
    const layer = hair.layers[strand]!
    line.forEach((p, k) => {
      const t = k / (rows - 1)
      const along = unit(add(line[Math.min(k + 1, rows - 1)]!, line[Math.max(k - 1, 0)]!, -1))
      const n = outwards(place.centre, p)
      const flat = unit(cross(along, n))
      const across = unit(add(flat, n, twist))
      const normal = unit(add(add(n, along, -dot(n, along)), flat, 1.2 * (own - 1)))
      const wide = width * slim * (0.6 + 0.4 * Math.min(t * 4, 1)) * (1 - 0.35 * t)
      const buried = 0.5 + 0.5 * layer * Math.min(t * 3 + 0.35, 1)
      for (const side of [0, 1]) {
        positions.push(...add(p, across, (side - 0.5) * wide))
        normals.push(...normal)
        shades.push(1.2 * shadeAt(hair, strand, t) * buried * own)
        uvs.push((column + side) / hairColumns, t)
      }
      if (k === 0) return
      const at = base + k * 2
      indices.push(at - 2, at - 1, at, at - 1, at + 1, at)
    })
  }
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    shades: Float32Array.from(shades),
    uvs: Float32Array.from(uvs),
    indices: Uint32Array.from(indices),
  }
}
