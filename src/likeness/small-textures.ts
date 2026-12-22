// The eyes' and the hair cards' textures, drawn from numbers.
import { linearToSrgb } from "../scan/colors.ts"
import type { Pixels } from "./codec.ts"
import { clamp, randomizer, smoothstep, type V3 } from "./vec.ts"

/** The front of an eyeball seen along its axis. `iris` is linear RGB, `share` the iris' radius over the eyeball's. */
export function eyeTexture(iris: V3, share: number): Pixels {
  const size = 512
  const data = new Uint8ClampedArray(size * size * 4)
  const random = randomizer(3)
  const spokes = Float32Array.from({ length: 180 }, () => random())
  const pupil = 0.36
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const [px, py] = [((x + 0.5) / size) * 2 - 1, ((y + 0.5) / size) * 2 - 1]
      const r = Math.hypot(px, py)
      const t = r / share
      const redder = smoothstep(share, 1, r)
      let color: V3 = [0.42 - 0.16 * redder, 0.38 - 0.23 * redder, 0.355 - 0.25 * redder]
      if (t < 1.12) {
        const at = ((Math.atan2(py, px) / Math.PI / 2 + 1) % 1) * spokes.length
        const spoke = spokes[Math.floor(at) % spokes.length]!
        // Lighter around the pupil, under a dark rim.
        const glow = 1.5 - 0.6 * smoothstep(0.4, 0.8, t)
        const rim = 1 - 0.6 * smoothstep(0.78, 0.95, t)
        const own = iris.map((value) => clamp(value * glow * rim * (0.7 + 0.6 * spoke), 0, 1)) as V3
        const cover = 1 - smoothstep(0.9, 1.12, t)
        color = color.map((value, k) => value * (1 - cover) + own[k]! * cover) as V3
        const black = 1 - smoothstep(pupil - 0.04, pupil + 0.04, t)
        color = color.map((value) => value * (1 - black) + 0.004 * black) as V3
      }
      // The upper lid's shadow.
      const lid = 0.75 * (1 - smoothstep(-0.6, 0.12, py)) + 0.25 * smoothstep(0.25, 0.6, py)
      color = color.map((value, k) => value * (1 - lid * [0.85, 0.95, 1][k]!)) as V3
      data.set([...color.map(linearToSrgb), 255], (y * size + x) * 4)
    }
  return { width: size, height: size, data }
}

/** Skin has a sheen that cloth, sharing its material, lacks. Roughness is the green channel, as in glTF. */
export function sheenTexture(): Pixels {
  const size = 64
  const data = new Uint8ClampedArray(size * size * 4)
  for (let i = 0; i < size * size; i++) {
    const radius = Math.hypot(((i % size) + 0.5) / size - 0.5, (Math.floor(i / size) + 0.5) / size - 0.5)
    data.set([255, 255 * (0.55 + 0.4 * smoothstep(0.4, 0.5, radius)), 0, 255], i * 4)
  }
  return { width: size, height: size, data }
}

export const hairColumns = 4

/** Locks of strands side by side, root at the top; each thins out towards its tip. */
export function strandTexture(): Pixels {
  const [width, height] = [512, 512]
  const data = new Uint8ClampedArray(width * height * 4)
  const random = randomizer(11)
  const lane = width / hairColumns
  const strands = Array.from({ length: hairColumns * 30 }, (_, index) => ({
    lane: index % hairColumns,
    x: 0.08 + 0.84 * random(),
    half: (1.1 + 1.5 * random()) / lane,
    start: 0.1 * random() ** 2,
    end: 0.62 + 0.38 * random(),
    shade: 0.62 + 0.38 * random(),
    bend: (random() - 0.5) * 0.16,
    phase: random() * 6,
  }))
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const v = (y + 0.5) / height
      const column = Math.floor(x / lane)
      const u = (x + 0.5) / lane - column
      let alpha = 0
      let shade = 0.7
      for (const strand of strands) {
        if (strand.lane !== column) continue
        const centre = strand.x + strand.bend * Math.sin(v * 4 + strand.phase) * v
        const thin = strand.half * (1 - 0.7 * smoothstep(strand.end - 0.35, strand.end, v))
        const cover =
          v > strand.start && v < strand.end ? 1 - smoothstep(thin * 0.6, thin * 1.4, Math.abs(u - centre)) : 0
        if (cover > alpha) {
          alpha = cover
          shade = strand.shade
        }
      }
      const grey = 255 * shade
      data.set([grey, grey, grey, 255 * alpha], (y * width + x) * 4)
    }
  return { width, height, data }
}
