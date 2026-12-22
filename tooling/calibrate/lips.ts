// The calibration faces have their mouths shut, so what MediaPipe finds along the lower lip's inner edge lands on the
// upper lip as often as not. An open mouth needs each edge on its own lip.
import type { AnnyModel } from "../../src/model/anny.ts"
import { targetVectors } from "../../src/model/regions.ts"

const upperInner = [191, 80, 81, 82, 13, 312, 311, 310, 415]
const lowerInner = [95, 88, 178, 87, 14, 317, 402, 318, 324]
/** Metres the full jaw drop takes a vertex down, beyond which it belongs to the lower lip. */
const lowerDrop = 0.0145
const nearest = 4

export type LandmarkWeights = Map<number, number>

/** Drops what a ray through the closed lips, or past the cheek, hit far from where most rays land. */
export function dropStrays(weights: LandmarkWeights, vertices: Float32Array, limit = 0.015): LandmarkWeights {
  const found = [...weights]
  const apart = (a: number, b: number) =>
    Math.hypot(...[0, 1, 2].map((axis) => vertices[a * 3 + axis]! - vertices[b * 3 + axis]!))
  let best: LandmarkWeights = new Map()
  let heaviest = 0
  for (const [middle] of found) {
    const group = found.filter(([v]) => apart(v, middle) < limit)
    const total = group.reduce((sum, [, weight]) => sum + weight, 0)
    if (total > heaviest) [best, heaviest] = [new Map(group), total]
  }
  return best
}

/** `skin` tells the head's outer surface from the teeth, tongue and eyes; `vertices` have the mouth shut. */
export function separateLips(
  model: AnnyModel,
  maps: LandmarkWeights[],
  vertices: Float32Array,
  skin: (vertex: number) => boolean,
): void {
  const jaw = targetVectors(model, "jawOpen")
  const lower = (v: number) => jaw[v * 3 + 1]! < -lowerDrop
  for (const [landmarks, own] of [
    [upperInner, (v: number) => !lower(v)],
    [lowerInner, lower],
  ] as const)
    for (const landmark of landmarks) {
      const found = [...maps[landmark]!]
      const total = found.reduce((sum, [, weight]) => sum + weight, 0)
      if (total === 0) continue
      const at = [0, 1, 2].map((axis) => found.reduce((sum, [v, w]) => sum + (w / total) * vertices[v * 3 + axis]!, 0))
      const distance = (v: number) => Math.hypot(...at.map((value, axis) => vertices[v * 3 + axis]! - value))
      const close = Array.from({ length: model.vertexCount }, (_, v) => v)
        .filter((v) => skin(v) && own(v) && distance(v) < 0.012)
        .map((v) => [v, distance(v)] as const)
        .toSorted((a, b) => a[1] - b[1])
        .slice(0, nearest)
      maps[landmark] = new Map(close.map(([v, away]) => [v, total / (away + 5e-4)]))
    }
}
