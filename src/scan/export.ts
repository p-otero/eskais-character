// Turns fitted parameters, colours and a look into the public Character: used at the end of a scan and by restyle,
// which re-exports without the photo (it only needs what the Character already carries).

import { decodeImage, encodeImage } from "../likeness/codec.ts"
import { likenessTextures, type TextureInput } from "../likeness/textures.ts"
import { bodyCoefficients, evaluateShape, type AnnyModel } from "../model/anny.ts"
import { writeCharacterGlb, type CharacterColors as GlbColors, type CompactOptions, type Rgb } from "../model/glb.ts"
import { srgbToLinear } from "../model/color-space.ts"
import { hairCatalogue, hairStyle, type HairProportions } from "../model/hair.ts"
import { photoHairId } from "../model/like-character.ts"
import type { Likeness } from "../model/likeness.ts"
import { headFrame, meshParts } from "../model/regions.ts"
import { outfitIds, outfitPalettes } from "../model/outfit.ts"
import { applyBodyType, bodyTypes } from "./body-type.ts"
import { hex } from "./colors.ts"
import type { BodyChoice, Character, CharacterColors, CharacterLook, Hex } from "./types.ts"

function rgb(value: Hex): Rgb {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value)
  if (!match) throw new Error(`"${value}" is not a #rrggbb colour.`)
  return [
    Number.parseInt(match[1] ?? "0", 16),
    Number.parseInt(match[2] ?? "0", 16),
    Number.parseInt(match[3] ?? "0", 16),
  ]
}

type Codec = Pick<TextureInput, "encode" | "decode">
const canvasCodec: Codec = { encode: encodeImage, decode: decodeImage }

/** Irises measure the same in every adult, 5.9 mm from the middle to the edge; eyeballs do not. */
function irisShare(model: AnnyModel, body: ArrayLike<number>, face: ArrayLike<number>): number {
  const { vertices, bones } = evaluateShape(model, { body, face })
  const { eyeRadius } = headFrame(model, bones, vertices, meshParts(model, vertices))
  return Math.min(0.0059 / eyeRadius, 0.72)
}

export interface ExportInput {
  body: Omit<BodyChoice, "options">
  colors: CharacterColors
  hairId: string
  hairProportions: HairProportions
  look: CharacterLook
  quality: Character["quality"]
  likeness: Likeness | null
  closestHair: string
}

export async function exportCharacter(
  model: AnnyModel,
  input: ExportInput,
  { compact, ...codec }: Codec & { compact?: CompactOptions } = canvasCodec,
): Promise<Character> {
  const { colors, likeness, look } = input
  const photoHair = input.hairId === photoHairId && likeness?.hair != null
  const params = applyBodyType(model, input.body, input.body.type)
  const hair = hairStyle(input.hairId === photoHairId ? input.closestHair : input.hairId)
  const glbColors: GlbColors = {
    skin: rgb(colors.skin),
    eyes: rgb(colors.eyes),
    hair: rgb(colors.hair),
    brows: rgb(colors.brows),
    beard: colors.beard ? rgb(colors.beard) : null,
    top: colors.top ? rgb(colors.top) : null,
  }
  const face = model.faceModifierLabels.map((label) => params.face[label] ?? 0)
  const body = bodyCoefficients(model, params.phenotype)
  const wear = likeness && {
    likeness,
    photoHair,
    textures: await likenessTextures({
      likeness,
      colors: glbColors,
      hairy: photoHair || hair.length !== "none",
      cloth: look.outfit === "none" ? null : srgbToLinear(glbColors.top ?? outfitPalettes[look.outfit].top),
      irisShare: irisShare(model, body, face),
      ...codec,
    }),
  }
  const result = writeCharacterGlb({
    model,
    body,
    face,
    colors: glbColors,
    hair,
    hairProportions: input.hairProportions,
    outfit: look.outfit,
    ...(compact ? { compact } : {}),
    ...(wear ? { wear } : {}),
    mode: "character",
    clips: ["idle", "wave"],
  })
  return {
    glb: result.glb,
    targetNames: result.targetNames,
    weights: result.weights,
    params,
    colors: {
      skin: hex(glbColors.skin),
      eyes: hex(glbColors.eyes),
      hair: hex(glbColors.hair),
      brows: hex(glbColors.brows),
      beard: glbColors.beard ? hex(glbColors.beard) : null,
      top: glbColors.top ? hex(glbColors.top) : null,
    },
    hair: {
      id: photoHair ? photoHairId : hair.id,
      closest: input.closestHair,
      length: hair.length,
      proportions: input.hairProportions,
      options: [
        ...(likeness?.hair
          ? [{ id: photoHairId, label: "From the photo", length: hairStyle(input.closestHair).length }]
          : []),
        ...hairCatalogue.map(({ id, label, length }) => ({ id, label, length })),
      ],
    },
    body: { ...input.body, options: bodyTypes.map((option) => ({ ...option })) },
    look: {
      ...look,
      // The underwear-fitted body stays internal: "none" is accepted but not offered.
      outfits: outfitIds.filter((id) => id !== "none"),
    },
    quality: input.quality,
    likeness,
  }
}
