// Free-form face shape: what the face modifiers can't reach, moved by a smooth displacement field that carries the
// mesh's landmarks onto the photo's.
import type { FaceLandmarkMap, Similarity } from "../scan/fit-face.ts"

export type Field = (x: number, y: number, z: number) => [number, number, number]

/** MediaPipe's depth is a guess, so it only nudges; x and y are what the photo shows. */
const depthTrust = 0.35
/** Metres² of smoothing on the diagonal: landmark noise is about a millimetre. */
const smoothing = 0.004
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

/** `vertices` are the fitted face with the photo's expression; `anchors` are points that must not move. */
export function landmarkField(
  vertices: Float32Array,
  map: FaceLandmarkMap,
  photo: { landmarks: ArrayLike<number>; width: number; height: number },
  pose: Similarity,
  anchors: number[][],
): { field: Field; rmsMm: number } {
  const points: number[][] = []
  const moves: number[][] = []
  const r = pose.rotation
  let square = 0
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
    const d = [seen[0]! - camera[0]!, seen[1]! - camera[1]!, (seen[2]! - camera[2]!) * depthTrust]
    points.push(p)
    moves.push([0, 1, 2].map((axis) => (r[axis]! * d[0]! + r[3 + axis]! * d[1]! + r[6 + axis]! * d[2]!) / pose.scale))
    square += (d[0]! ** 2 + d[1]! ** 2) / pose.scale ** 2
  })
  const landmarks = points.length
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
    a[i * n + i]! += i < landmarks ? smoothing : 0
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
  return { field, rmsMm: Math.sqrt(square / landmarks) * 1000 }
}
