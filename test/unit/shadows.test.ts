import { describe, expect, it } from "vitest"
import { liftShadows } from "../../src/likeness/shadows.ts"

const size = 128
const tone = [0.4, 0.22, 0.15] as const

/** Even skin, darkened by `shade` per texel. */
function skin(shade: (x: number, y: number) => number) {
  const color = new Float32Array(size * size * 3)
  for (let i = 0; i < size * size; i++)
    for (let k = 0; k < 3; k++) color[i * 3 + k] = tone[k]! * shade(i % size, Math.floor(i / size))
  return { color, weight: new Float32Array(size * size).fill(1), features: new Float32Array(size * size) }
}

const lips = (x: number, y: number) => Math.abs(x - 64) < 24 && Math.abs(y - 64) < 10

const redAt = ({ color }: { color: Float32Array }, x: number, y: number) => color[(y * size + x) * 3]! / tone[0]

describe("liftShadows", () => {
  it("evens a wide shadow with a hard edge", () => {
    const face = skin((x) => (x < 64 ? 0.45 : 1))
    liftShadows(face, [...tone], size)
    expect(redAt(face, 30, 64)).toBeGreaterThan(0.85)
    expect(redAt(face, 30, 64)).toBeLessThan(1.05)
    expect(redAt(face, 100, 64)).toBeCloseTo(1, 1)
  })

  it("keeps a mole", () => {
    const face = skin((x, y) => (Math.hypot(x - 64, y - 64) < 3 ? 0.6 : 1))
    liftShadows(face, [...tone], size)
    expect(redAt(face, 64, 64)).toBeLessThan(0.75)
  })

  it("lifts lips only by the light around them", () => {
    const face = skin((x, y) => (lips(x, y) ? 0.5 : 1))
    face.features = face.features.map((_, i) => (lips(i % size, Math.floor(i / size)) ? 1 : 0))
    liftShadows(face, [...tone], size)
    expect(redAt(face, 64, 64)).toBeCloseTo(0.5, 1)
  })

  it("keeps a brow that is not quite where the model has it", () => {
    const face = skin((x, y) => (Math.abs(x - 64) < 24 && Math.abs(y - 64) < 5 ? 0.3 : 1))
    face.features = face.features.map((_, i) => (lips(i % size, Math.floor(i / size) - 6) ? 1 : 0))
    liftShadows(face, [...tone], size)
    expect(redAt(face, 64, 60)).toBeLessThan(0.4)
  })

  it("leaves what is nearly black to the other half", () => {
    const face = skin((x) => (x < 64 ? 0.08 : 1))
    liftShadows(face, [...tone], size)
    expect(face.weight[64 * size + 20]).toBeLessThan(0.2)
    expect(face.weight[64 * size + 100]).toBeCloseTo(1, 1)
  })
})
