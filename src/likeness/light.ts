// The photo's exposure and tint. Skin alone can't tell a dark face from a dark room; the whites of the eyes are about as
// bright in everybody, so they are the reference, and real skin colours lie close to one curve, which gives the tint.
import { srgbToLinear, type RgbaImage } from "../scan/colors.ts"
import { inOutline } from "./outlines.ts"
import { luminance, smoothstep } from "./vec.ts"

type Triple = [number, number, number]

/** Linear skin colours from dark to light. */
const skinCurve: Triple[] = [
  [0.075, 0.038, 0.024],
  [0.17, 0.082, 0.05],
  [0.33, 0.165, 0.1],
  [0.5, 0.28, 0.185],
  [0.66, 0.43, 0.32],
  [0.78, 0.57, 0.46],
]

function skinAt(y: number): Triple {
  const levels = skinCurve.map(luminance)
  const at = Math.min(
    Math.max(
      levels.findIndex((level) => level > y),
      1,
    ),
    levels.length - 1,
  )
  const upper = levels[levels.length - 1]!
  const value = Math.min(Math.max(y, levels[0]!), upper)
  const t = value === upper ? 1 : (value - levels[at - 1]!) / (levels[at]! - levels[at - 1]!)
  return [0, 1, 2].map((k) => skinCurve[at - 1]![k]! * (1 - t) + skinCurve[at]![k]! * t) as Triple
}

const eyes = [
  {
    ring: [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246],
    iris: [468, 469, 470, 471, 472],
    under: [118, 119, 100, 101],
  },
  {
    ring: [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466],
    iris: [473, 474, 475, 476, 477],
    under: [347, 348, 329, 330],
  },
]

export interface EyeWhite {
  /** Skin under the eye over the white's luminance, per eye. */
  ratio: number
  white: number
  pixels: number
  open: number
}

export function eyeWhites(
  image: RgbaImage,
  landmarks: ArrayLike<number>,
  covered: (x: number, y: number) => boolean,
): EyeWhite[] {
  const at = (index: number) => [landmarks[index * 3]! * image.width, landmarks[index * 3 + 1]! * image.height] as const
  const read = (x: number, y: number) => {
    const offset = (Math.round(y) * image.width + Math.round(x)) * 4
    return [0, 1, 2].map((k) => srgbToLinear(image.data[offset + k] ?? 0))
  }
  return eyes.map(({ ring, iris, under }) => {
    const outline = ring.map(at)
    const centre = at(iris[0]!)
    const radius =
      iris.slice(1).reduce((sum, index) => sum + Math.hypot(at(index)[0] - centre[0], at(index)[1] - centre[1]), 0) / 4
    const width = Math.hypot(outline[0]![0] - outline[8]![0], outline[0]![1] - outline[8]![1])
    const open = Math.hypot(outline[4]![0] - outline[12]![0], outline[4]![1] - outline[12]![1]) / Math.max(width, 1)
    const xs = outline.map(([x]) => x)
    const ys = outline.map(([, y]) => y)
    const whites: number[] = []
    for (let y = Math.min(...ys); y < Math.max(...ys); y += 0.5)
      for (let x = Math.min(...xs); x < Math.max(...xs); x += 0.5)
        if (inOutline(outline, x, y) && Math.hypot(x - centre[0], y - centre[1]) > radius * 1.15 && !covered(x, y))
          whites.push(luminance(read(x, y)))
    // Nothing in an eye is as bright as a lamp's reflection in a pair of glasses.
    const glare = whites.filter((value) => value > 0.82).length / Math.max(whites.length, 1)
    whites.sort((a, b) => a - b)
    const skins = under
      .flatMap((index) => {
        const [x, y] = at(index)
        return [-2, 0, 2].flatMap((dx) =>
          [-2, 0, 2].filter((dy) => !covered(x + dx, y + dy)).map((dy) => luminance(read(x + dx, y + dy))),
        )
      })
      .toSorted((a, b) => a - b)
    const white = whites[Math.floor(whites.length * 0.75)] ?? 0
    return {
      ratio: (skins[skins.length >> 1] ?? 0) / Math.max(white, 1e-4),
      white,
      pixels: skins.length && glare < 0.15 ? whites.length / 4 : 0,
      open,
    }
  })
}

/** Skin luminance from its ratio to the eye's white. The lids shade a white more in the light that suits pale skin. */
const shadedLevel = (ratio: number) => Math.min(0.19 * ratio ** 1.25, 0.46)
/** What a white reflects in full light, without the lids' shade. */
const sclera = 0.62

/** A white far brighter than the skin and close to clipping is not shaded: it is lit like the skin beside it. */
function levelOf({ ratio, white }: EyeWhite): number {
  const lit = smoothstep(0.55, 0.75, white) * (1 - smoothstep(0.7, 1, ratio))
  return shadedLevel(ratio) * (1 - lit) + Math.min(sclera * ratio, 0.46) * lit
}
/** Median skin across people. */
const usual = 0.27

export interface PhotoLight {
  /** Per channel, linear: multiply what the photo shows by it to get the colour of the thing itself. */
  gain: Triple
  level: number
  whites: EyeWhite[]
}

/** `tone` is the skin's linear colour in the photo. */
export function photoLight(
  image: RgbaImage,
  landmarks: ArrayLike<number>,
  tone: Triple,
  covered: (x: number, y: number) => boolean,
): PhotoLight {
  const whites = eyeWhites(image, landmarks, covered)
  // Failing the eyes, the rest of the photo: a face much darker than its surroundings is more likely dark than unlit.
  let scene = 0
  let pixels = 0
  for (let at = 0; at < image.data.length; at += 4 * 97) {
    scene += srgbToLinear((image.data[at]! + 2 * image.data[at + 1]! + image.data[at + 2]!) / 4)
    pixels++
  }
  const guess = usual * Math.min(Math.max(luminance(tone) / (scene / pixels) / 0.8, 0.08), 1.4) ** 0.4
  // White clips at 1, so skin the photo shows bright is not dark skin.
  let sum = Math.log(Math.max(guess, 0.7 * Math.min(luminance(tone), 0.6))) * 0.35
  let total = 0.35
  for (const eye of whites) {
    const { ratio, pixels: seen, open } = eye
    // Skin several times brighter than the white beside it means the eye itself is in shadow.
    const trust = 1 - 0.9 * Math.min(Math.max((ratio - 1.9) / 1, 0), 1)
    const weight = Math.min(seen / 40, 1) * Math.min(Math.max((open - 0.12) / 0.12, 0), 1) * trust
    if (weight <= 0) continue
    sum += weight * Math.log(Math.max(levelOf(eye), 0.05))
    total += weight
  }
  const seen = luminance(tone)
  // Neither eyes nor surroundings are sure, and a character is compared with its photo: how bright the skin looks
  // there counts too.
  const level = Math.exp(
    (0.5 * sum) / total + 0.35 * Math.log(Math.min(Math.max(seen, 0.09), 0.5)) + 0.15 * Math.log(usual),
  )
  const curve = skinAt(level)
  // People are ruddier or paler than the curve, by a little; a lot is the lamp's tint.
  const off = Math.hypot(...curve.map((c, k) => Math.log(tone[k]! / seen / (c / luminance(curve)))))
  const kept = 0.18 + 0.3 * Math.exp(-((off / 0.35) ** 2))
  const target = curve.map((c, k) => c * (tone[k]! / seen / (c / luminance(curve))) ** kept)
  const scale = level / luminance(target)
  return { gain: target.map((c, k) => (c * scale) / Math.max(tone[k]!, 1e-4)) as Triple, level, whites }
}
