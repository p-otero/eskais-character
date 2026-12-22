import { describe, expect, it } from "vitest"
import faceMap from "../../assets/anny/face-landmarks.json" with { type: "json" }
import { bodyCoefficients, evaluateShape, neutralPhenotype } from "../../src/model/anny.ts"
import { applyBodyType, withStature } from "../../src/scan/body-type.ts"
import { statureOf } from "../../src/scan/fit-body.ts"
import { similarity, type FaceLandmarkMap } from "../../src/scan/fit-face.ts"
import type { CharacterParams } from "../../src/scan/types.ts"
import { loadAnny } from "../load-anny.ts"

const model = loadAnny()
const face: Record<string, number> = {
  ...Object.fromEntries(model.faceModifierLabels.map((label) => [label, 0])),
  "eye-trans-out": 0.4,
  "mouth-scale-horiz": -0.4,
  "head-fat": 0.3,
  "nose-scale-vert": 0.3,
}
const person = (gender: number): CharacterParams => ({ phenotype: { ...neutralPhenotype, gender }, face })

function shape({ phenotype, face: modifiers }: CharacterParams) {
  return evaluateShape(model, {
    body: bodyCoefficients(model, phenotype),
    face: model.faceModifierLabels.map((label) => modifiers[label] ?? 0),
  }).vertices
}
const stature = (params: CharacterParams) => statureOf(shape(params))

function facePoints(params: CharacterParams): Float64Array {
  const vertices = shape(params)
  const used = (faceMap as FaceLandmarkMap).landmarks.filter((entry) => entry.spreadMm !== null && entry.spreadMm <= 6)
  const points = new Float64Array(used.length * 3)
  used.forEach((entry, index) => {
    entry.v.forEach((vertex, corner) => {
      for (let axis = 0; axis < 3; axis++)
        points[index * 3 + axis] =
          (points[index * 3 + axis] ?? 0) + (entry.w[corner] ?? 0) * (vertices[vertex * 3 + axis] ?? 0)
    })
  })
  return points
}

/** RMS distance between two faces after the best similarity, millimetres. */
function faceDistance(a: CharacterParams, b: CharacterParams): number {
  const from = facePoints(a)
  const to = facePoints(b)
  const count = from.length / 3
  const { scale, rotation, translation } = similarity(from, to, new Float64Array(count).fill(1))
  let sum = 0
  for (let index = 0; index < count; index++)
    for (let r = 0; r < 3; r++) {
      let value = translation[r] ?? 0
      for (let c = 0; c < 3; c++) value += scale * (rotation[r * 3 + c] ?? 0) * (from[index * 3 + c] ?? 0)
      sum += (value - (to[index * 3 + r] ?? 0)) ** 2
    }
  return Math.sqrt(sum / count) * 1000
}

describe("body type", () => {
  it("auto is exactly what the photos gave", () => {
    const fitted = person(0.5)
    expect(applyBodyType(model, { fitted, measured: true, stature: null }, "auto")).toBe(fitted)
  })

  it("keeps a body the photos already read that way", () => {
    const fitted = person(0.1)
    expect(applyBodyType(model, { fitted, measured: true, stature: null }, "masculine")).toBe(fitted)
  })

  it.each(["masculine", "feminine"] as const)("turns a %s body and keeps the stature", (type) => {
    const fitted = person(type === "masculine" ? 0.9 : 0.1)
    const held = stature(fitted)
    const turned = applyBodyType(model, { fitted, measured: true, stature: held }, type)
    expect(Math.abs(turned.phenotype.gender - fitted.phenotype.gender)).toBeGreaterThan(0.7)
    expect(stature(turned)).toBeCloseTo(held, 2)
  })

  it.each(["masculine", "feminine"] as const)("keeps the person's face on a %s body", (type) => {
    const fitted = person(type === "masculine" ? 0.9 : 0.1)
    const turned = applyBodyType(model, { fitted, measured: true, stature: null }, type)
    const drifted = { phenotype: turned.phenotype, face }
    expect(faceDistance(turned, fitted)).toBeLessThan(faceDistance(drifted, fitted) * 0.7)
  })

  it("keeps a measured build, and gives an unmeasured one its own", () => {
    const fitted = person(0.5)
    const { muscle } = fitted.phenotype
    expect(applyBodyType(model, { fitted, measured: true, stature: null }, "masculine").phenotype.muscle).toBe(muscle)
    expect(
      applyBodyType(model, { fitted, measured: false, stature: null }, "masculine").phenotype.muscle,
    ).toBeGreaterThan(muscle)
  })

  it("reaches a stature the user gave", () => {
    expect(stature({ phenotype: withStature(model, neutralPhenotype, 1.8), face })).toBeCloseTo(1.8, 2)
  })
})
