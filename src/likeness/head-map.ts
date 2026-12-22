// The head's texture layout: angle from the face's axis as the radius, one seamless disc whose only bad spot is at the
// back of the head. The corners outside the disc hold a white patch for everything coloured per vertex, and the collar.
import type { V3 } from "./vec.ts"

export const textureSize = 1024
/** Texture coordinates have their origin at the top left, as in glTF. */
export const whitePatch = [0.03, 0.03] as const
/** A strip across the collar's edge, `reach` metres each way: skin at the top, cloth at the bottom. */
export const collarStrip = { left: 0.95, right: 0.99, top: 0.01, bottom: 0.26, reach: 0.08 } as const
/** Around the back of the head a triangle's corners land on opposite rims: drawn, it would cover the whole face. */
export const widestEdge = 0.12

export const headCentre = (eyeMid: V3, eyeDistance: number): V3 => [
  0,
  eyeMid[1] - 0.35 * eyeDistance,
  eyeMid[2] - 1.15 * eyeDistance,
]

export function headUv(centre: V3, x: number, y: number, z: number): [number, number] {
  const [dx, dy, dz] = [x - centre[0], y - centre[1], z - centre[2]]
  const side = Math.hypot(dx, dy)
  const radius = Math.atan2(side, dz) / Math.PI / 2
  return side < 1e-9 ? [0.5, 0.5] : [0.5 + (dx / side) * radius, 0.5 - (dy / side) * radius]
}

/** How long a triangle's longest side is in the texture. */
export function uvSpan(uv: ArrayLike<number>, a: number, b: number, c: number): number {
  const edge = (p: number, q: number) => Math.hypot(uv[p * 2]! - uv[q * 2]!, uv[p * 2 + 1]! - uv[q * 2 + 1]!)
  return Math.max(edge(a, b), edge(b, c), edge(c, a))
}

type Point = readonly [number, number]

/** Visits every pixel of a triangle with its barycentric weights. */
export function rasterTriangle(
  [ax, ay]: Point,
  [bx, by]: Point,
  [cx, cy]: Point,
  width: number,
  height: number,
  visit: (pixel: number, a: number, b: number, c: number) => void,
): void {
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
  if (Math.abs(area) < 1e-9) return
  const x1 = Math.min(Math.ceil(Math.max(ax, bx, cx)), width - 1)
  const y1 = Math.min(Math.ceil(Math.max(ay, by, cy)), height - 1)
  for (let y = Math.max(Math.floor(Math.min(ay, by, cy)), 0); y <= y1; y++)
    for (let x = Math.max(Math.floor(Math.min(ax, bx, cx)), 0); x <= x1; x++) {
      const v = ((x + 0.5 - ax) * (cy - ay) - (y + 0.5 - ay) * (cx - ax)) / area
      const w = ((bx - ax) * (y + 0.5 - ay) - (by - ay) * (x + 0.5 - ax)) / area
      if (v >= -0.001 && w >= -0.001 && v + w <= 1.001) visit(y * width + x, 1 - v - w, v, w)
    }
}
