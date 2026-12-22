// The photo's hair, small enough to walk through strand by strand.
import { srgbToLinear, type RgbaImage } from "../scan/colors.ts"
import type { PersonMask } from "../scan/detect.ts"
import { blur, clamp } from "./vec.ts"

export type PhotoHair = ReturnType<typeof readPhotoHair>

/** The photo's hair on a small grid: coverage, a wide blur of it to steer by, and which way the strands run. */
export function readPhotoHair(image: RgbaImage, mask: PersonMask, faceScale: number) {
  const ratio = Math.min(1, 1.6 / faceScale)
  const width = Math.round(image.width * ratio)
  const height = Math.round(image.height * ratio)
  const cover = new Float32Array(width * height)
  const color = new Float32Array(width * height * 3)
  const light = new Float32Array(width * height)
  const box = Math.max(1, Math.round(1 / ratio))
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      const [mx, my] = [((x + 0.5) / width) * mask.width - 0.5, ((y + 0.5) / height) * mask.height - 0.5]
      const [x0, y0] = [Math.floor(mx), Math.floor(my)]
      const m = (px: number, py: number) =>
        mask.data[clamp(py, 0, mask.height - 1) * mask.width + clamp(px, 0, mask.width - 1)]! / 255
      const [tx, ty] = [mx - x0, my - y0]
      cover[i] =
        (m(x0, y0) * (1 - tx) + m(x0 + 1, y0) * tx) * (1 - ty) +
        (m(x0, y0 + 1) * (1 - tx) + m(x0 + 1, y0 + 1) * tx) * ty
      for (let dy = 0; dy < box; dy++)
        for (let dx = 0; dx < box; dx++) {
          const at =
            (clamp(Math.floor(y / ratio) + dy, 0, image.height - 1) * image.width +
              clamp(Math.floor(x / ratio) + dx, 0, image.width - 1)) *
            4
          for (let k = 0; k < 3; k++) color[i * 3 + k]! += srgbToLinear(image.data[at + k]!) / (box * box)
        }
      light[i] = Math.log(0.2126 * color[i * 3]! + 0.7152 * color[i * 3 + 1]! + 0.0722 * color[i * 3 + 2]! + 0.004)
    }
  const [xx, xy, yy] = [new Float32Array(cover.length), new Float32Array(cover.length), new Float32Array(cover.length)]
  for (let y = 1; y < height - 1; y++)
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x
      // Not across the mask's edge: that gradient is the outline's, not a strand's.
      if (Math.min(cover[i]!, cover[i - 1]!, cover[i + 1]!, cover[i - width]!, cover[i + width]!) < 0.7) continue
      const gx = light[i + 1]! - light[i - 1]!
      const gy = light[i + width]! - light[i - width]!
      const size = Math.hypot(gx, gy) + 0.05
      xx[i] = (gx * gx) / size
      xy[i] = (gx * gy) / size
      yy[i] = (gy * gy) / size
    }
  const radius = 3
  const [sxx, sxy, syy] = [
    blur(xx, width, height, radius),
    blur(xy, width, height, radius),
    blur(yy, width, height, radius),
  ]
  const flow = new Float32Array(cover.length * 3)
  for (let i = 0; i < cover.length; i++) {
    const angle = 0.5 * Math.atan2(2 * sxy[i]!, sxx[i]! - syy[i]!) + Math.PI / 2
    const energy = sxx[i]! + syy[i]!
    flow.set(
      [Math.cos(angle), Math.sin(angle), energy > 1e-3 ? Math.hypot(sxx[i]! - syy[i]!, 2 * sxy[i]!) / energy : 0],
      i * 3,
    )
  }
  return { ratio, width, height, cover, color, flow, wide: blur(cover, width, height, Math.round(width / 40)) }
}
