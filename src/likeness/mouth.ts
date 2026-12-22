// How far the mouth is open: MediaPipe scores it, but the lips' own landmarks measure it.
import type { FaceLandmarkMap, Similarity } from "../scan/fit-face.ts"

const upperLip = [82, 13, 312]
const lowerLip = [87, 14, 317]
/** Metres MediaPipe leaves between the lips of a shut mouth. */
const shut = 0.0006

const steps = 50

/** The jaw's weight that opens the lips as far as the photo does. `drop` is what the full weight adds to `closed`. */
export function measureJaw(
  closed: Float32Array,
  drop: Float32Array,
  map: FaceLandmarkMap,
  photo: { landmarks: ArrayLike<number>; width: number; height: number },
  pose: Similarity,
): number {
  const between = (positions: Float32Array) => {
    const along = (axis: number, landmarks: number[]) =>
      landmarks.reduce((sum, index) => {
        const { v, w } = map.landmarks[index]!
        return sum + v.reduce((part, vertex, k) => part + w[k]! * positions[vertex * 3 + axis]!, 0)
      }, 0) / landmarks.length
    const gap = [0, 1, 2].map((axis) => along(axis, upperLip) - along(axis, lowerLip))
    const r = pose.rotation
    return [0, 3].map((row) => r[row]! * gap[0]! + r[row + 1]! * gap[1]! + r[row + 2]! * gap[2]!) as [number, number]
  }
  const mean = (landmarks: number[], axis: number) =>
    landmarks.reduce((sum, index) => sum + photo.landmarks[index * 3 + axis]!, 0) / landmarks.length
  const seen =
    Math.hypot(
      (mean(upperLip, 0) - mean(lowerLip, 0)) * photo.width,
      (mean(upperLip, 1) - mean(lowerLip, 1)) * photo.height,
    ) / pose.scale
  const [start, more] = [between(closed), between(drop)]
  const open = Math.max(seen - shut, 0) + Math.hypot(...start)
  let best = 0
  let nearest = Number.POSITIVE_INFINITY
  for (let step = 0; step <= steps; step++) {
    const jaw = step / steps
    const miss = Math.abs(Math.hypot(start[0] + more[0] * jaw, start[1] + more[1] * jaw) - open)
    if (miss < nearest) [nearest, best] = [miss, jaw]
  }
  return best
}
