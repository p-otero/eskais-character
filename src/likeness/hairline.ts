// The map of where the scalp is under hair, which the skin's texture darkens.
import { hairlineSize } from "../model/likeness.ts"
import { guidePoints } from "./grow.ts"
import { headUv, textureSize } from "./head-map.ts"
import { blur, smoothstep, type V3 } from "./vec.ts"

const side = hairlineSize

/** The texture's hairline at the size the likeness keeps. */
export function smallHairline(hairline: Float32Array): Uint8Array {
  const box = textureSize / side
  return Uint8Array.from({ length: side ** 2 }, (_, i) => {
    const row = Math.floor(i / side) * box + box / 2
    return Math.round(255 * hairline[row * textureSize + (i % side) * box + box / 2]!)
  })
}

/** Where no strand took root, a scalp painted as if one had would show as a stain. */
export function clearBald(hairline: Uint8Array, strands: Float32Array, centre: V3): void {
  const roots = new Float32Array(side ** 2)
  for (let at = 0; at < strands.length; at += guidePoints * 3) {
    const [u, v] = headUv(centre, strands[at]!, strands[at + 1]!, strands[at + 2]!)
    const [x, y] = [Math.floor(u * side), Math.floor(v * side)]
    if (x >= 0 && y >= 0 && x < side && y < side) roots[y * side + x]!++
  }
  const near = blur(roots, side, side, 3)
  const rooted = Array.from(near)
    .filter((value) => value > 0.01)
    .toSorted((a, b) => a - b)
  const usual = rooted[rooted.length >> 1] ?? 1
  for (let i = 0; i < hairline.length; i++) hairline[i]! *= smoothstep(0.15, 0.55, near[i]! / usual)
}
