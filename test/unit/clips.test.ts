import { describe, expect, it } from "vitest"
import { bodyCoefficients, neutralPhenotype, type Phenotype } from "../../src/model/anny.ts"
import { clipRig } from "../../src/model/arm-room.ts"
import { buildCharacter } from "../../src/model/character.ts"
import { buildClip, clipIds } from "../../src/model/clips.ts"
import { hairCatalogue } from "../../src/model/hair.ts"
import type { OutfitId } from "../../src/model/outfit.ts"
import { stylePresets } from "../../src/model/style.ts"
import { poseCharacter, sampleClip } from "../../tooling/synth/pose.ts"
import { loadAnny } from "../load-anny.ts"
import { loadHair } from "../load-hair.ts"

const model = loadAnny()
loadHair()
const boneOf = (v: number) => model.boneLabels[model.skinJoints[v * 4] ?? 0] ?? ""
const vertices = Array.from({ length: model.vertexCount }, (_, v) => v)
const arms = vertices.filter((v) => /^(lowerarm|wrist|finger|metacarpal)/.test(boneOf(v)))
const trunk = vertices.filter((v) => /^(root|pelvis|spine|breast|upperleg|neck|head)/.test(boneOf(v)))
const feet = vertices.filter((v) => /^(foot|toe)/.test(boneOf(v)))

function character(phenotype: Partial<Phenotype>, outfit: OutfitId, stylize: number, hair: string) {
  return buildCharacter({
    model,
    body: bodyCoefficients(model, { ...neutralPhenotype, ...phenotype }),
    face: new Float32Array(model.faceModifierLabels.length),
    colors: { skin: [180, 140, 120], eyes: [80, 60, 40], hair: [60, 40, 30], brows: [60, 40, 30], beard: null },
    hair: hairCatalogue.find((style) => style.id === hair)!,
    look: { style: stylePresets["soft-toon"], stylize, outfit },
    mode: "character",
  })
}

/** How deep an arm goes into the body, looking sideways: the body fills each column between its outermost points. */
function depth(positions: Float32Array, hair: Float32Array): number {
  const cell = 0.015
  const columns = new Map<string, [number, number]>()
  const key = (p: Float32Array, v: number) =>
    `${String(Math.round(p[v * 3 + 1]! / cell))},${String(Math.round(p[v * 3 + 2]! / cell))}`
  const fill = (p: Float32Array, v: number) => {
    const x = p[v * 3]!
    const range = columns.get(key(p, v)) ?? [x, x]
    columns.set(key(p, v), [Math.min(range[0], x), Math.max(range[1], x)])
  }
  for (const v of trunk) fill(positions, v)
  for (let v = 0; v < hair.length / 3; v++) fill(hair, v)
  let worst = Number.NEGATIVE_INFINITY
  for (const v of arms) {
    const range = columns.get(key(positions, v))
    if (!range || range[1] - range[0] < 0.03) continue
    const x = positions[v * 3]!
    worst = Math.max(worst, Math.min(range[1] - x, x - range[0]))
  }
  return worst
}

const corners: Partial<Phenotype>[] = []
for (const gender of [0, 1])
  for (const weight of [0, 1])
    for (const muscle of [0, 1])
      for (const height of [0, 1])
        for (const proportions of [0, 1])
          for (const age of [0.6, 1]) corners.push({ gender, weight, muscle, height, proportions, age })

function worstOver(subject: ReturnType<typeof character>, frames: number) {
  const rig = clipRig(model, subject.meshes[0]!.positions, subject.bones)
  let worst = Number.NEGATIVE_INFINITY
  let footMoved = 0
  for (const id of clipIds) {
    const clip = buildClip(id, rig)
    const end = clip.times.at(-1)!
    for (let frame = 0; frame <= frames; frame++) {
      const meshes = poseCharacter(model, subject, sampleClip(model, clip, (end * frame) / frames))
      const positions = meshes[0]!.positions
      worst = Math.max(worst, depth(positions, meshes.find((m) => m.name === "hair")?.positions ?? new Float32Array()))
      for (const v of feet)
        for (let k = 0; k < 3; k++)
          footMoved = Math.max(footMoved, Math.abs(positions[v * 3 + k]! - subject.meshes[0]!.positions[v * 3 + k]!))
    }
  }
  return { worst, footMoved, lowered: rig.loweredArm }
}

describe("clips on every body", () => {
  it("keep the arms out of the body and the feet where they stand, at every corner of the body range", () => {
    for (const corner of corners) {
      const { worst, footMoved } = worstOver(character(corner, "casual", 0.5, "none"), 10)
      expect({ corner, clear: worst < 0 }).toEqual({ corner, clear: true })
      expect(footMoved).toBeLessThan(1e-5)
    }
  }, 180_000)

  it("do so for every outfit, hair style and stylisation on the widest body", () => {
    const widest = { gender: 0, weight: 1, muscle: 0, height: 0, proportions: 1, age: 1 }
    for (const outfit of ["casual", "hoodie", "none"] as const)
      for (const stylize of [0, 1])
        expect(worstOver(character(widest, outfit, stylize, "none"), 10).worst).toBeLessThan(0)
    for (const body of [{}, widest])
      for (const { id } of hairCatalogue)
        expect({ id, clear: worstOver(character(body, "casual", 1, id), 14).worst < 0.01 }).toEqual({ id, clear: true })
  }, 180_000)

  it("lower the arms all the way on an average body and less on a wide one", () => {
    expect(worstOver(character({}, "casual", 0.5, "none"), 1).lowered).toBe(25)
    const wide = worstOver(character({ gender: 0, weight: 1, muscle: 0, height: 0 }, "casual", 0.5, "none"), 1).lowered
    expect(wide).toBeLessThan(20)
    expect(wide).toBeGreaterThan(-10)
  })
})
