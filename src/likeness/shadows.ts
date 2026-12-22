// Cast shadows and lamp patches, which no smooth light explains. They are wide and skin's own marks are narrow: what a
// median across a couple of centimetres keeps goes, and the wrinkles, freckles and pores around it stay.
import { fill } from "./texture-fill.ts"
import { blur, clamp, luminance, smoothstep, type V3 } from "./vec.ts"

/** Median radius, in cells of the halved texture. */
const reach = 7
const bins = 96
const darkest = -3
const lightest = 1.5
/** How much of a patch's darkness and of its tint goes: cheeks are redder than foreheads in any light. */
const evened = { light: 0.85, tint: 0.6 }

/** Log brightness a narrow mark keeps in full, and the most it can add to that: a wrinkle or a mole, not a lock's shadow. */
const mark = { full: 0.3, more: 0.3 }

const smallestWeight = 0.2

/** How far around the features, in texels, their hair and shade may spill: brows are rarely where the model has them. */
const spill = 7

/** The median of the known values around each cell, with a sliding histogram; cells with none around keep 0. */
function median(values: Float32Array, known: Uint8Array, size: number): Float32Array {
  const out = new Float32Array(values.length)
  const level = Uint8Array.from(values, (value) =>
    clamp(((value - darkest) / (lightest - darkest)) * bins, 0, bins - 1),
  )
  const counts = new Uint16Array(bins)
  for (let y = 0; y < size; y++) {
    counts.fill(0)
    let total = 0
    let below = 0
    let at = 0
    const column = (x: number, by: 1 | -1) => {
      if (x < 0 || x >= size) return
      for (let row = Math.max(y - reach, 0); row <= Math.min(y + reach, size - 1); row++) {
        const i = row * size + x
        if (!known[i]) continue
        counts[level[i]!]! += by
        total += by
        if (level[i]! < at) below += by
      }
    }
    for (let x = 0; x < reach; x++) column(x, 1)
    for (let x = 0; x < size; x++) {
      column(x + reach, 1)
      column(x - reach - 1, -1)
      if (total === 0) continue
      while (below > total / 2) below -= counts[--at]!
      while (below + counts[at]! < total / 2) below += counts[at++]!
      const share = (total / 2 - below) / Math.max(counts[at]!, 1)
      out[y * size + x] = darkest + ((at + share) / bins) * (lightest - darkest)
    }
  }
  return out
}

export interface PatchySkin {
  /** Linear RGB, `size` squared. */
  color: Float32Array
  /** How far each texel is known to be skin. */
  weight: Float32Array
  /** 1 on lips, brows, eyes and beard: they are meant to differ, and only take the light of the skin around them. */
  features: Float32Array
}

/** Evens out the patches in place. Texels too dark to recover lose their weight, for the other half to replace. */
export function liftShadows({ color, weight, features: marked }: PatchySkin, tone: V3, size: number): void {
  const features = blur(marked, size, size, spill).map((near, i) => Math.max(marked[i]!, smoothstep(0.03, 0.25, near)))
  const half = size / 2
  const logs = [0, 1, 2].map(() => new Float32Array(half * half))
  const known = new Uint8Array(half * half)
  for (let y = 0; y < half; y++)
    for (let x = 0; x < half; x++) {
      const corner = (y * size + x) * 2
      let total = 0
      const sum = [0, 0, 0]
      for (const i of [corner, corner + 1, corner + size, corner + size + 1]) {
        const w = weight[i]! * (1 - features[i]!)
        total += w
        for (let k = 0; k < 3; k++) sum[k]! += color[i * 3 + k]! * w
      }
      if (total < smallestWeight * 4) continue
      known[y * half + x] = 1
      for (let k = 0; k < 3; k++) logs[k]![y * half + x] = Math.log((sum[k]! / total + 0.002) / (tone[k]! + 0.002))
    }
  const wide = logs.map((channel) => median(channel, known, half))
  const lift = new Float32Array(half * half * 3)
  for (let i = 0; i < known.length; i++) {
    if (!known[i]) continue
    const mean = (wide[0]![i]! + wide[1]![i]! + wide[2]![i]!) / 3
    for (let k = 0; k < 3; k++) lift[i * 3 + k] = -evened.light * mean - evened.tint * (wide[k]![i]! - mean)
  }
  const everywhere = fill(lift, Float32Array.from(known), half)
  const channels = [0, 1, 2].map((k) =>
    blur(
      Float32Array.from({ length: half * half }, (_, i) => everywhere[i * 3 + k]!),
      half,
      half,
      1,
    ),
  )
  const usual = luminance(tone) + 0.002
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = y * size + x
      if (weight[i]! <= 0) continue
      const [fx, fy] = [clamp((x - 0.5) / 2, 0, half - 1.001), clamp((y - 0.5) / 2, 0, half - 1.001)]
      const [x0, y0] = [Math.floor(fx), Math.floor(fy)]
      const [tx, ty] = [fx - x0, fy - y0]
      const cell = y0 * half + x0
      let brighter = 0
      for (let k = 0; k < 3; k++) {
        const map = channels[k]!
        const value =
          (map[cell]! * (1 - tx) + map[cell + 1]! * tx) * (1 - ty) +
          (map[cell + half]! * (1 - tx) + map[cell + half + 1]! * tx) * ty
        color[i * 3 + k]! *= Math.exp(value)
        brighter += value / 3
      }
      const off = Math.log((luminance(color.subarray(i * 3, i * 3 + 3)) + 0.002) / usual)
      const over = Math.abs(off) - mark.full
      if (over > 0) {
        const held = mark.full + mark.more * (1 - Math.exp(-over / mark.more))
        const ease = Math.exp((Math.sign(off) * held - off) * (1 - features[i]!))
        for (let k = 0; k < 3; k++) color[i * 3 + k]! *= ease
      }
      weight[i]! *= 1 - 0.95 * smoothstep(0.7, 1.6, brighter)
    }
}
