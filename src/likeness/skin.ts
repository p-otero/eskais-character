// The head's skin from the photo: projected onto the fitted head, its lighting divided out, and what the photo doesn't
// show filled from the other half of the face, then from the skin around it.
import { linearToSrgb, srgbToLinear, type RgbaImage } from "../scan/colors.ts"
import type { PersonMask } from "../scan/detect.ts"
import type { Similarity } from "../scan/fit-face.ts"
import { rasterTriangle, textureSize, uvSpan, widestEdge } from "./head-map.ts"
import { liftShadows } from "./shadows.ts"
import { fill, fitLight, harmonics } from "./texture-fill.ts"
import { blur, clamp, luminance, smoothstep, type V3 } from "./vec.ts"

export interface ProjectionInput {
  /** The head as it was in the photo, with its expression. */
  positions: Float32Array
  normals: Float32Array
  /** Texture coordinates and distance from the texture's centre, per vertex. */
  uvs: Float32Array
  radii: Float32Array
  triangles: ArrayLike<number>
  /** 1 where the hair grows from, per vertex. */
  scalp: Float32Array
  /** 1 on lips, brows, eyes and beard, per vertex. */
  features: Float32Array
  image: RgbaImage
  hair: PersonMask | null
  /** 1 where something that is not the face's skin hides it, by photo pixel. */
  covered: (x: number, y: number) => number
  pose: Similarity
}

export interface Projection {
  /** Linear RGB as photographed. */
  color: Float32Array
  /** How far each texel can be trusted to be this face's skin. */
  weight: Float32Array
  /** Normals as the camera saw them. */
  normal: Float32Array
  /** 1 where the scalp is under hair. */
  hairline: Float32Array
  /** 1 where lips, brows, eyes or a beard are meant to differ from the skin. */
  features: Float32Array
}

const size = textureSize
const pixels = size * size

/** Reads the photo into the head's texture. */
export function projectSkin(input: ProjectionInput): Projection {
  const { positions, normals, uvs, radii, triangles, image, hair, pose } = input
  const r = pose.rotation
  const count = positions.length / 3
  const camera = new Float32Array(count * 3)
  const facing = new Float32Array(count * 3)
  for (let v = 0; v < count; v++)
    for (let axis = 0; axis < 3; axis++) {
      const turn = (of: Float32Array) =>
        r[axis * 3]! * of[v * 3]! + r[axis * 3 + 1]! * of[v * 3 + 1]! + r[axis * 3 + 2]! * of[v * 3 + 2]!
      camera[v * 3 + axis] = turn(positions) * pose.scale + pose.translation[axis]!
      facing[v * 3 + axis] = turn(normals)
    }

  const depth = new Float32Array(image.width * image.height).fill(Number.NEGATIVE_INFINITY)
  const onPhoto = (v: number) => [camera[v * 3]!, -camera[v * 3 + 1]!] as const
  for (let t = 0; t < triangles.length; t += 3) {
    const [i, j, k] = [triangles[t]!, triangles[t + 1]!, triangles[t + 2]!]
    rasterTriangle(onPhoto(i), onPhoto(j), onPhoto(k), image.width, image.height, (pixel, a, b, c) => {
      const z = camera[i * 3 + 2]! * a + camera[j * 3 + 2]! * b + camera[k * 3 + 2]! * c
      if (z > depth[pixel]!) depth[pixel] = z
    })
  }

  const color = new Float32Array(pixels * 3)
  const weight = new Float32Array(pixels)
  const normal = new Float32Array(pixels * 3)
  const hairline = new Float32Array(pixels)
  const features = new Float32Array(pixels)
  const covered = new Float32Array(pixels).fill(1)
  const facingPhoto = new Float32Array(pixels)
  // The mouth's and sockets' insides lie under the skin and must not paint over it.
  const outermost = new Float32Array(pixels)
  const linear = Float32Array.from({ length: 256 }, (_, value) => srgbToLinear(value))
  const onTexture = (v: number) => [uvs[v * 2]! * size, uvs[v * 2 + 1]! * size] as const
  for (let t = 0; t < triangles.length; t += 3) {
    const [i, j, k] = [triangles[t]!, triangles[t + 1]!, triangles[t + 2]!]
    if (uvSpan(uvs, i, j, k) > widestEdge) continue
    rasterTriangle(onTexture(i), onTexture(j), onTexture(k), size, size, (pixel, a, b, c) => {
      const mix = (of: Float32Array, axis: number) =>
        of[i * 3 + axis]! * a + of[j * 3 + axis]! * b + of[k * 3 + axis]! * c
      const radius = radii[i]! * a + radii[j]! * b + radii[k]! * c
      if (radius <= outermost[pixel]!) return
      outermost[pixel] = radius
      weight[pixel] = 0
      facingPhoto[pixel] = 0
      hairline[pixel] = input.scalp[i]! * a + input.scalp[j]! * b + input.scalp[k]! * c
      features[pixel] = input.features[i]! * a + input.features[j]! * b + input.features[k]! * c
      const n: V3 = [mix(facing, 0), mix(facing, 1), mix(facing, 2)]
      const length = Math.hypot(...n) || 1
      const front = n[2] / length
      for (let axis = 0; axis < 3; axis++) normal[pixel * 3 + axis] = n[axis]! / length
      const [x, y, z] = [mix(camera, 0) - 0.5, -mix(camera, 1) - 0.5, mix(camera, 2)]
      const [x0, y0] = [Math.floor(x), Math.floor(y)]
      if (x0 < 1 || y0 < 1 || x0 >= image.width - 2 || y0 >= image.height - 2) return
      if (z < depth[Math.round(y) * image.width + Math.round(x)]! - 0.006 * pose.scale) return
      const [tx, ty] = [x - x0, y - y0]
      for (let channel = 0; channel < 3; channel++) {
        const at = (px: number, py: number) => linear[image.data[(py * image.width + px) * 4 + channel]!]!
        color[pixel * 3 + channel] =
          (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) +
          (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty
      }
      const hairy = hair
        ? hair.data[
            Math.floor((y / image.height) * hair.height) * hair.width + Math.floor((x / image.width) * hair.width)
          ]! / 255
        : 0
      // Hair on the lower face is a beard, and belongs to the skin.
      const beard = Math.hypot((pixel % size) / size - 0.5, pixel / pixels - 0.5) < 0.17 && pixel / pixels > 0.5
      // Where the photo shows the hairline, that is where the scalp's colour ends.
      if (hair) {
        covered[pixel] = smoothstep(0.2, 0.6, hairy)
        facingPhoto[pixel] = smoothstep(0.15, 0.7, front)
      }
      weight[pixel] =
        (1 - smoothstep(0.1, 0.35, input.covered(x, y))) *
        smoothstep(0.3, 0.65, front) *
        (beard ? 1 : 1 - smoothstep(0.15, 0.5, hairy))
    })
  }
  for (let i = 0; i < pixels; i++) {
    if (hairline[i] === 0) continue
    const own = facingPhoto[i]!
    const mirrored = i - (i % size) + size - 1 - (i % size)
    // The side turned away from the camera takes the hairline of the other; what neither shows is under hair.
    const other = facingPhoto[mirrored]! > own ? facingPhoto[mirrored]! * (1 - own) : 0
    hairline[i]! *= covered[i]! * own + covered[mirrored]! * other + (1 - own - other)
  }
  return { color, weight, normal, hairline, features }
}

/** Divides the photo's light out of the projected colour, in place, and returns the skin's own: its median. */
export function unlight({ color, weight, normal }: Projection): V3 {
  // Feathered, so no patch of the photo ends in a line.
  const soft = blur(weight, size, size, 7)
  for (let i = 0; i < pixels; i++) weight[i]! *= smoothstep(0.45, 0.95, soft[i]!)
  // Brightness only: per channel it would also divide out the blood in a nose or a cheek.
  const brightness = weight.map(
    (_, i) => 0.2126 * color[i * 3]! + 0.7152 * color[i * 3 + 1]! + 0.0722 * color[i * 3 + 2]!,
  )
  const light = fitLight(normal, brightness, weight)
  // Lit from the side, a dark photo's fit can be black straight ahead; dividing by that would leave hard edges.
  let shown = 0
  let total = 0
  for (let i = 0; i < pixels; i++) {
    shown += brightness[i]! * weight[i]!
    total += weight[i]!
  }
  const front = Math.max(
    harmonics(0, 0, 1).reduce((sum, y, k) => sum + y * light[k]!, 0),
    (0.6 * shown) / Math.max(total, 1),
    1e-4,
  )
  for (let i = 0; i < pixels; i++) {
    if (weight[i]! <= 0) continue
    const y = harmonics(normal[i * 3]!, normal[i * 3 + 1]!, normal[i * 3 + 2]!)
    const shade = y.reduce((sum, yk, j) => sum + yk * light[j]!, 0) / front
    for (let k = 0; k < 3; k++) color[i * 3 + k]! /= clamp(shade, 0.35, 2.2) ** 0.9
  }
  return [0, 1, 2].map((k) => {
    const values: number[] = []
    for (let i = 0; i < pixels; i += 11) if (weight[i]! > 0.9) values.push(color[i * 3 + k]!)
    values.sort((p, q) => p - q)
    return values[Math.floor(values.length * 0.55)] ?? 0.4
  }) as V3
}

/** Outside the face oval only skin-coloured texels count: the rest is a collar, hair or background. */
function dropStrangers({ color, weight }: Projection, tone: V3): void {
  for (let i = 0; i < pixels; i++) {
    const [u, v] = [(i % size) / size - 0.5, Math.floor(i / size) / size - 0.48]
    // The chin and the jaw reach further out, and a beard there is as unlike the skin as a collar.
    const face = v > 0 && Math.abs(u) < 0.15 ? 0.165 : 0.13
    if (weight[i]! <= 0 || Math.hypot(u, v) < face) continue
    const logs = [0, 1, 2].map((k) => Math.log((color[i * 3 + k]! + 0.004) / (tone[k]! + 0.004)))
    const mean = (logs[0]! + logs[1]! + logs[2]!) / 3
    const chroma = Math.max(...logs.map((value) => Math.abs(value - mean)))
    weight[i]! *= (1 - smoothstep(0.18, 0.32, chroma)) * (1 - smoothstep(0.5, 0.85, Math.abs(mean)))
  }
}

/** What one half of the face lacks comes from the other; far from the face, plain skin. */
function complete({ color, weight }: Projection, tone: V3) {
  const out = new Float32Array(color)
  const known = new Float32Array(weight)
  for (let i = 0; i < pixels; i++) {
    const j = i - (i % size) + size - 1 - (i % size)
    const w = weight[i]!
    const other = weight[j]! * (1 - w)
    if (other > 0) {
      for (let k = 0; k < 3; k++) out[i * 3 + k] = (color[i * 3 + k]! * w + color[j * 3 + k]! * other) / (w + other)
      known[i] = Math.min(w + other, 1)
    }
    const radius = Math.hypot((i % size) / size - 0.5, Math.floor(i / size) / size - 0.5) * 2
    const plain = smoothstep(0.52, 0.72, radius)
    const own = known[i]! * (1 - plain)
    const total = own + plain * 0.6
    if (total <= 0) continue
    for (let k = 0; k < 3; k++) out[i * 3 + k] = (out[i * 3 + k]! * own + tone[k]! * plain * 0.6) / total
    known[i] = total
  }
  return { color: out, known }
}

/** A highlight is the lamp, not the skin: past a point brighter texels are held back and lose the lamp's colour. */
function holdHighlights(color: Float32Array, gain: V3, lit: V3): void {
  const usual = luminance(lit)
  for (let i = 0; i < pixels; i++) {
    const at = i * 3
    for (let k = 0; k < 3; k++) color[at + k]! *= gain[k]!
    const over = (0.2126 * color[at]! + 0.7152 * color[at + 1]! + 0.0722 * color[at + 2]!) / usual
    if (over <= 1.15) continue
    const held = (1.15 + 0.35 * (1 - Math.exp(-(over - 1.15) / 0.35))) / over
    const pale = clamp((over - 1.15) / 1.2, 0, 0.8)
    for (let k = 0; k < 3; k++) color[at + k] = color[at + k]! * held * (1 - pale) + lit[k]! * over * held * pale
  }
}

function readChannel(color: Float32Array, k: number): Float32Array {
  const out = new Float32Array(pixels)
  for (let i = 0; i < pixels; i++) out[i] = color[i * 3 + k]!
  return out
}

/** Faces are symmetric and lamps are not: what differs slowly between the halves is light left over. */
function balance(color: Float32Array, lit: V3): void {
  const usual = luminance(lit)
  const slow = [0, 1, 2].map((k) => blur(readChannel(color, k), size, size, 22))
  const bright = slow[0]!.map((red, i) => 0.2126 * red + 0.7152 * slow[1]![i]! + 0.0722 * slow[2]![i]!)
  for (let i = 0; i < pixels; i++) {
    const other = i - (i % size) + size - 1 - (i % size)
    const even = (bright[i]! + bright[other]!) / 2
    const relit = (even / Math.max(bright[i]!, 1e-4)) ** 0.85 * (usual / Math.max(even, 1e-4)) ** 0.3
    for (let k = 0; k < 3; k++) {
      const tint = (lit[k]! / usual) * (bright[i]! / Math.max(slow[k]![i]!, 1e-4))
      color[i * 3 + k]! *= relit * clamp(tint, 0.3, 3) ** 0.75
    }
  }
}

/** Fine relief as a tangent-space normal map: pores and wrinkles are darker than the skin around them. */
function relief(color: Float32Array, known: Float32Array): Uint8ClampedArray<ArrayBuffer> {
  const level = known.map((_, i) =>
    Math.log(0.2126 * color[i * 3]! + 0.7152 * color[i * 3 + 1]! + 0.0722 * color[i * 3 + 2]! + 0.01),
  )
  const around = blur(level, size, size, 3)
  const height = level.map((value, i) => clamp(value - around[i]!, -0.3, 0.3) * known[i]!)
  const out = new Uint8ClampedArray(pixels * 4)
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = y * size + x
      const nx = x > 0 && x < size - 1 ? (height[i - 1]! - height[i + 1]!) * reliefDepth : 0
      const ny = y > 0 && y < size - 1 ? (height[i + size]! - height[i - size]!) * reliefDepth : 0
      const length = Math.sqrt(nx * nx + ny * ny + 1)
      out[i * 4] = 127.5 + (127.5 * nx) / length
      out[i * 4 + 1] = 127.5 + (127.5 * ny) / length
      out[i * 4 + 2] = 127.5 + 127.5 / length
      out[i * 4 + 3] = 255
    }
  return out
}

const reliefDepth = 1.6

export interface BakedSkin {
  /** sRGB RGBA, `textureSize` squared, top row first. */
  color: Uint8ClampedArray<ArrayBuffer>
  normal: Uint8ClampedArray<ArrayBuffer>
}

/** `tone` is what `unlight` returned, `gain` the photo's light correction. */
export function bakeSkin(projection: Projection, tone: V3, gain: V3): BakedSkin {
  dropStrangers(projection, tone)
  liftShadows(projection, tone, size)
  const { color, known } = complete(projection, tone)
  const lit = tone.map((value, k) => value * gain[k]!) as V3
  holdHighlights(color, gain, lit)
  const filled = fill(color, known, size)
  balance(filled, lit)
  // Blood and melanin only ever take green and blue away; the rest is the lamp's.
  const usual = luminance(lit)
  for (let i = 0; i < pixels; i++) {
    const at = i * 3
    // Coloured light leaves tints that skin doesn't have; spots and wrinkles differ in brightness, not in hue.
    const bright = 0.2126 * filled[at]! + 0.7152 * filled[at + 1]! + 0.0722 * filled[at + 2]!
    const plain = 0.55 * (1 - projection.features[i]!)
    for (let k = 0; k < 3; k++) filled[at + k] = filled[at + k]! * (1 - plain) + ((lit[k]! * bright) / usual) * plain
    filled[at + 1] = Math.min(filled[at + 1]!, filled[at]! * 0.97)
    filled[at + 2] = Math.min(filled[at + 2]!, Math.max(filled[at + 1]! * 1.02, filled[at]! * 0.3))
  }
  const out = new Uint8ClampedArray(pixels * 4)
  for (let i = 0; i < pixels; i++) {
    for (let k = 0; k < 3; k++) out[i * 4 + k] = linearToSrgb(filled[i * 3 + k]!)
    out[i * 4 + 3] = 255
  }
  return { color: out, normal: relief(filled, known) }
}
