// Small vector and grid maths shared by the likeness code.

export type V3 = [number, number, number]

export const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]
export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const unit = (a: V3): V3 => {
  const length = Math.hypot(...a) || 1
  return [a[0] / length, a[1] / length, a[2] / length]
}
export const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
export const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high)

export const luminance = (c: ArrayLike<number>) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!

export const smoothstep = (low: number, high: number, value: number) => {
  const t = clamp((value - low) / (high - low), 0, 1)
  return t * t * (3 - 2 * t)
}

/** Repeatable noise: the same photo always gives the same character. */
export function randomizer(seed: number) {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Two box passes per axis: close to a Gaussian, at a cost that doesn't grow with the radius. */
export function blur(data: Float32Array, width: number, height: number, radius: number): Float32Array {
  let from = data
  for (let pass = 0; pass < 4; pass++) {
    const across = pass % 2 === 0
    const [lines, length, stride, next] = across ? [height, width, 1, width] : [width, height, width, 1]
    const out = new Float32Array(from.length)
    const share = 1 / (radius * 2 + 1)
    const last = length - 1
    for (let line = 0; line < lines; line++) {
      const start = line * next
      let sum = 0
      for (let k = -radius; k <= radius; k++) sum += from[start + clamp(k, 0, last) * stride]!
      for (let k = 0; k < length; k++) {
        out[start + k * stride] = sum * share
        const [enter, leave] = [k + radius + 1, k - radius]
        sum += from[start + (enter > last ? last : enter) * stride]! - from[start + (leave < 0 ? 0 : leave) * stride]!
      }
    }
    from = out
  }
  return from
}
