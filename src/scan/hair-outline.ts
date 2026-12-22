// How much hair there is and how far down it hangs, measured on the photo's mask in the face's own axes, so a tilted
// or distant head reads the same. The outline fit (fit-hair.ts) then only chooses among styles of that length.

import { faceIndex } from "./colors.ts"
import type { PersonMask } from "./detect.ts"
import type { HairLength } from "../model/hair.ts"

export interface HairOutline {
  length: HairLength
  /** Hair area over the face's width × height. */
  area: number
}

/**
 * `crown`: a head with hair over less of its arch than this is bald, whatever is left at the sides. `buzz`: hair area
 * under which it is too thin for a cut. `short`, `medium`: how low the hair hangs beside the face, 0 at the top of the
 * forehead and 1 at the chin.
 */
export const outlineThresholds = { crown: 0.6, sparse: 0.5, buzz: 0.2, short: 0.575, medium: 1.2 }

/** Share of the face's width a row of hair beside the face needs to count: loose strands and noise don't. */
const rowShare = 0.06
const rowStep = 0.05
const maxReach = 2
/** Rows without hair that end a side: what comes lower is a collar or a shadow. */
const rowGap = 3

function hangsTo(side: Float32Array): number {
  let last = -1
  for (const [row, share] of side.entries()) {
    if (share > rowShare) last = row
    else if (row - last > rowGap) break
  }
  return last
}

/** `landmarks` are normalised (x, y, z per point), `photo` is their picture's size. */
export function readHairOutline(
  mask: PersonMask,
  landmarks: ArrayLike<number>,
  photo: { width: number; height: number },
): HairOutline {
  const point = (index: number) =>
    [(landmarks[index * 3] ?? 0) * photo.width, (landmarks[index * 3 + 1] ?? 0) * photo.height] as const
  const top = point(faceIndex.foreheadTop)
  const chin = point(faceIndex.chin)
  const left = point(faceIndex.faceLeft)
  const right = point(faceIndex.faceRight)
  const faceHeight = Math.max(Math.hypot(chin[0] - top[0], chin[1] - top[1]), 1)
  const down = [(chin[0] - top[0]) / faceHeight, (chin[1] - top[1]) / faceHeight] as const
  const across = [down[1], -down[0]] as const
  const faceWidth = Math.max(Math.abs((right[0] - left[0]) * across[0] + (right[1] - left[1]) * across[1]), 1)
  const cell = [photo.width / mask.width, photo.height / mask.height] as const
  const cellArea = (cell[0] * cell[1]) / (faceWidth * faceHeight)

  let area = 0
  const rows = [0, 1].map(() => new Float32Array(Math.round(maxReach / rowStep)))
  for (let y = 0; y < mask.height; y++)
    for (let x = 0; x < mask.width; x++) {
      if ((mask.data[y * mask.width + x] ?? 0) <= 127) continue
      area += cellArea
      const dx = (x + 0.5) * cell[0] - top[0]
      const dy = (y + 0.5) * cell[1] - top[1]
      const row = Math.floor((dx * down[0] + dy * down[1]) / faceHeight / rowStep)
      const side = rows[dx * across[0] + dy * across[1] < 0 ? 0 : 1]!
      if (row >= 0 && row < side.length) side[row] = (side[row] ?? 0) + cellArea / rowStep
    }
  const reach = Math.max(...rows.map(hangsTo)) * rowStep

  // Rays from the middle of the forehead over the top of the head, 20° to 160°.
  const origin = [top[0] + down[0] * faceHeight * 0.25, top[1] + down[1] * faceHeight * 0.25] as const
  const angles = Array.from({ length: 15 }, (_, k) => ((20 + k * 10) * Math.PI) / 180)
  const crossed = angles.filter((angle) => {
    const ray = [
      across[0] * Math.cos(angle) - down[0] * Math.sin(angle),
      across[1] * Math.cos(angle) - down[1] * Math.sin(angle),
    ] as const
    let hits = 0
    for (let radius = 0.2; radius < 1.2; radius += 0.02) {
      const x = Math.floor((origin[0] + ray[0] * radius * faceHeight) / cell[0])
      const y = Math.floor((origin[1] + ray[1] * radius * faceHeight) / cell[1])
      if (x >= 0 && y >= 0 && x < mask.width && y < mask.height && (mask.data[y * mask.width + x] ?? 0) > 127) hits++
    }
    return hits >= 2
  })
  const crown = crossed.length / angles.length

  const { sparse, buzz, short, medium } = outlineThresholds
  if (crown < outlineThresholds.crown && area < sparse) return { length: "none", area }
  if (area < buzz) return { length: "buzz", area }
  return { length: reach < short ? "short" : reach < medium ? "medium" : "long", area }
}
