// A beard that reaches past the chin, as strands. Shorter ones stay in the skin, where the photo already shows them.
import type { RgbaImage } from "../scan/colors.ts"
import type { PersonMask } from "../scan/detect.ts"
import type { Similarity } from "../scan/fit-face.ts"
import { guidePoints, type Guides } from "./grow.ts"
import { readPhotoHair, type PhotoHair } from "./photo-hair.ts"
import { add, clamp, cross, dot, luminance, randomizer, smoothstep, unit, type V3 } from "./vec.ts"

const step = 0.004
const strandCount = 2000
const longest = 0.2
/** Metres past the chin from which a beard has a shape of its own; the skin's texture shows shorter ones better. */
const shortest = 0.022

export interface BeardInput {
  /** The head as it was in the photo. */
  positions: Float32Array
  /** Triangles of the head, without eyes and mouth. */
  head: ArrayLike<number>
  /** 1 where a beard grows, per vertex. */
  chin: Float32Array
  eyeMid: V3
  eyeDistance: number
  /** The chin in the photo, in pixels. */
  chinAt: readonly [number, number]
  image: RgbaImage
  mask: PersonMask
  pose: Similarity
  /** The beard's own colour in the photo, linear. */
  color: readonly number[]
}

/** How much neighbouring pixels differ in log luminance: strands do, skin hardly does. */
function roughness({ width, color }: PhotoHair, pixel: number): number {
  const light = (at: number) => Math.log(luminance(color.subarray(at * 3, at * 3 + 3)) + 0.004)
  const values: number[] = []
  for (let y = -3; y <= 3; y++)
    for (let x = -3; x <= 3; x++) {
      const at = pixel + y * width + x
      if (at < width || (at + width + 1) * 3 > color.length) continue
      const around = light(at - 1) + light(at + 1) + light(at - width) + light(at + width)
      values.push(Math.abs(light(at) - around / 4))
    }
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0
}

export type Beard = Pick<Guides, "points" | "shades" | "layers">

export function growBeard(input: BeardInput): Beard | null {
  const { positions, head, chin, eyeMid, eyeDistance: d, image, mask, pose } = input
  const photo = readPhotoHair(image, mask, (pose.scale * d) / 60)
  const r = pose.rotation
  const vertex = (v: number): V3 => [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!]
  const pixelOf = (p: V3) => {
    const x = Math.round((pose.scale * dot([r[0], r[1], r[2]], p) + pose.translation[0]) * photo.ratio)
    const y = Math.round(-(pose.scale * dot([r[3], r[4], r[5]], p) + pose.translation[1]) * photo.ratio)
    return x < 0 || y < 0 || x >= photo.width || y >= photo.height ? -1 : y * photo.width + x
  }

  const areas: number[] = []
  let total = 0
  let lowest = Number.POSITIVE_INFINITY
  let tip: V3 = [0, 0, 0]
  for (let t = 0; t < head.length; t += 3) {
    const ids = [head[t]!, head[t + 1]!, head[t + 2]!] as const
    if (ids.every((v) => chin[v]! > 0)) {
      const [a, b, c] = [vertex(ids[0]), vertex(ids[1]), vertex(ids[2])]
      total += Math.hypot(...cross(add(b, a, -1), add(c, a, -1))) / 2
      if (Math.abs(a[0]) < 0.25 * d && a[1] < lowest) {
        lowest = a[1]
        tip = a
      }
    }
    areas.push(total)
  }
  if (total === 0) return null

  /** How far below a point the photo still shows beard. */
  const drop = (pixelAt: (below: number) => number): number => {
    let reached = 0
    for (let s = 0; s < longest; s += step) {
      const pixel = pixelAt(s)
      if (pixel < 0) break
      if (photo.cover[pixel]! > 0.5) reached = s
      else if (s > reached + 0.02) break
    }
    return reached
  }
  // From the photo's own chin: with the mouth wide open it is lower than the fitted head's.
  const [chinX, chinY] = [input.chinAt[0] * photo.ratio, input.chinAt[1] * photo.ratio]
  const zoom = pose.scale * photo.ratio
  const underChin = (aside: number, below: number) => {
    const x = Math.round(chinX + zoom * (r[0] * aside - r[1] * below))
    const y = Math.round(chinY - zoom * (r[3] * aside - r[4] * below))
    return x < 0 || y < 0 || x >= photo.width || y >= photo.height ? -1 : y * photo.width + x
  }
  const columns = [-0.3, -0.15, 0, 0.15, 0.3].map((x) => x * d)
  const middle = columns.map((x) => drop((s) => underChin(x, s))).toSorted((a, b) => a - b)[2]!
  if (middle < shortest) return null
  // A neck in the chin's shadow can pass for a beard, but it is smooth. The longer it is, the less there is to doubt.
  const places = columns.map((x) => underChin(x, middle * 0.4))
  const detail = places.map((pixel) => roughness(photo, pixel)).toSorted((a, b) => a - b)[2]!
  if (detail < (middle > 0.03 ? 0.025 : 0.04)) return null

  const random = randomizer(13)
  // A short one lets the chin through.
  const density = clamp(middle / 0.045, 0.5, 1)
  const mean = Math.max(luminance(input.color), 1e-4)
  const mouth = eyeMid[1] - 1.15 * d
  const points: number[] = []
  const shades: number[] = []
  const layers: number[] = []
  for (let g = 0; g < strandCount; g++) {
    const pick = ((g + random()) / strandCount) * total
    let low = 0
    let high = areas.length - 1
    while (low < high) {
      const half = (low + high) >> 1
      if (areas[half]! < pick) low = half + 1
      else high = half
    }
    const [a, b, c] = [vertex(head[low * 3]!), vertex(head[low * 3 + 1]!), vertex(head[low * 3 + 2]!)]
    let [u, v] = [random(), random()]
    if (u + v > 1) [u, v] = [1 - u, 1 - v]
    const root = add(add(a, add(b, a, -1), u), add(c, a, -1), v)
    const out = unit(cross(add(b, a, -1), add(c, a, -1)))
    const upper = root[1] > mouth
    // On the cheeks the photo says where it grows; around the chin its mask takes short hair for skin.
    const facing = dot(out, [r[6], r[7], r[8]])
    const rootPixel = pixelOf(root)
    const shown = rootPixel >= 0 ? photo.wide[rootPixel]! : 0
    if (upper && facing > 0.35 && random() > smoothstep(0.02, 0.3, shown)) continue
    // The skin's texture carries the beard's upper edge, so strands thin out towards it and leave the mouth clear.
    const height = Math.min((root[1] - mouth) / (0.55 * d), 1)
    const beside = clamp((Math.abs(root[0]) / d - 0.5) / 0.25, 0, 1)
    const below = smoothstep(0, 0.4 * d, mouth - root[1])
    if (random() > density * (upper ? beside * (1 - 0.8 * height) : 0.3 + 0.7 * below)) continue
    // A goatee is no wider than the photo shows it under the chin.
    const hangs = drop((s) => underChin(0.75 * root[0], s))
    if (random() > smoothstep(0, 0.4 * middle, hangs)) continue
    const layer = Math.sqrt(random())
    // Hairs of one beard are about as long as those at the chin, wherever they grow.
    const fall = Math.min(
      upper ? 0.008 + 0.014 * (1 - height) : root[1] - tip[1] + drop((s) => pixelOf([root[0], tip[1] - s, tip[2]])),
      1.3 * middle + 0.004,
    )
    // Strand tips are thin, so the shape ends a little before they do; at the sides it rounds off.
    const reach =
      fall *
      (upper ? 1 : 0.55 + 0.45 * below) *
      (1.15 - 0.3 * random() ** 2) *
      (1 - 0.3 * Math.min(Math.abs(root[0]) / d, 1) ** 2)
    if (reach < step * 2) continue
    const stand = upper ? 0.001 : 0.004 + 0.012 * layer * Math.min(middle / 0.05, 1)
    const aside = -0.22 * (root[0] / d) + (random() - 0.5) * 0.25
    const steps = Math.ceil(reach / step)
    const line: V3[] = []
    for (let k = 0; k <= steps; k++) {
      const s = k * step
      const lift = stand * (1 - Math.exp(-s / 0.012))
      // Clear of the chin on the way down: strands from the cheeks bend around the jaw rather than cut through it.
      const p = add(add(root, out, lift), [aside, -1, 0], s)
      const past = clamp((root[1] - s - tip[1]) / 0.02, 0, 1)
      line.push([p[0], p[1], p[2] + (1 - past) * 0.004 * layer])
    }
    layers.push(layer)
    for (let k = 0; k < guidePoints; k++) {
      const along = (k / (guidePoints - 1)) * steps
      const i = Math.min(Math.floor(along), steps - 1)
      const p = add(line[i]!, add(line[i + 1]!, line[i]!, -1), along - i)
      points.push(...p)
      const pixel = pixelOf(p)
      const at = pixel * 3
      const light = pixel >= 0 && photo.cover[pixel]! > 0.6 ? luminance(photo.color.subarray(at, at + 3)) / mean : 0.8
      shades.push(clamp(light, 0.4, 1.7) ** 0.65)
    }
  }
  return {
    points: Float32Array.from(points),
    shades: Float32Array.from(shades),
    layers: Float32Array.from(layers),
  }
}
