import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { measureJaw } from "../../src/likeness/mouth.ts"
import { bodyCoefficients, evaluateShape, neutralPhenotype } from "../../src/model/anny.ts"
import { headFrame, meshParts, targetVectors } from "../../src/model/regions.ts"
import { growTeeth } from "../../src/model/teeth.ts"
import type { FaceLandmarkMap, Similarity } from "../../src/scan/fit-face.ts"
import { loadAnny } from "../load-anny.ts"

const model = loadAnny()
const map = JSON.parse(
  readFileSync(join(import.meta.dirname, "../../assets/anny/face-landmarks.json"), "utf8"),
) as FaceLandmarkMap
const body = bodyCoefficients(model, neutralPhenotype)
const face = model.faceModifierLabels.map(() => 0)
const drop = targetVectors(model, "jawOpen")
const size = 1000

const mouthAt = (jaw: number) =>
  evaluateShape(model, {
    body,
    face,
    expression: model.facialActionLabels.map((label) => (label === "jawOpen" ? jaw : 0)),
  })

const pose: Similarity = { scale: 2000, rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [500, 3000, 0] }

function landmarksOf(vertices: Float32Array) {
  const out = new Float32Array(478 * 3)
  map.landmarks.forEach(({ v, w }, index) => {
    const at = [0, 1, 2].map((axis) => v.reduce((sum, id, k) => sum + w[k]! * vertices[id * 3 + axis]!, 0))
    out.set([(at[0]! * 2000 + 500) / size, -(at[1]! * 2000 + 3000) / size, -at[2]! * 2], index * 3)
  })
  return { landmarks: out, width: size, height: size }
}

/** How far a full jaw drop takes a landmark down. */
const falls = (index: number) => {
  const { v, w } = map.landmarks[index]!
  return -v.reduce((sum, id, k) => sum + w[k]! * drop[id * 3 + 1]!, 0)
}

describe("the mouth", () => {
  it("keeps each lip's landmarks on its own lip", () => {
    for (const upper of [80, 81, 82, 13, 312, 311, 310]) expect(falls(upper)).toBeLessThan(0.008)
    for (const lower of [88, 178, 87, 14, 317, 402, 318]) expect(falls(lower)).toBeGreaterThan(0.018)
  })

  it.each([0.2, 0.5, 0.8])("measures a jaw opened by %d", (jaw) => {
    const found = measureJaw(mouthAt(0).vertices, drop, map, landmarksOf(mouthAt(jaw).vertices), pose)
    // The gap that a shut mouth's landmarks have counts as open, so it reads a little more.
    expect(found).toBeGreaterThan(jaw - 0.03)
    expect(found).toBeLessThan(jaw + 0.12)
  })

  it("keeps the teeth behind the lips and inside the head, and moves the lower ones with the jaw", () => {
    const { vertices, bones } = mouthAt(0)
    const parts = meshParts(model, vertices)
    const frame = headFrame(model, bones, vertices, parts)
    const { teeth, inside } = growTeeth(model, vertices, vertices, parts, frame)
    const lipFront = Math.max(...[0, 1, 2].map((k) => vertices[map.landmarks[0]!.v[k]! * 3 + 2]!))
    for (let at = 0; at < teeth.positions.length; at += 3) {
      expect(Math.abs(teeth.positions[at]!)).toBeLessThan(0.65 * frame.eyeDistance)
      expect(teeth.positions[at + 2]!).toBeLessThan(lipFront - 0.005)
      expect(teeth.positions[at + 2]!).toBeGreaterThan(frame.eyeMid[2] - frame.eyeDistance)
    }
    const drops = [...new Set(teeth.follow)].map((v) => -drop[v * 3 + 1]!).toSorted((a, b) => a - b)
    expect(drops).toHaveLength(2)
    expect(drops[0]!).toBeLessThan(0.004)
    expect(drops[1]!).toBeGreaterThan(0.015)
    expect(teeth.colors).toHaveLength(teeth.positions.length)
    expect(inside.some((value) => value === 1)).toBe(true)
  })
})
