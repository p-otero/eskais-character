// Masculine and feminine bodies for a fitted person. The switch always starts from what the photos gave, so going back
// and forth never drifts. Anny's gender also reshapes the head and the stature, so both are put back afterwards.

import faceMap from "../../assets/anny/face-landmarks.json" with { type: "json" }
import { bodyCoefficients, evaluateShape, type AnnyModel, type Phenotype } from "../model/anny.ts"
import { statureOf } from "./fit-body.ts"
import { fitFace, type FaceLandmarkMap } from "./fit-face.ts"
import type { BodyChoice, BodyType, CharacterParams } from "./types.ts"

export const bodyTypes: readonly { id: BodyType; label: string }[] = [
  { id: "auto", label: "From the photo" },
  { id: "masculine", label: "Masculine" },
  { id: "feminine", label: "Feminine" },
]

/**
 * Anny's gender runs from 0 (male) to 1 (female). `matches` is a fit that already reads that way; `build` is the rest of
 * the body when no photo measured it: Anny's average build barely tells the two apart under clothes.
 */
const genderRange = {
  masculine: { matches: (gender: number) => gender <= 0.3, gender: 0, build: { muscle: 0.62, proportions: 0.1 } },
  feminine: { matches: (gender: number) => gender >= 0.7, gender: 1, build: { muscle: 0.45, proportions: 0 } },
} as const

/** The phenotype with its height changed so the body stands `stature` metres tall, or as near as Anny goes. */
export function withStature(model: AnnyModel, phenotype: Phenotype, stature: number): Phenotype {
  const buffer = new Float32Array(model.vertexCount * 3)
  let low = 0
  let high = 1
  for (let step = 0; step < 12; step++) {
    const height = (low + high) / 2
    const body = bodyCoefficients(model, { ...phenotype, height })
    if (statureOf(evaluateShape(model, { body }, buffer).vertices) < stature) low = height
    else high = height
  }
  return { ...phenotype, height: (low + high) / 2 }
}

/** The face modifiers that give `params`' face on another body, matched at the landmarks' places on the mesh. */
export function keepFace(model: AnnyModel, params: CharacterParams, phenotype: Phenotype): Record<string, number> {
  const map = faceMap as FaceLandmarkMap
  const face = model.faceModifierLabels.map((label) => params.face[label] ?? 0)
  const { vertices } = evaluateShape(model, { body: bodyCoefficients(model, params.phenotype), face })
  const landmarks = new Float32Array(map.landmarks.length * 3)
  map.landmarks.forEach((entry, index) => {
    entry.v.forEach((vertex, corner) => {
      for (let axis = 0; axis < 3; axis++)
        landmarks[index * 3 + axis] =
          (landmarks[index * 3 + axis] ?? 0) +
          (entry.w[corner] ?? 0) * (vertices[vertex * 3 + axis] ?? 0) * (axis === 0 ? 1 : -1)
    })
  })
  const fit = fitFace(
    model,
    map,
    bodyCoefficients(model, phenotype),
    { landmarks, blendshapes: {}, width: 1, height: 1 },
    // Noise-free targets, so the prior only has to break ties.
    { prior: face, depthWeight: 1, lambda: 1e-7, iterations: 20 },
  )
  return Object.fromEntries(model.faceModifierLabels.map((label, index) => [label, fit.face[index] ?? 0]))
}

/** The parameters for a body type, from the photos' fit. */
export function applyBodyType(
  model: AnnyModel,
  { fitted, measured, stature }: Pick<BodyChoice, "fitted" | "measured" | "stature">,
  type: BodyType,
): CharacterParams {
  if (type === "auto") return fitted
  const range = genderRange[type]
  if (range.matches(fitted.phenotype.gender)) return fitted
  const turned = { ...fitted.phenotype, gender: range.gender, ...(measured ? {} : range.build) }
  const phenotype = stature === null ? turned : withStature(model, turned, stature)
  return { phenotype, face: keepFace(model, fitted, phenotype) }
}
