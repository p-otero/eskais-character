// Public types of `@eskais/character/scan`: the contract with the UI library.

import type { Phenotype } from "../model/anny.ts"
import type { HairLength, HairProportions } from "../model/hair.ts"
import type { Likeness } from "../model/likeness.ts"
import type { ScanErrorCode } from "./errors.ts"

/** sRGB colour as "#rrggbb". */
export type Hex = `#${string}`

export interface ScanInput {
  /** A front photo of the face. */
  face: Blob | ImageBitmap
  /** A full-body front photo (A-pose, fitted clothes). Optional: without it the body stays at the prior. */
  body?: Blob | ImageBitmap
}

export interface ScanHints {
  /** Stature, when the user gives it: photos alone don't carry absolute scale. */
  heightCm?: number
  /**
   * The body to build: `auto` (the default) reads it from the body photo, and without one stays halfway between the two.
   */
  body?: BodyType
}

export type BodyType = "auto" | "masculine" | "feminine"

export interface ScanOptions {
  signal?: AbortSignal
  hints?: ScanHints
  /** What the finished character wears; the casual outfit by default. */
  look?: LookOptions
}

export type OutfitId = "casual" | "hoodie" | "none"

export interface CharacterLook {
  /** "none" shows the fitted body in underwear: meant for internal use, not for display. */
  outfit: OutfitId
}

export type LookOptions = Partial<CharacterLook>

export interface RestyleOptions extends LookOptions {
  /** A hair style id from `character.hair.options`. */
  hair?: string
  /** Brows and beard are part of the photo's skin, so they are not here. */
  colors?: Partial<Pick<CharacterColors, "skin" | "eyes" | "hair" | "top">>
  /** Rebuilds the body as masculine or feminine, or back to the photos' (`auto`); face, hair and stature stay. */
  body?: BodyType
}

export type ScanStage =
  | "load"
  | "detect-face"
  | "detect-body"
  | "fit-body"
  | "fit-face"
  | "colors"
  | "hair"
  | "likeness"
  | "export"

export interface CharacterColors {
  skin: Hex
  eyes: Hex
  hair: Hex
  brows: Hex
  /** null when no beard was found. */
  beard: Hex | null
  /** The garment at the neck, from the face photo; null (or absent) for the outfit's own colour. */
  top?: Hex | null
}

export interface HairChoice {
  /** `photo` is the hair read off the photo strand by strand; the rest are the catalogue's. */
  id: string
  /** The catalogue's style nearest to the photo's hair. */
  closest: string
  length: HairLength
  /** How the style is stretched to match the photo's outline. */
  proportions: HairProportions
  /** Every style the user can switch to. */
  options: { id: string; label: string; length: HairLength }[]
}

export interface BodyChoice {
  type: BodyType
  /** Every body the user can switch to. */
  options: { id: BodyType; label: string }[]
  /** What the photos gave: every switch starts from it. */
  fitted: CharacterParams
  /** A body photo measured the build, so a switch keeps it. */
  measured: boolean
  /** Metres a switch keeps, when a body photo or `heightCm` gave them; null lets each body have its own. */
  stature: number | null
}

export interface CharacterParams {
  phenotype: Phenotype
  /** Face modifier values in [-1, 1], by label. */
  face: Record<string, number>
}

export interface Character {
  /** glTF 2.0 binary: skinned body, eyes and hair, with every morph target and the fitted weights as defaults. */
  glb: Uint8Array
  /** Morph target names of the body mesh, as in the GLB's `extras.targetNames`. */
  targetNames: string[]
  /** Fitted morph weights, aligned with `targetNames`. */
  weights: Float32Array
  params: CharacterParams
  colors: CharacterColors
  hair: HairChoice
  body: BodyChoice
  look: CharacterLook & { outfits: OutfitId[] }
  /**
   * What the photo adds to the parameters: the head's shape, the skin, the hair and the glasses. It pictures the
   * person, as the GLB does: treat both as you would their photo. Opaque: keep it with the character, `restyle` needs
   * it. Null only in characters scanned by 0.1.
   */
  likeness: Likeness | null
  /** 0..1 each; `hair` is how much the character's hair overlaps the photo's, seen from the front. */
  quality: { face: number; body: number | null; hair: number | null; warnings: string[] }
}

export type { ScanErrorCode }

export type ScanEvent =
  /**
   * Models downloading (or coming from the HTTP cache) before the first scan, between the "load" stage's start and end:
   * bytes after decompression, of everything the scan needs.
   */
  | { type: "download"; loaded: number; total: number }
  /** A stage started (ms omitted) or finished (ms is its duration). "load" only happens when the engine isn't loaded. */
  | { type: "stage"; stage: ScanStage; ms?: number }
  /**
   * Landmarks for the UI to light up: x, y pairs normalised to the original photo (x by its width, y by its height;
   * MediaPipe maps its letterboxed input back before returning them). `aspect` is that photo's width / height, so no
   * letterbox correction applies. Points may fall slightly outside 0..1 when a feature is cut off by the frame.
   */
  | { type: "landmarks"; source: "face" | "body"; points: Float32Array; aspect: number }
  /**
   * The person's segmentation mask for a photo, after its landmarks: confidence 0–255, row-major, at most 256 px on
   * the long side, with the photo's aspect ratio (width / height ≈ the landmarks' aspect). For transitions that send
   * the photo's person pixels onto the character and its background away; the photo itself never leaves the host.
   */
  | { type: "mask"; source: "face" | "body"; width: number; height: number; data: Uint8Array }
  /** The base character: mean shape with every morph target, weights at zero. Sent once, before fitting. */
  | { type: "model"; glb: Uint8Array; targetNames: string[] }
  /** Weights while the fit converges, aligned with the model's `targetNames`; `value` is 0..1 overall progress. */
  | { type: "progress"; value: number; weights: Float32Array }
  | { type: "done"; character: Character }
  /**
   * The scan failed; always the last event. Cancelling through the AbortSignal is not a failure: the iterator throws
   * the signal's AbortError instead.
   */
  | { type: "error"; error: { code: ScanErrorCode; message: string } }
