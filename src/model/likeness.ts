// What a photo adds to the fitted parameters: the head's own shape, its hair strand by strand, the glasses and its
// skin. Lengths are in eye distances from the middle of the eyes, so it fits any body.

import type { EncodedImage } from "../likeness/codec.ts"
import type { GlassesShape } from "../likeness/glasses.ts"
import type { Rgb } from "./color-space.ts"

export interface HairStrands {
  /** `guidePoints` points per strand, root first. */
  points: Float32Array
  /** Brightness per point, relative to the hair's colour. */
  shades: Float32Array
  /** 0 against the head, 1 on the outside, per strand. */
  layers: Float32Array
  long: boolean
  curly: boolean
}

export interface PhotoSkin {
  color: EncodedImage
  normal: EncodedImage
}

/** Side of the small square map over the head's texture. */
export const hairlineSize = 256

export interface Likeness {
  /** The head's vertices, with their displacement from the fitted shape and their place in the texture. */
  vertices: Uint16Array
  offsets: Float32Array
  uvs: Float32Array
  /** Displacement of the left and the right eye. */
  eyeOffsets: Float32Array
  /** Weights of the expression in the photo. */
  expression: Float32Array
  /** Where the eyes look, sideways and up, radians. */
  gaze: [number, number]
  /** The skin's colour, sRGB: another one tints the textures by the ratio. */
  tone: Rgb
  /** How much of the scalp's colour shows, 0..255. */
  hairline: Uint8Array
  hair: HairStrands | null
  /** A beard long enough to hang; absent in characters scanned by 0.2.0. */
  beard?: HairStrands | null
  glasses: (GlassesShape & { image: EncodedImage }) | null
  skin: PhotoSkin
}
