// Shapes the hair by comparing outlines: the catalogue styles of the photo's hair length are drawn over the fitted head
// in the photo's own pose, and the one whose visible hair best overlaps the photo's hair mask wins, with the volume and
// length that overlap most. Nothing is learned, so it doesn't depend on what the synthetic people look like.

import type { AnnyModel } from "../model/anny.ts"
import { computeNormals } from "../model/color-space.ts"
import {
  fitHair,
  hairCatalogue,
  neutralHairProportions,
  type HairAsset,
  type HairProportions,
  type HairShape,
} from "../model/hair.ts"
import { headFrame, meshParts, paintRegions, Region } from "../model/regions.ts"
import type { PersonMask } from "./detect.ts"
import type { Similarity } from "./fit-face.ts"
import type { HairOutline } from "./hair-outline.ts"

export interface HairFit {
  id: string
  proportions: HairProportions
  /** Overlap (intersection over union) of the drawn and the photographed hair, 0..1. */
  overlap: number
}

const volumes = [0.8, 1, 1.3, 1.7, 2.2]
/** An afro only grows outwards, so it can stand much further off the head than hair that hangs. */
const roundVolumes = [...volumes, 3, 4]
/** What a front photo can't show (a tail behind the head) has to beat a plain style by this much to be picked. */
const unseenPenalty: Partial<Record<HairShape, number>> = { updo: 0.08, braid: 0.08 }
const lengths = [0.7, 0.85, 1.15, 1.3]
/** Curls with at least this area (see HairOutline) stand off the head: an afro. Fewer are a short cut. */
const afroArea = 0.6
const gridSize = 160
/** Hair the segmenter missed has to stick out over at least this share of the scalp's area; hugging heads don't. */
const silhouetteShare = 0.47

interface Grid {
  width: number
  height: number
  depth: Float32Array
  /** 1 where the front-most surface is hair (or painted scalp). */
  hair: Uint8Array
}

/** Draws triangles into the grid, nearest first; `isHair` marks the pixels each triangle wins. */
function draw(grid: Grid, points: Float32Array, indices: ArrayLike<number>, isHair: (triangle: number) => boolean) {
  const { width, height, depth, hair } = grid
  for (let t = 0; t < indices.length; t += 3) {
    const a = (indices[t] ?? 0) * 3
    const b = (indices[t + 1] ?? 0) * 3
    const c = (indices[t + 2] ?? 0) * 3
    const ax = points[a] ?? 0
    const ay = points[a + 1] ?? 0
    const bx = points[b] ?? 0
    const by = points[b + 1] ?? 0
    const cx = points[c] ?? 0
    const cy = points[c + 1] ?? 0
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    if (Math.abs(area) < 1e-6) continue
    const x0 = Math.max(Math.ceil(Math.min(ax, bx, cx) - 0.5), 0)
    const x1 = Math.min(Math.floor(Math.max(ax, bx, cx) - 0.5), width - 1)
    const y0 = Math.max(Math.ceil(Math.min(ay, by, cy) - 0.5), 0)
    const y1 = Math.min(Math.floor(Math.max(ay, by, cy) - 0.5), height - 1)
    const value = isHair(t) ? 1 : 0
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5
        const py = y + 0.5
        const v = ((px - ax) * (cy - ay) - (py - ay) * (cx - ax)) / area
        const w = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) / area
        if (v < 0 || w < 0 || v + w > 1) continue
        const z = (points[a + 2] ?? 0) * (1 - v - w) + (points[b + 2] ?? 0) * v + (points[c + 2] ?? 0) * w
        const index = y * width + x
        if (z <= (depth[index] ?? 0)) continue
        depth[index] = z
        hair[index] = value
      }
  }
}

function overlapOf(hair: Uint8Array, mask: Uint8Array): number {
  let both = 0
  let either = 0
  for (let index = 0; index < mask.length; index++) {
    const a = hair[index] === 1
    const b = (mask[index] ?? 0) > 127
    if (a && b) both++
    if (a || b) either++
  }
  return either === 0 ? 1 : both / either
}

function resample(mask: PersonMask, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const sx = Math.min(Math.floor(((x + 0.5) * mask.width) / width), mask.width - 1)
      const sy = Math.min(Math.floor(((y + 0.5) * mask.height) / height), mask.height - 1)
      out[y * width + x] = mask.data[sy * mask.width + sx] ?? 0
    }
  return out
}

/** The fitted head without hair, drawn from the photo's viewpoint. */
export interface HeadView {
  person: { vertices: Float32Array; bones: Float32Array }
  bare: Grid
  project(points: Float32Array): Float32Array
}

/** `vertices` and `bones` are the fitted, unstylised person; `pose` maps them onto the photo (see fitFace). */
export function viewHead(
  model: AnnyModel,
  person: HeadView["person"],
  pose: Similarity,
  photo: { width: number; height: number },
): HeadView {
  const ratio = gridSize / Math.max(photo.width, photo.height)
  const width = Math.max(Math.round(photo.width * ratio), 1)
  const height = Math.max(Math.round(photo.height * ratio), 1)
  const project = (points: Float32Array): Float32Array => {
    const out = new Float32Array(points.length)
    const r = pose.rotation
    for (let index = 0; index < points.length; index += 3) {
      const x = points[index] ?? 0
      const y = points[index + 1] ?? 0
      const z = points[index + 2] ?? 0
      out[index] = (pose.scale * (r[0] * x + r[1] * y + r[2] * z) + pose.translation[0]) * ratio
      out[index + 1] = -(pose.scale * (r[3] * x + r[4] * y + r[5] * z) + pose.translation[1]) * ratio
      out[index + 2] = (pose.scale * (r[6] * x + r[7] * y + r[8] * z) + pose.translation[2]) * ratio
    }
    return out
  }
  const parts = meshParts(model, person.vertices)
  const frame = headFrame(model, person.bones, person.vertices, parts)
  const regions = paintRegions(model, person.vertices, computeNormals(person.vertices, model.faces), frame, parts)
  const bare: Grid = {
    width,
    height,
    depth: new Float32Array(width * height).fill(Number.NEGATIVE_INFINITY),
    hair: new Uint8Array(width * height),
  }
  const scalp = (t: number) =>
    regions[model.faces[t] ?? 0] === Region.scalp &&
    regions[model.faces[t + 1] ?? 0] === Region.scalp &&
    regions[model.faces[t + 2] ?? 0] === Region.scalp
  draw(bare, project(person.vertices), model.faces, scalp)
  return { person, bare, project }
}

/**
 * The hair mask for hair the segmenter misses (pale curls against the sky, drawn hair): where the person sticks out
 * around the bare head, plus the scalp. Null when nothing much does. `chinY` is normalised: below it are clothes.
 */
export function hairFromSilhouette({ bare }: HeadView, silhouette: PersonMask, chinY: number): PersonMask | null {
  const { width, height } = bare
  const person = resample(silhouette, width, height)
  const data = new Uint8Array(width * height)
  let outside = 0
  let scalp = 0
  for (let index = 0; index < data.length; index++) {
    if (bare.hair[index] === 1) scalp++
    // The fitted scalp can reach past the person, onto the background.
    if ((person[index] ?? 0) <= 127) continue
    const sticksOut = bare.depth[index] === Number.NEGATIVE_INFINITY && index / width < chinY * height
    if (sticksOut) outside++
    if (sticksOut || bare.hair[index] === 1) data[index] = 255
  }
  return outside < silhouetteShare * scalp ? null : { width, height, data }
}

export function fitHairToPhoto(
  asset: HairAsset,
  { person, bare, project }: HeadView,
  mask: PersonMask,
  outline: HairOutline & { curly: boolean },
): HairFit {
  if (outline.length === "none") return { id: "none", proportions: neutralHairProportions, overlap: 1 }
  const target = resample(mask, bare.width, bare.height)
  if (outline.length === "buzz")
    return { id: "buzz", proportions: neutralHairProportions, overlap: overlapOf(bare.hair, target) }

  const score = (id: string, proportions: HairProportions): HairFit => {
    const hair = fitHair(asset, id, person.vertices, { proportions })
    const grid = { ...bare, depth: bare.depth.slice(), hair: bare.hair.slice() }
    draw(grid, project(hair.positions), hair.indices, () => true)
    return { id, proportions, overlap: overlapOf(grid.hair, target) }
  }
  const penalty = new Map(hairCatalogue.map(({ id, shape }) => [id, unseenPenalty[shape] ?? 0]))
  const rank = (fit: HairFit) => fit.overlap - (penalty.get(fit.id) ?? 0)
  const byOverlap = (a: HairFit, b: HairFit) => rank(b) - rank(a)
  const afro = outline.curly && outline.length !== "long" && outline.area > afroArea
  const styles = hairCatalogue.filter(
    (style) =>
      style.asset !== null &&
      asset.styles.has(style.asset) &&
      (afro ? style.shape === "afro" : style.shape !== "afro" && style.length === outline.length),
  )
  const coarse = styles.map(
    (style) =>
      (style.shape === "afro" ? roundVolumes : volumes)
        .map((volume) => score(style.id, { volume, length: 1 }))
        .toSorted(byOverlap)[0]!,
  )
  const refined = coarse
    .toSorted(byOverlap)
    .slice(0, 3)
    .flatMap((fit) => [fit, ...lengths.map((length) => score(fit.id, { ...fit.proportions, length }))])
  return refined.toSorted(byOverlap)[0]!
}
