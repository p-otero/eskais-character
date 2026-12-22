// The photo's glasses as geometry: a curved sheet cut out by its texture, stacked for thickness, and two arms.
import type { GlassesShape } from "../likeness/glasses.ts"
import { add, type V3 } from "../likeness/vec.ts"

const columns = 32
const layers = 7
/** Metres between layers. */
const gap = 0.0004

interface Sheet {
  positions: Float32Array
  uvs: Float32Array
  indices: Uint32Array
}

export interface WornGlasses {
  frame: Sheet
  lenses: Sheet
  arms: { positions: Float32Array; indices: Uint32Array }
}

export function wearGlasses(shape: GlassesShape, at: (x: number, y: number, z: number) => V3): WornGlasses {
  const depth = (x: number) => {
    const along = Math.min(Math.abs(x) / shape.halfWidth, 1) * (shape.depth.length - 1)
    const i = Math.min(Math.floor(along), shape.depth.length - 2)
    return shape.depth[i]! + (shape.depth[i + 1]! - shape.depth[i]!) * (along - i)
  }
  const sheet = (offsets: readonly number[]): Sheet => {
    const positions: number[] = []
    const uvs: number[] = []
    const indices: number[] = []
    offsets.forEach((offset) => {
      const base = positions.length / 3
      for (let column = 0; column <= columns; column++) {
        const x = ((column / columns) * 2 - 1) * shape.halfWidth
        for (const row of [0, 1]) {
          const [px, py, pz] = at(x, row === 0 ? shape.top : shape.bottom, depth(x))
          positions.push(px, py, pz - offset)
          uvs.push(column / columns, row)
        }
        if (column === 0) continue
        const next = base + column * 2
        indices.push(next - 2, next - 1, next, next - 1, next + 1, next)
      }
    })
    return { positions: Float32Array.from(positions), uvs: Float32Array.from(uvs), indices: Uint32Array.from(indices) }
  }

  const positions: number[] = []
  const indices: number[] = []
  for (const side of [-1, 1]) {
    const base = positions.length / 3
    for (const end of [shape.arm.from, shape.arm.to]) {
      const middle = at(end[0] * side, end[1], end[2])
      for (const [x, y] of [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ] as const)
        positions.push(...add(middle, [x * 0.0009, y * 0.0019, 0]))
    }
    for (let k = 0; k < 4; k++) {
      const [a, b] = [base + k, base + ((k + 1) % 4)]
      indices.push(a, a + 4, b, b, a + 4, b + 4)
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
    indices.push(base + 4, base + 6, base + 5, base + 4, base + 7, base + 6)
  }
  return {
    frame: sheet(Array.from({ length: layers }, (_, layer) => layer * gap)),
    lenses: sheet([layers * gap * 0.5]),
    arms: { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) },
  }
}
