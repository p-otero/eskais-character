// Fills what a photo doesn't show, and separates a skin's own colour from the light on it.

export const harmonics = (x: number, y: number, z: number) => [
  1,
  x,
  y,
  z,
  x * y,
  x * z,
  y * z,
  x * x - y * y,
  3 * z * z - 1,
]

/** Light per direction (second-order harmonics), fitted to the skin and robust to brows, lips and beard. */
export function fitLight(normals: Float32Array, brightness: Float32Array, weights: Float32Array): Float64Array {
  const n = 9
  let c = new Float64Array(n)
  for (let pass = 0; pass < 6; pass++) {
    const a = new Float64Array(n * n)
    const b = new Float64Array(n)
    for (let i = 0; i < weights.length; i += 7) {
      if (weights[i]! < 0.5) continue
      const y = harmonics(normals[i * 3]!, normals[i * 3 + 1]!, normals[i * 3 + 2]!)
      const value = brightness[i]!
      const guess = y.reduce((sum, yk, k) => sum + yk * c[k]!, 0)
      const off = pass === 0 ? 0 : (value - guess) / (0.12 * Math.max(guess, 0.01))
      const w = 1 / (1 + off * off)
      for (let r = 0; r < n; r++) {
        b[r]! += w * y[r]! * value
        for (let k = 0; k < n; k++) a[r * n + k]! += w * y[r]! * y[k]!
      }
    }
    const trace = a[0]! + 1e-9
    for (let k = 1; k < n; k++) a[k * n + k]! += trace * (k < 4 ? 0.002 : 0.01)
    for (let k = 0; k < n; k++)
      for (let r = k + 1; r < n; r++) {
        const f = a[r * n + k]! / a[k * n + k]!
        for (let j = k; j < n; j++) a[r * n + j]! -= f * a[k * n + j]!
        b[r]! -= f * b[k]!
      }
    c = new Float64Array(n)
    for (let k = n - 1; k >= 0; k--) {
      let sum = b[k]!
      for (let j = k + 1; j < n; j++) sum -= a[k * n + j]! * c[j]!
      c[k] = sum / a[k * n + k]!
    }
  }
  return c
}

/** Fills where the weight is low from ever coarser averages of what is known. */
export function fill(color: Float32Array, weight: Float32Array, size: number): Float32Array {
  if (size <= 2) {
    const total = [0, 0, 0, 1e-9]
    for (let i = 0; i < weight.length; i++) {
      for (let k = 0; k < 3; k++) total[k]! += color[i * 3 + k]! * weight[i]!
      total[3]! += weight[i]!
    }
    return Float32Array.from(color, (_, i) => total[i % 3]! / total[3]!)
  }
  const half = size / 2
  const small = new Float32Array(half * half * 3)
  const smallWeight = new Float32Array(half * half)
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const to = (y >> 1) * half + (x >> 1)
      const w = weight[y * size + x]!
      smallWeight[to]! += w
      for (let k = 0; k < 3; k++) small[to * 3 + k]! += color[(y * size + x) * 3 + k]! * w
    }
  for (let i = 0; i < half * half; i++) {
    const w = smallWeight[i]!
    for (let k = 0; k < 3; k++) small[i * 3 + k] = w > 0 ? small[i * 3 + k]! / w : 0
    smallWeight[i] = Math.min(w, 1)
  }
  const below = fill(small, smallWeight, half)
  const out = new Float32Array(color.length)
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = y * size + x
      const w = Math.min(weight[i]!, 1)
      const [fx, fy] = [Math.max((x - 0.5) / 2, 0), Math.max((y - 0.5) / 2, 0)]
      const [x0, y0] = [Math.floor(fx), Math.floor(fy)]
      const [x1, y1] = [Math.min(x0 + 1, half - 1), Math.min(y0 + 1, half - 1)]
      const [tx, ty] = [fx - x0, fy - y0]
      for (let k = 0; k < 3; k++) {
        const at = (px: number, py: number) => below[(py * half + px) * 3 + k]!
        const soft =
          (at(x0, y0) * (1 - tx) + at(x1, y0) * tx) * (1 - ty) + (at(x0, y1) * (1 - tx) + at(x1, y1) * tx) * ty
        out[i * 3 + k] = color[i * 3 + k]! * w + soft * (1 - w)
      }
    }
  return out
}
