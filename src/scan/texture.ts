// What hair looks like up close, from its luminance: strands that run together read as straight, strands that go every
// way read as curly, and a chin much more detailed than the cheeks is a beard. Colour can't tell: a warm lamp or a
// shadow tints a clean chin as much as stubble does. Only the numbers leave this module.

import { faceIndex, srgbToLinear, type RgbaImage } from "./colors.ts"
import type { PersonMask } from "./detect.ts"

/** Faces are measured at this width in pixels, so the numbers mean the same for a thumbnail and a 12 MP photo. */
const faceWidth = 180
const maxSide = 720

/** Chosen by eye on 95 frontal SynthHuman faces, 28 of which are in tooling/eval too. */
export const textureThresholds = { curly: 0.32, beardRatio: 3.4, beardDetail: 0.06, beardShare: 0.5 }

export interface HairTexture {
  /** 0 when neighbouring strands go every way, 1 when they run together; null when too little hair shows. */
  coherence: number | null
  beard: boolean
}

interface Plane {
  width: number
  height: number
  data: Float32Array
}

function boxPass({ width, height, data }: Plane, radius: number, stride: number, lines: number, length: number): Plane {
  const out = new Float32Array(data.length)
  const step = stride === 1 ? width : 1
  for (let line = 0; line < lines; line++) {
    const start = line * step
    const at = (k: number) => data[start + Math.min(Math.max(k, 0), length - 1) * stride] ?? 0
    let sum = 0
    for (let k = -radius; k <= radius; k++) sum += at(k)
    for (let k = 0; k < length; k++) {
      out[start + k * stride] = sum / (radius * 2 + 1)
      sum += at(k + radius + 1) - at(k - radius)
    }
  }
  return { width, height, data: out }
}

/** Two box blurs per axis: close to a Gaussian, at a cost that doesn't grow with the radius. */
function blur(plane: Plane, radius: number): Plane {
  let out = plane
  for (let pass = 0; pass < 2; pass++) {
    out = boxPass(out, radius, 1, plane.height, plane.width)
    out = boxPass(out, radius, plane.width, plane.width, plane.height)
  }
  return out
}

/** Log luminance, resampled by averaging: brightness changes become differences, whatever the exposure. */
function logLuminance(image: RgbaImage, scale: number): Plane {
  const width = Math.max(Math.round(image.width * scale), 1)
  const height = Math.max(Math.round(image.height * scale), 1)
  const linear = Float32Array.from({ length: 256 }, (_, value) => srgbToLinear(value))
  const data = new Float32Array(width * height)
  const samples = Math.min(Math.max(Math.round(1 / scale), 1), 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let sum = 0
      for (let j = 0; j < samples; j++)
        for (let i = 0; i < samples; i++) {
          const sx = Math.min(Math.floor((x + (i + 0.5) / samples) / scale), image.width - 1)
          const sy = Math.min(Math.floor((y + (j + 0.5) / samples) / scale), image.height - 1)
          const offset = (sy * image.width + sx) * 4
          sum +=
            0.2126 * (linear[image.data[offset] ?? 0] ?? 0) +
            0.7152 * (linear[image.data[offset + 1] ?? 0] ?? 0) +
            0.0722 * (linear[image.data[offset + 2] ?? 0] ?? 0)
        }
      data[y * width + x] = Math.log(sum / (samples * samples) + 0.01)
    }
  return { width, height, data }
}

function median(values: number[]): number {
  return values.toSorted((a, b) => a - b)[values.length >> 1] ?? 0
}

function strandCoherence(light: Plane, hair: Plane): number | null {
  const { width, height, data } = light
  const plane = (): Plane => ({ width, height, data: new Float32Array(data.length) })
  const [xx, yy, xy] = [plane(), plane(), plane()]
  for (let y = 1; y < height - 1; y++)
    for (let x = 1; x < width - 1; x++) {
      const index = y * width + x
      const gx = ((data[index + 1] ?? 0) - (data[index - 1] ?? 0)) / 2
      const gy = ((data[index + width] ?? 0) - (data[index - width] ?? 0)) / 2
      xx.data[index] = gx * gx
      yy.data[index] = gy * gy
      xy.data[index] = gx * gy
    }
  const radius = Math.round(faceWidth * 0.04)
  const [sxx, syy, sxy] = [blur(xx, radius), blur(yy, radius), blur(xy, radius)]
  // Inside the hair only: its outline is one strong edge that would read as straight hair.
  const core = blur(hair, Math.round(faceWidth * 0.03))
  const values: number[] = []
  for (let index = 0; index < data.length; index++) {
    if ((core.data[index] ?? 0) < 0.95) continue
    const a = sxx.data[index] ?? 0
    const b = syy.data[index] ?? 0
    values.push(Math.hypot(a - b, 2 * (sxy.data[index] ?? 0)) / (a + b + 1e-6))
  }
  return values.length < faceWidth * faceWidth * 0.05 ? null : median(values)
}

export function readHairTexture(
  image: RgbaImage,
  landmarks: ArrayLike<number>,
  hairMask: PersonMask,
  beardMask: PersonMask,
): HairTexture {
  const point = (index: number, scale: number) =>
    [(landmarks[index * 3] ?? 0) * image.width * scale, (landmarks[index * 3 + 1] ?? 0) * image.height * scale] as const
  const left = point(faceIndex.faceLeft, 1)
  const right = point(faceIndex.faceRight, 1)
  const scale = Math.min(
    faceWidth / Math.max(Math.hypot(left[0] - right[0], left[1] - right[1]), 1),
    maxSide / Math.max(image.width, image.height),
  )
  const light = logLuminance(image, scale)
  const { width, height } = light
  const covered = (mask: PersonMask): Plane => {
    const data = new Float32Array(width * height)
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const mx = Math.floor((x * mask.width) / width)
        const my = Math.floor((y * mask.height) / height)
        data[y * width + x] = (mask.data[my * mask.width + mx] ?? 0) / 255
      }
    return { width, height, data }
  }
  const beard = covered(beardMask)

  const smooth = blur(light, Math.round(faceWidth * 0.02))
  const detail: Plane = {
    width,
    height,
    data: light.data.map((value, index) => Math.abs(value - (smooth.data[index] ?? 0))),
  }
  const around = (plane: Plane, [cx, cy]: readonly [number, number]) => {
    const radius = Math.round(faceWidth * 0.05)
    let sum = 0
    let count = 0
    for (let y = Math.max(Math.floor(cy) - radius, 0); y <= Math.min(Math.floor(cy) + radius, height - 1); y++)
      for (let x = Math.max(Math.floor(cx) - radius, 0); x <= Math.min(Math.floor(cx) + radius, width - 1); x++) {
        sum += plane.data[y * width + x] ?? 0
        count++
      }
    return count > 0 ? sum / count : 0
  }
  const lip = point(faceIndex.lowerLip, scale)
  const between = (index: number, share: number) => {
    const p = point(index, scale)
    return [lip[0] + (p[0] - lip[0]) * share, lip[1] + (p[1] - lip[1]) * share] as const
  }
  const chin = [between(faceIndex.chin, 0.5), between(faceIndex.jaw[0], 0.6), between(faceIndex.jaw[1], 0.6)]
  const chinDetail = median(chin.map((place) => around(detail, place)))
  const cheekDetail = median(faceIndex.cheeks.map((index) => around(detail, point(index, scale))))
  const { beardRatio, beardDetail, beardShare } = textureThresholds
  const masked = Math.max(...chin.map((place) => around(beard, place))) > beardShare
  return {
    coherence: strandCoherence(light, covered(hairMask)),
    beard: masked || (chinDetail > beardDetail && chinDetail > cheekDetail * beardRatio),
  }
}
