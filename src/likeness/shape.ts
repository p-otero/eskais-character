// Free-form face shape: what the face modifiers can't reach, moved by a smooth displacement field that carries the
// mesh's landmarks onto the photo's.
import type { FaceLandmarkMap, Similarity } from "../scan/fit-face.ts"
import { smoothstep } from "./vec.ts"

export type Field = (x: number, y: number, z: number) => [number, number, number]

/** MediaPipe's depth is a guess, so it only nudges; x and y are what the photo shows. */
const depthTrust = 0.35
/** Metres² of smoothing on the diagonal: landmark noise is about a millimetre. */
const smoothing = 0.004
/** A lip is a few millimetres tall, and what is off by as much paints teeth on it. */
const lipSmoothing = 0.0008
const lips = new Set([
  61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 146, 91, 181, 84, 17, 314, 405, 321, 375, 78, 191, 80, 81, 82, 13,
  312, 311, 310, 415, 308, 95, 88, 178, 87, 14, 317, 402, 318, 324,
])
const irisStart = 468

function solve(a: Float64Array, b: Float64Array, n: number, columns: number): void {
  for (let k = 0; k < n; k++) {
    let pivot = k
    for (let r = k + 1; r < n; r++) if (Math.abs(a[r * n + k]!) > Math.abs(a[pivot * n + k]!)) pivot = r
    if (pivot !== k) {
      for (let c = 0; c < n; c++) [a[k * n + c], a[pivot * n + c]] = [a[pivot * n + c]!, a[k * n + c]!]
      for (let c = 0; c < columns; c++)
        [b[k * columns + c], b[pivot * columns + c]] = [b[pivot * columns + c]!, b[k * columns + c]!]
    }
    for (let r = k + 1; r < n; r++) {
      const f = a[r * n + k]! / a[k * n + k]!
      if (f === 0) continue
      for (let c = k; c < n; c++) a[r * n + c]! -= f * a[k * n + c]!
      for (let c = 0; c < columns; c++) b[r * columns + c]! -= f * b[k * columns + c]!
    }
  }
  for (let k = n - 1; k >= 0; k--)
    for (let c = 0; c < columns; c++) {
      let sum = b[k * columns + c]!
      for (let j = k + 1; j < n; j++) sum -= a[k * n + j]! * b[j * columns + c]!
      b[k * columns + c] = sum / a[k * n + k]!
    }
}

/**
 * Landmarks the photo doesn't face are guesses: they take the move of their twin on the other half, as far as that
 * one is seen better.
 */
function mirrorHidden(points: number[][], moves: number[][], facing: number[]): number[][] {
  return moves.map((own, i) => {
    const seen = smoothstep(0.05, 0.4, facing[i]!)
    if (seen === 1) return own
    const [x, y, z] = points[i]!
    let twin = i
    let nearest = Number.POSITIVE_INFINITY
    points.forEach((q, j) => {
      const distance = Math.hypot(q[0]! + x!, q[1]! - y!, q[2]! - z!)
      if (distance < nearest) [nearest, twin] = [distance, j]
    })
    const trust = Math.max(smoothstep(0.05, 0.4, facing[twin]!) - seen, 0)
    const other = moves[twin]!
    return [-other[0]!, other[1]!, other[2]!].map((value, axis) => own[axis]! * (1 - trust) + value * trust)
  })
}

/** `vertices` are the fitted face with the photo's expression, `normals` theirs; `anchors` are points that must not move. */
export function landmarkField(
  vertices: Float32Array,
  normals: Float32Array,
  map: FaceLandmarkMap,
  photo: { landmarks: ArrayLike<number>; width: number; height: number },
  pose: Similarity,
  anchors: number[][],
): { field: Field; rmsMm: number; pose: Similarity } {
  const points: number[][] = []
  const raw: number[][] = []
  const facing: number[] = []
  const slack: number[] = []
  const r = pose.rotation
  let square = 0
  const turned = smoothstep(0.15, 0.6, Math.abs(r[6]))
  // Seen from the side, a face's width is its depth in the photo.
  const depth = depthTrust * (1 - 0.3 * turned)
  map.landmarks.forEach((entry, index) => {
    if (entry.spreadMm === null || entry.v.length === 0 || index >= irisStart) return
    const p = [0, 1, 2].map((axis) =>
      entry.v.reduce((sum, v, k) => sum + (entry.w[k] ?? 0) * (vertices[v * 3 + axis] ?? 0), 0),
    )
    const camera = [0, 1, 2].map(
      (axis) =>
        pose.scale * (r[axis * 3]! * p[0]! + r[axis * 3 + 1]! * p[1]! + r[axis * 3 + 2]! * p[2]!) +
        pose.translation[axis]!,
    )
    const seen = [
      photo.landmarks[index * 3]! * photo.width,
      -photo.landmarks[index * 3 + 1]! * photo.height,
      -photo.landmarks[index * 3 + 2]! * photo.width,
    ]
    const d = [seen[0]! - camera[0]!, seen[1]! - camera[1]!, (seen[2]! - camera[2]!) * depth]
    points.push(p)
    slack.push(lips.has(index) ? lipSmoothing : smoothing)
    raw.push([0, 1, 2].map((axis) => (r[axis]! * d[0]! + r[3 + axis]! * d[1]! + r[6 + axis]! * d[2]!) / pose.scale))
    const n = [0, 1, 2].map((axis) =>
      entry.v.reduce((sum, v, k) => sum + (entry.w[k] ?? 0) * (normals[v * 3 + axis] ?? 0), 0),
    )
    facing.push((r[6] * n[0]! + r[7] * n[1]! + r[8] * n[2]!) / (Math.hypot(...n) || 1))
    square += (d[0]! ** 2 + d[1]! ** 2) / pose.scale ** 2
  })
  const landmarks = points.length
  // A head is the same on both sides: the pose, not the face, takes up what shifts its middle sideways.
  const middle = raw.filter((_, i) => Math.abs(points[i]![0]!) < 0.004).map((move) => move[0]!)
  const shift = middle.toSorted((p, q) => p - q)[middle.length >> 1] ?? 0
  for (const move of raw) move[0]! -= shift
  const centred: Similarity = {
    ...pose,
    translation: [0, 1, 2].map(
      (axis) => pose.translation[axis]! + pose.scale * r[axis * 3]! * shift,
    ) as Similarity["translation"],
  }
  const moves = mirrorHidden(points, raw, facing)
  // The width left over in a turned head is the pose's error more often than the face's.
  const sides = points.flatMap((p, i) => (Math.abs(p[0]!) > 0.045 ? [moves[i]![0]! / p[0]!] : []))
  const widening = 0.8 * turned * (sides.toSorted((p, q) => p - q)[sides.length >> 1] ?? 0)
  for (const [i, move] of moves.entries()) moves[i] = [move[0]! - widening * points[i]![0]!, move[1]!, move[2]!]
  for (const anchor of anchors) {
    points.push(anchor)
    moves.push([0, 0, 0])
  }
  // Linear radial basis (the smoothest interpolant in 3D) plus a constant.
  const n = points.length + 1
  const a = new Float64Array(n * n)
  const b = new Float64Array(n * 3)
  points.forEach((p, i) => {
    points.forEach((q, j) => {
      a[i * n + j] = -Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!)
    })
    a[i * n + i]! += slack[i] ?? 0
    a[i * n + n - 1] = 1
    a[(n - 1) * n + i] = 1
    b.set(moves[i]!, i * 3)
  })
  solve(a, b, n, 3)
  const field: Field = (x, y, z) => {
    const out: [number, number, number] = [b[(n - 1) * 3]!, b[(n - 1) * 3 + 1]!, b[(n - 1) * 3 + 2]!]
    points.forEach((p, i) => {
      const phi = -Math.hypot(p[0]! - x, p[1]! - y, p[2]! - z)
      out[0] += phi * b[i * 3]!
      out[1] += phi * b[i * 3 + 1]!
      out[2] += phi * b[i * 3 + 2]!
    })
    return out
  }
  return { field, rmsMm: Math.sqrt(square / landmarks) * 1000, pose: centred }
}
