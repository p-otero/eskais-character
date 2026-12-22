// What covers the face (glasses, hands, clothes), from the multiclass segmenter's masks on a crop around it.

/** Close for what covers the face, wide for all of the head's hair. */
export const cropReach = { face: 1.35, head: 2.4 } as const

export const partClass = { background: 0, hair: 1, body: 2, face: 3, clothes: 4, other: 5 } as const

export interface FaceParts {
  /** The crop, in the photo's pixels. */
  left: number
  top: number
  side: number
  size: number
  /** Confidence per class, 0..1, `size` squared each. */
  classes: Float32Array[]
}

export function partAt(parts: FaceParts, kind: number, x: number, y: number): number {
  const [px, py] = [
    ((x - parts.left) / parts.side) * parts.size - 0.5,
    ((y - parts.top) / parts.side) * parts.size - 0.5,
  ]
  const [x0, y0] = [Math.floor(px), Math.floor(py)]
  if (x0 < 0 || y0 < 0 || x0 >= parts.size - 1 || y0 >= parts.size - 1) return 0
  const data = parts.classes[kind]!
  const at = (cx: number, cy: number) => data[cy * parts.size + cx]!
  const [tx, ty] = [px - x0, py - y0]
  return (
    (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) +
    (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty
  )
}

/** The square around a face that the segmenter reads, in pixels; `reach` is its side in face sizes. */
export function faceCrop(landmarks: ArrayLike<number>, width: number, height: number, reach: number) {
  const at = (index: number) => [(landmarks[index * 3] ?? 0) * width, (landmarks[index * 3 + 1] ?? 0) * height] as const
  const [top, chin, left, right] = [at(10), at(152), at(234), at(454)]
  const side =
    Math.max(Math.hypot(top[0] - chin[0], top[1] - chin[1]), Math.hypot(left[0] - right[0], left[1] - right[1])) * reach
  return {
    left: (left[0] + right[0] + top[0] + chin[0]) / 4 - side / 2,
    top: (top[1] + chin[1]) / 2 - side / 2,
    side,
  }
}

const around = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [0, -2.2],
] as const

/** How sure it is, 0..1, that something other than the face's own skin shows at a photo pixel. */
export function coverage(parts: FaceParts, landmarks: ArrayLike<number>, photoHeight: number) {
  const jaw = (((landmarks[152 * 3 + 1] ?? 1) + (landmarks[17 * 3 + 1] ?? 1)) / 2) * photoHeight
  // A little wider than the mask, for a frame's soft edge and the shadow under it.
  const spread = (parts.side / parts.size) * 1.6
  return (x: number, y: number): number => {
    let most = 0
    for (const [dx, dy] of around) {
      const [px, py] = [x + dx * spread, y + dy * spread]
      most = Math.max(most, partAt(parts, partClass.other, px, py), partAt(parts, partClass.clothes, px, py))
      // Body skin above the jaw is a hand.
      if (y < jaw) most = Math.max(most, partAt(parts, partClass.body, px, py) - 0.15)
    }
    return most
  }
}
