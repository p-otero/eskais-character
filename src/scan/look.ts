// The look options and what a restyle starts from; kept apart from the exporter so the main thread can use them cheaply.
import { neutralHairProportions } from "../model/hair.ts"
import type { ExportInput } from "./export.ts"
import type { Character, CharacterLook, LookOptions, RestyleOptions } from "./types.ts"

export const defaultLook: CharacterLook = { outfit: "casual" }

export function resolveLook(options: LookOptions | undefined, base: CharacterLook = defaultLook): CharacterLook {
  return { outfit: options?.outfit ?? base.outfit }
}

/** What characters scanned by 0.1, which hosts may have stored, lack. */
type Stored = Omit<Character, "body" | "likeness" | "hair"> &
  Partial<Pick<Character, "body" | "likeness">> & {
    hair: Pick<Character["hair"], "id"> & Partial<Character["hair"]>
  }

export function restyleInput(character: Stored, changes: RestyleOptions): ExportInput {
  const { params, colors, hair, look, quality, likeness = null } = character
  const body = character.body ?? { type: "auto", fitted: params, measured: false, stature: null }
  const keepsHair = changes.hair === undefined || changes.hair === hair.id
  return {
    body: { type: changes.body ?? body.type, fitted: body.fitted, measured: body.measured, stature: body.stature },
    colors: { ...colors, ...changes.colors },
    hairId: changes.hair ?? hair.id,
    // Another style starts from its own shape: the stretch was measured for the photo's.
    hairProportions: (keepsHair && hair.proportions) || neutralHairProportions,
    look: resolveLook(changes, look),
    quality,
    likeness,
    closestHair: hair.closest ?? hair.id,
  }
}
