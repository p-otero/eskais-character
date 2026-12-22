// The head behind the face, which the face's landmarks say little about.
import type { PersonMask } from "../scan/detect.ts"
import type { Similarity } from "../scan/fit-face.ts"
import { add, clamp, dot, unit, type V3 } from "./vec.ts"

export interface SkullInput {
  positions: Float32Array
  /** Triangles of the head, without eyes and mouth. */
  head: ArrayLike<number>
  eyeMid: V3
  eyeDistance: number
  /** Where the photo shows hair. */
  mask: PersonMask
  image: { width: number; height: number }
  pose: Similarity
}

/** A face says little about the skull behind it: where the fitted one rises past the photo's hair, lower it. */
export function fitSkull(input: SkullInput) {
  const { positions, eyeMid, eyeDistance: d, mask, image, pose } = input
  const r = pose.rotation
  const centre: V3 = [0, eyeMid[1] + 0.35 * d, eyeMid[2] - 1.45 * d]
  const across = unit([r[0], 0, r[2]])
  const look = unit([r[6], 0, r[8]])
  const steps = 48
  const vertices = [...new Set(Array.from(input.head))]
  const measure = (side: number) =>
    Array.from({ length: steps }, (_, k) => {
      const theta = (k / (steps - 1)) * (Math.PI / 2)
      const ray: V3 = [across[0] * side * Math.sin(theta), Math.cos(theta), across[2] * side * Math.sin(theta)]
      const screen = [r[0] * ray[0] + r[1] * ray[1] + r[2] * ray[2], r[3] * ray[0] + r[4] * ray[1] + r[5] * ray[2]]
      const length = Math.hypot(screen[0]!, screen[1]!)
      let skull = 0
      for (const v of vertices) {
        const q: V3 = [
          positions[v * 3]! - centre[0],
          positions[v * 3 + 1]! - centre[1],
          positions[v * 3 + 2]! - centre[2],
        ]
        const [x, y] = [dot([r[0], r[1], r[2]], q), dot([r[3], r[4], r[5]], q)]
        const along = (x * screen[0]! + y * screen[1]!) / length
        if (along > skull && Math.abs(x * screen[1]! - y * screen[0]!) / length < 0.006) skull = along
      }
      let hair = 0
      for (let t = 0; t < 0.3; t += 0.001) {
        const p = add(centre, ray, t)
        const x = (pose.scale * dot([r[0], r[1], r[2]], p) + pose.translation[0]) / image.width
        const y = -(pose.scale * dot([r[3], r[4], r[5]], p) + pose.translation[1]) / image.height
        if (x < 0 || y < 0 || x >= 1 || y >= 1) return 0
        if (mask.data[Math.floor(y * mask.height) * mask.width + Math.floor(x * mask.width)]! > 127) hair = t * length
        else if (hair && t * length > hair + 0.03) break
      }
      return hair ? clamp(skull + 0.009 - hair, 0, 0.035) : 0
    })
  const sides = [-1, 1].map((side) => {
    const raw = measure(side)
    return raw.map((_, k) => {
      const near = raw.slice(Math.max(k - 4, 0), k + 5)
      return near.reduce((sum, value) => sum + value, 0) / near.length
    })
  })
  return (target: Float32Array) => {
    for (const v of vertices) {
      const q: V3 = [target[v * 3]! - centre[0], target[v * 3 + 1]! - centre[1], target[v * 3 + 2]! - centre[2]]
      const radius = Math.hypot(...q)
      const theta = Math.acos(clamp(q[1] / radius, -1, 1))
      if (theta > Math.PI / 2) continue
      const flat = unit([q[0], 0, q[2]])
      const w = 0.5 + 0.5 * dot(flat, across) * Math.min(theta / 0.3, 1)
      const at = Math.round((theta / (Math.PI / 2)) * (steps - 1))
      // The forehead and temples were fitted to the photo; the ears stay put too.
      const front = clamp((dot(flat, look) * Math.sin(theta) - 0.35) / 0.3, 0, 1)
      const low = clamp((Math.PI / 2 - theta) / 0.35, 0, 1)
      const cut = (sides[0]![at]! * (1 - w) + sides[1]![at]! * w) * (1 - front) * low
      for (let axis = 0; axis < 3; axis++) target[v * 3 + axis]! -= (q[axis]! / radius) * cut
    }
  }
}
