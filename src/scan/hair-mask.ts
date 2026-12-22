// The photo's hair, from two segmenters that miss different things: the hair one loses fair, white and shaded hair, the
// parts one loses loose ends. A long beard is skin to the parts one, which tells it from the hair beside it.

import { smoothstep } from "../likeness/vec.ts"
import { partAt, partClass, type FaceParts } from "../likeness/parts.ts"
import { faceIndex } from "./colors.ts"
import type { PersonMask } from "./detect.ts"

/** Where a beard can be, in face heights below the top of the forehead and face widths from its middle. */
const beardFrom = 0.66
const beardReach = 0.62
const maxSide = 512

export interface HairMasks {
  /** The head's, without the beard. */
  hair: PersonMask
  beard: PersonMask
}

/** `parts` is read on a crop wide enough for the hair, `landmarks` are normalised. */
export function readHairMasks(
  segmented: PersonMask | null,
  parts: FaceParts,
  landmarks: ArrayLike<number>,
  photo: { width: number; height: number },
): HairMasks {
  // The segmenters read 512 and 256 pixels: a finer grid would only cost time.
  const scale = Math.min(1, maxSide / Math.max(photo.width, photo.height))
  const width = Math.round(photo.width * scale)
  const height = Math.round(photo.height * scale)
  const segmentedAt = (x: number, y: number) => {
    if (!segmented) return 0
    const row = Math.floor(((y + 0.5) / height) * segmented.height)
    return segmented.data[row * segmented.width + Math.floor(((x + 0.5) / width) * segmented.width)]! / 255
  }
  const at = (index: number) =>
    [(landmarks[index * 3] ?? 0) * photo.width, (landmarks[index * 3 + 1] ?? 0) * photo.height] as const
  const [top, chin, left, right] = [
    at(faceIndex.foreheadTop),
    at(faceIndex.chin),
    at(faceIndex.faceLeft),
    at(faceIndex.faceRight),
  ]
  const faceHeight = Math.max(Math.hypot(chin[0] - top[0], chin[1] - top[1]), 1)
  const faceWidth = Math.max(Math.hypot(right[0] - left[0], right[1] - left[1]), 1)
  const down = [(chin[0] - top[0]) / faceHeight, (chin[1] - top[1]) / faceHeight] as const
  const hair = new Uint8Array(width * height)
  const beard = new Uint8Array(width * height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [px, py] = [((x + 0.5) / width) * photo.width, ((y + 0.5) / height) * photo.height]
      const part = (kind: number) => partAt(parts, kind, px, py)
      const own = part(partClass.hair)
      const segmentedHair = segmentedAt(x, y)
      if (own === 0 && segmentedHair === 0 && part(partClass.face) === 0) continue
      const loose = segmentedHair && segmentedHair * (1 - smoothstep(0.85, 0.98, part(partClass.background)))
      const [dx, dy] = [px - chin[0], py - chin[1]]
      const low = 1 + (dx * down[0] + dy * down[1]) / faceHeight
      const aside = Math.abs(dx * down[1] - dy * down[0]) / faceWidth
      const bearded = low > beardFrom && aside < beardReach && own < 0.5
      const index = y * width + x
      hair[index] = Math.round(255 * (bearded ? own : Math.max(own, loose)))
      if (bearded)
        beard[index] = Math.round(
          255 *
            Math.max(
              loose * (1 - Math.max(part(partClass.body), part(partClass.clothes))),
              low > 1 ? part(partClass.face) : 0,
            ),
        )
    }
  return { hair: { width, height, data: hair }, beard: { width, height, data: beard } }
}
