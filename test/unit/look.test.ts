import { describe, expect, it } from "vitest"
import { bodyCoefficients, evaluateShape, neutralPhenotype } from "../../src/model/anny.ts"
import { buildCharacter, type CharacterColors } from "../../src/model/character.ts"
import { buildClip, clipIds } from "../../src/model/clips.ts"
import { hairStyle } from "../../src/model/hair.ts"
import { loadAnny } from "../load-anny.ts"

const colors: CharacterColors = {
  skin: [205, 160, 130],
  eyes: [70, 110, 160],
  hair: [60, 40, 25],
  brows: [50, 32, 20],
  beard: null,
}

describe("character", () => {
  const model = loadAnny()
  it("dresses the body without moving it far and keeps the outfit off the face", () => {
    const base = {
      model,
      body: bodyCoefficients(model, neutralPhenotype),
      face: new Float32Array(32),
      colors,
      hair: hairStyle("none"),
      mode: "character" as const,
    }
    const plain = buildCharacter(base)
    const dressed = buildCharacter({ ...base, outfit: "casual" })
    const a = plain.meshes[0]!.positions
    const b = dressed.meshes[0]!.positions
    let moved = 0
    let worst = 0
    for (let v = 0; v < model.vertexCount; v++) {
      const d = Math.hypot(b[v * 3]! - a[v * 3]!, b[v * 3 + 1]! - a[v * 3 + 1]!, b[v * 3 + 2]! - a[v * 3 + 2]!)
      worst = Math.max(worst, d)
      if (d > 1e-4) moved++
    }
    // Toes move the most: they melt into one shoe.
    expect(worst).toBeLessThan(0.045)
    // Torso, legs and feet: about a third of Anny's vertices (hands and the dense head stay skin).
    expect(moved).toBeGreaterThan(model.vertexCount * 0.3)
    const eye = model.boneLabels.indexOf("eye.L")
    const eyeY = plain.bones[eye * 3 + 1]!
    let faceMoved = 0
    for (let v = 0; v < model.vertexCount; v++)
      if (a[v * 3 + 1]! > eyeY - 0.05) faceMoved = Math.max(faceMoved, Math.abs(b[v * 3 + 1]! - a[v * 3 + 1]!))
    expect(faceMoved).toBeLessThan(1e-6)
  })
})

describe("clips", () => {
  const model = loadAnny()
  const { bones } = evaluateShape(model, { body: bodyCoefficients(model, neutralPhenotype) })
  const rig = { boneLabels: model.boneLabels, bones, loweredArm: 25 }

  it("are unit, sign-continuous quaternions, one per key", () => {
    for (const id of clipIds) {
      const clip = buildClip(id, rig)
      for (const track of clip.tracks) {
        expect(track.rotations).toHaveLength(clip.times.length)
        for (const q of track.rotations) expect(Math.hypot(...q)).toBeCloseTo(1, 9)
        // Neighbouring keys in one hemisphere: linear interpolation never takes the long way round.
        const dots = track.rotations
          .slice(1)
          .map((q, index) => q.reduce((sum, value, k) => sum + value * (track.rotations[index]![k] ?? 0), 0))
        expect(Math.min(...dots)).toBeGreaterThan(0.9)
      }
    }
  })

  it("the wave starts and ends on idle's first pose, so they loop and crossfade cleanly", () => {
    const wave = buildClip("wave", rig)
    const idle = buildClip("idle", rig)
    for (const track of wave.tracks) {
      const stance = /^(upper|lower)arm01/.test(track.bone)
        ? idle.tracks.find((other) => other.bone === track.bone)!.rotations[0]!
        : [0, 0, 0, 1]
      for (const q of [track.rotations[0]!, track.rotations.at(-1)!])
        expect(Math.abs(q.reduce((sum, value, k) => sum + value * stance[k]!, 0))).toBeCloseTo(1, 4)
    }
  })
})
