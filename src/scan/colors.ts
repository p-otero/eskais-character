// Colour sampling from the face photo, around MediaPipe face landmarks. Runs on the worker's in-memory pixels; only the
// resulting colours (and a few hair-coverage numbers) leave this module.

import type { PersonMask } from "./detect.ts"

export interface RgbaImage {
  width: number
  height: number
  data: Uint8ClampedArray | Uint8Array
}

export type Rgb = [number, number, number]

export function srgbToLinear(value: number): number {
  const c = value / 255
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

export function linearToSrgb(value: number): number {
  const v = Math.min(Math.max(value, 0), 1)
  return Math.round((v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055) * 255)
}

function labCurve(t: number): number {
  return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116
}

export function toLab(color: Rgb): Rgb {
  const [r, g, b] = color.map(srgbToLinear) as Rgb
  const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b
  const z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883
  const f = labCurve
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))]
}

/** CIE76 colour difference. */
export function deltaE(a: Rgb, b: Rgb): number {
  const la = toLab(a)
  const lb = toLab(b)
  return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2])
}

export function hex(color: Rgb): `#${string}` {
  return `#${color.map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("")}`
}

type Point = [number, number]

function pixel(image: RgbaImage, x: number, y: number): Rgb | null {
  const px = Math.round(x)
  const py = Math.round(y)
  if (px < 0 || py < 0 || px >= image.width || py >= image.height) return null
  const offset = (py * image.width + px) * 4
  return [image.data[offset] ?? 0, image.data[offset + 1] ?? 0, image.data[offset + 2] ?? 0]
}

function luminance(color: Rgb): number {
  return 0.2126 * srgbToLinear(color[0]) + 0.7152 * srgbToLinear(color[1]) + 0.0722 * srgbToLinear(color[2])
}

/** Per-channel median in linear light of the samples whose luminance falls between the given quantiles. */
export function robustColor(samples: Rgb[], low = 0.2, high = 0.8): Rgb | null {
  if (samples.length === 0) return null
  const sorted = [...samples].toSorted((a, b) => luminance(a) - luminance(b))
  const kept = sorted.slice(
    Math.floor(sorted.length * low),
    Math.max(Math.ceil(sorted.length * high), Math.floor(sorted.length * low) + 1),
  )
  return [0, 1, 2].map((channel) => {
    const values = kept.map((color) => srgbToLinear(color[channel] ?? 0)).toSorted((a, b) => a - b)
    return linearToSrgb(values[values.length >> 1] ?? 0)
  }) as Rgb
}

function disk(image: RgbaImage, centre: Point, radius: number): Rgb[] {
  const samples: Rgb[] = []
  const r = Math.max(radius, 1)
  for (let dy = -r; dy <= r; dy++)
    for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy > r * r) continue
      const color = pixel(image, centre[0] + dx, centre[1] + dy)
      if (color) samples.push(color)
    }
  return samples
}

/** MediaPipe Face Mesh indices used for sampling. */
export const faceIndex = {
  foreheadTop: 10,
  foreheadMid: 151,
  chin: 152,
  lowerLip: 17,
  noseTip: 4,
  faceLeft: 234,
  faceRight: 454,
  cheeks: [50, 280, 205, 425],
  jaw: [150, 379, 136, 365],
  irisLeft: [468, 469, 470, 471, 472],
  irisRight: [473, 474, 475, 476, 477],
  browUpper: [70, 63, 105, 66, 107, 300, 293, 334, 296, 336],
  browLower: [46, 53, 52, 65, 55, 276, 283, 282, 295, 285],
  eyeLeft: 33,
  eyeRight: 263,
} as const

export interface FaceColors {
  skin: Rgb
  eyes: Rgb
  brows: Rgb
  /** The lower face's colour: the beard's, when there is one. */
  lowerFace: Rgb
}

/**
 * The hair's colour under its mask, away from the soft edges where it mixes with the background. The lit strands only:
 * the catalogue's own strand shade darkens it again.
 */
export function hairColor(image: RgbaImage, mask: PersonMask): Rgb | null {
  const samples: Rgb[] = []
  const step = Math.max(Math.round(Math.max(image.width, image.height) / 256), 1)
  for (let y = 0; y < image.height; y += step)
    for (let x = 0; x < image.width; x += step) {
      const mx = Math.floor((x * mask.width) / image.width)
      const my = Math.floor((y * mask.height) / image.height)
      if ((mask.data[my * mask.width + mx] ?? 0) < 230) continue
      const color = pixel(image, x, y)
      if (color) samples.push(color)
    }
  return samples.length < 20 ? null : robustColor(samples, 0.5, 0.95)
}

export function sampleFaceColors(image: RgbaImage, landmarks: ArrayLike<number>): FaceColors {
  const at = (index: number): Point => [
    (landmarks[index * 3] ?? 0) * image.width,
    (landmarks[index * 3 + 1] ?? 0) * image.height,
  ]
  const faceWidth = Math.hypot(
    at(faceIndex.faceLeft)[0] - at(faceIndex.faceRight)[0],
    at(faceIndex.faceLeft)[1] - at(faceIndex.faceRight)[1],
  )
  const chin = at(faceIndex.chin)
  const small = Math.round(faceWidth * 0.035)

  const skinSamples = [faceIndex.foreheadMid, ...faceIndex.cheeks].flatMap((index) => disk(image, at(index), small))
  const skin = robustColor(skinSamples) ?? [200, 160, 130]

  const irisSamples: Rgb[] = []
  for (const iris of [faceIndex.irisLeft, faceIndex.irisRight]) {
    const centre = at(iris[0])
    const radius =
      iris.slice(1).reduce((sum, index) => sum + Math.hypot(at(index)[0] - centre[0], at(index)[1] - centre[1]), 0) / 4
    const r = Math.ceil(radius)
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) {
        const d = Math.hypot(dx, dy) / Math.max(radius, 1)
        if (d < 0.45 || d > 0.72 || dy < -0.3 * radius) continue
        const color = pixel(image, centre[0] + dx, centre[1] + dy)
        if (color) irisSamples.push(color)
      }
  }
  const eyes = robustColor(irisSamples, 0.25, 0.75) ?? [90, 60, 40]

  const browSamples: Rgb[] = []
  faceIndex.browUpper.forEach((upper, k) => {
    const lower = faceIndex.browLower[k] ?? upper
    const a = at(upper)
    const b = at(lower)
    // A band from the lower landmark to twice the brow's height above it: the landmarks hug the brow ridge, and the
    // hairs can sit higher.
    for (const t of [0, 0.5, 1, 1.5, 2])
      browSamples.push(
        ...disk(image, [b[0] + (a[0] - b[0]) * t, b[1] + (a[1] - b[1]) * t], Math.round(faceWidth * 0.012)),
      )
  })
  // Brows are what differs most from the skin in that band, lighter or darker: grey or ginger brows on darker skin are
  // lighter than it.
  const browCore = browSamples
    .map((color) => ({ color, distance: deltaE(color, skin) }))
    .toSorted((first, second) => second.distance - first.distance)
    .slice(0, Math.max(1, Math.round(browSamples.length * 0.3)))
    .map(({ color }) => color)
  const brows = robustColor(browCore, 0.1, 0.9) ?? skin

  const lowerLip = at(faceIndex.lowerLip)
  const beardSamples = [
    ...disk(image, [(lowerLip[0] + chin[0]) / 2, (lowerLip[1] + chin[1]) / 2], small),
    ...faceIndex.jaw.flatMap((index) => disk(image, at(index), small)),
  ]
  const lowerFace = robustColor(beardSamples) ?? skin
  return { skin, eyes, brows, lowerFace }
}
