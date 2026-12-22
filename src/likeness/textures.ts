// Every image a likeness wears, encoded and ready for the GLB.
import type { CharacterColors } from "../model/character.ts"
import { srgbToLinear } from "../model/color-space.ts"
import { hairlineSize, type Likeness } from "../model/likeness.ts"
import { linearToSrgb, srgbToLinear as channelToLinear } from "../scan/colors.ts"
import type { EncodedImage, Pixels } from "./codec.ts"
import { collarStrip } from "./head-map.ts"
import { eyeTexture, sheenTexture, strandTexture } from "./small-textures.ts"
import { clamp, smoothstep, type V3 } from "./vec.ts"

export interface LikenessTextures {
  skin: EncodedImage
  normal: EncodedImage
  sheen: EncodedImage
  eyes: EncodedImage
  strands: EncodedImage | null
}

export interface TextureInput {
  likeness: Likeness
  colors: CharacterColors
  /** False when the chosen style has no hair to put a dark scalp under. */
  hairy: boolean
  /** Linear RGB of the garment at the neck; null without one. */
  cloth: V3 | null
  /** Iris radius over the eyeball's. */
  irisShare: number
  encode: (pixels: Pixels, type: EncodedImage["type"]) => Promise<EncodedImage>
  decode: (image: EncodedImage) => Promise<Pixels>
}

interface Painting {
  size: number
  /** Linear RGB, top row first. */
  color: Float32Array
}

/** The photo's skin, tinted when another skin colour was chosen. */
async function photoPainting(likeness: Likeness, skin: V3, decode: TextureInput["decode"]): Promise<Painting> {
  const { width, data } = await decode(likeness.skin.color)
  const tone = srgbToLinear(likeness.tone)
  const ratio = skin.map((value, k) => value / Math.max(tone[k]!, 1e-3))
  const linear = Float32Array.from({ length: 256 }, (_, value) => channelToLinear(value))
  const color = new Float32Array(width * width * 3)
  for (let i = 0; i < width * width; i++)
    for (let k = 0; k < 3; k++) color[i * 3 + k] = linear[data[i * 4 + k]!]! * ratio[k]!
  return { size: width, color }
}

/** Reads a small square map over the texture, smoothly, 0..1. */
function readMap(map: Uint8Array, side: number, u: number, v: number): number {
  const [x, y] = [clamp(u * side - 0.5, 0, side - 1.001), clamp(v * side - 0.5, 0, side - 1.001)]
  const [x0, y0] = [Math.floor(x), Math.floor(y)]
  const [tx, ty] = [x - x0, y - y0]
  const at = (px: number, py: number) => map[py * side + px]!
  return (
    ((at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) +
      (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty) /
    255
  )
}

/** What every skin texture ends with: the scalp under the hair, white for what is coloured per vertex, the collar. */
function finishSkin(
  { size, color }: Painting,
  hairline: Uint8Array,
  scalp: V3 | null,
  collar: { skin: V3; cloth: V3 } | null,
): void {
  if (scalp)
    for (let i = 0; i < size * size; i++) {
      const under = smoothstep(
        0.35,
        0.8,
        readMap(hairline, hairlineSize, ((i % size) + 0.5) / size, (Math.floor(i / size) + 0.5) / size),
      )
      if (under > 0) for (let k = 0; k < 3; k++) color[i * 3 + k] = color[i * 3 + k]! * (1 - under) + scalp[k]! * under
    }
  const patch = Math.floor(size * 0.09)
  for (let y = 0; y < patch; y++) color.fill(1, y * size * 3, (y * size + patch) * 3)
  if (!collar) return
  const { left, top, bottom, reach } = collarStrip
  for (let y = 0; y < (bottom + top) * size; y++) {
    const edge = reach - (((y + 0.5) / size - top) / (bottom - top)) * 2 * reach
    const cloth = 1 - smoothstep(-0.0008, 0.0008, edge)
    const hem = 1 - 0.35 * (1 - smoothstep(0.0005, 0.0018, Math.abs(edge + 0.014)))
    const paint = collar.skin.map((value, k) => value * (1 - cloth) + collar.cloth[k]! * hem * cloth) as V3
    for (let x = Math.floor((left - 0.01) * size); x < size; x++) color.set(paint, (y * size + x) * 3)
  }
}

const levels = Uint8ClampedArray.from({ length: 4097 }, (_, k) => linearToSrgb(k / 4096))

export async function likenessTextures(input: TextureInput): Promise<LikenessTextures> {
  const { likeness, colors, encode } = input
  const skin = srgbToLinear(colors.skin)
  const painting = await photoPainting(likeness, skin, input.decode)
  // Between the strands of a hairline shows skin as much as hair.
  const under = input.hairy ? (srgbToLinear(colors.hair).map((value, k) => value * 0.4 + skin[k]! * 0.25) as V3) : null
  finishSkin(painting, likeness.hairline, under, input.cloth && { skin, cloth: input.cloth })
  const { size, color } = painting
  const data = new Uint8ClampedArray(size * size * 4)
  for (let i = 0; i < size * size; i++) {
    for (let k = 0; k < 3; k++) data[i * 4 + k] = levels[Math.round(Math.min(color[i * 3 + k]!, 1) * 4096)]!
    data[i * 4 + 3] = 255
  }
  const [skinImage, eyes, strands, sheen] = await Promise.all([
    encode({ width: size, height: size, data }, "image/jpeg"),
    encode(eyeTexture(srgbToLinear(colors.eyes), input.irisShare), "image/jpeg"),
    likeness.hair || likeness.beard ? encode(strandTexture(), "image/png") : null,
    encode(sheenTexture(), "image/png"),
  ])
  return { skin: skinImage, normal: likeness.skin.normal, sheen, eyes, strands }
}
