// Reads a likeness off a face photo, given the fitted head. Everything derived from pixels stays in the returned data.
import { evaluateShape, type AnnyModel } from "../model/anny.ts"
import { computeNormals, type Rgb } from "../model/color-space.ts"
import { hairlineSize, type Likeness } from "../model/likeness.ts"
import { headFrame, meshParts, paintRegions, Region } from "../model/regions.ts"
import { linearToSrgb, srgbToLinear, type RgbaImage } from "../scan/colors.ts"
import type { FaceDetection, PersonMask } from "../scan/detect.ts"
import type { FaceLandmarkMap, Similarity } from "../scan/fit-face.ts"
import type { EncodedImage, Pixels } from "./codec.ts"
import { readGlasses, glassesSize } from "./glasses.ts"
import { growHair } from "./grow.ts"
import { headCentre, headUv, textureSize } from "./head-map.ts"
import { photoLight } from "./light.ts"
import { coverage, type FaceParts } from "./parts.ts"
import { landmarkField } from "./shape.ts"
import { bakeSkin, projectSkin, unlight } from "./skin.ts"
import { fitSkull } from "./skull.ts"
import { clamp, type V3 } from "./vec.ts"

export interface CaptureInput {
  model: AnnyModel
  map: FaceLandmarkMap
  body: ArrayLike<number>
  /** The fitted face, its expression in the photo and where the head was. */
  face: ArrayLike<number>
  expression: Float32Array
  pose: Similarity
  detection: FaceDetection
  image: RgbaImage
  hair: PersonMask | null
  curly: boolean
  /** sRGB, as photographed. */
  colors: { hair: Rgb; brows: Rgb; beard: Rgb | null }
  parts: FaceParts
  encode: (pixels: Pixels, type: EncodedImage["type"]) => Promise<EncodedImage>
}

export interface Captured {
  likeness: Likeness
  /** sRGB, with the photo's light taken out. */
  colors: { skin: Rgb; hair: Rgb; brows: Rgb; beard: Rgb | null; top: Rgb | null }
}

/** Linear RGB to sRGB. */
const toRgb = (color: readonly number[]) => color.map(linearToSrgb) as Rgb
const toLinear = (color: Rgb) => color.map(srgbToLinear) as V3

/** Eyes are about 2.3 of their radii wide; less than that here, because the irises are found a little too far out. */
const turn = (value: number, limit: number) => Math.asin(clamp(value * 1.6, -limit, limit))

/** How far the irises sit from the middle between the eyes' corners. */
export function readGaze(landmarks: ArrayLike<number>, aspect: number): [number, number] {
  const at = (index: number) => [landmarks[index * 3]! * aspect, landmarks[index * 3 + 1]!] as const
  let [sideways, upwards] = [0, 0]
  for (const [left, right, iris] of [
    [33, 133, 468],
    [362, 263, 473],
  ] as const) {
    const [a, b, i] = [at(left), at(right), at(iris)]
    const [ux, uy] = [b[0] - a[0], b[1] - a[1]]
    const width = Math.hypot(ux, uy) || 1
    const [dx, dy] = [i[0] - (a[0] + b[0]) / 2, i[1] - (a[1] + b[1]) / 2]
    sideways += (dx * ux + dy * uy) / width / width / 2
    upwards += (dx * uy - dy * ux) / width / width / 2
  }
  return [turn(sideways, 0.4), turn(upwards - 0.04, 0.12)]
}

/** What the person wears, from the middle of the photo's bottom edge; null when the face reaches it. */
function readTop(image: RgbaImage, landmarks: ArrayLike<number>, neck: number): V3 | null {
  const top = Math.floor(Math.max((landmarks[152 * 3 + 1] ?? 1) * image.height + neck, image.height * 0.8))
  if (top > image.height - 12) return null
  const samples: V3[] = []
  for (let y = top; y < image.height; y += 2)
    for (let x = Math.floor(image.width * 0.3); x < image.width * 0.7; x += 2) {
      const at = (y * image.width + x) * 4
      samples.push([0, 1, 2].map((k) => srgbToLinear(image.data[at + k]!)) as V3)
    }
  return [0, 1, 2].map((k) => samples.map((s) => s[k]!).toSorted((a, b) => a - b)[samples.length >> 1]!) as V3
}

/** The colour of a thing under the photo's light. Lamps tint hair and cloth less than the correction for skin says. */
function relight(color: V3, gain: V3, share: number): V3 {
  const raw = color.map((value, k) => (value * gain[k]!) / Math.max(gain[k]!, 1) ** (1 - share)) as V3
  const peak = Math.max(...raw)
  return peak > 0.6 ? (raw.map((value) => (value * 0.6) / peak) as V3) : raw
}

/** No hair is blue or green, whatever the lamp made of a grey one. */
function relightHair(color: V3, gain: V3): V3 {
  const raw = relight(color, gain, 0.85)
  const green = Math.min(raw[1]!, raw[0]! * Math.min(color[1] / color[0], 0.97))
  return [raw[0]!, green, Math.min(raw[2]!, green * Math.min(color[2] / color[1], 0.96))]
}

export async function captureLikeness(input: CaptureInput): Promise<Captured> {
  const { model, map, body, face, expression, pose, detection, image, hair, parts: covers } = input
  const neutral = evaluateShape(model, { body, face })
  const posed = evaluateShape(model, { body, face, expression })
  const parts = meshParts(model, neutral.vertices)
  const fitted = headFrame(model, neutral.bones, neutral.vertices, parts)
  const unit = fitted.eyeDistance
  const below = (v: number, depth: number) => posed.vertices[v * 3 + 1]! < fitted.eyeMid[1] - depth * unit

  // The back of the head, the neck and the body stay as fitted.
  const anchors: number[][] = []
  for (let v = 0; v < model.vertexCount; v += 9) {
    const p = [0, 1, 2].map((axis) => posed.vertices[v * 3 + axis]!)
    const behind = p[2]! < fitted.eyeMid[2] - 2 * unit && v % 81 === 0
    if ((behind || below(v, 2.9)) && !below(v, 4) && Math.abs(p[0]!) < 2 * unit) anchors.push(p)
  }
  const { field } = landmarkField(posed.vertices, map, detection, pose, anchors)
  const head = Array.from({ length: model.vertexCount }, (_, v) => v).filter((v) => !below(v, 3.4))
  const moves = head.map((v) => field(posed.vertices[v * 3]!, posed.vertices[v * 3 + 1]!, posed.vertices[v * 3 + 2]!))
  const moved = (source: Float32Array) => {
    const out = new Float32Array(source)
    head.forEach((v, index) => {
      for (let axis = 0; axis < 3; axis++) out[v * 3 + axis]! += moves[index]![axis]!
    })
    return out
  }
  const photographed = moved(posed.vertices)
  const shown = moved(neutral.vertices)
  const bones = new Float32Array(neutral.bones)
  for (const name of ["eye.L", "eye.R"]) {
    const bone = model.boneLabels.indexOf(name) * 3
    const move = field(bones[bone]!, bones[bone + 1]!, bones[bone + 2]! + fitted.eyeRadius)
    for (let axis = 0; axis < 3; axis++) bones[bone + axis]! += move[axis]!
  }
  const frame = headFrame(model, bones, shown, parts)
  const { eyeMid, eyeDistance: d } = frame

  const triangles: number[] = []
  const rest: number[] = []
  for (let t = 0; t < model.faces.length; t += 3) {
    const ids = [model.faces[t]!, model.faces[t + 1]!, model.faces[t + 2]!]
    if (parts[ids[0]!] !== 0) continue
    ;(ids.every((v) => shown[v * 3 + 1]! > eyeMid[1] - 3 * d) ? triangles : rest).push(...ids)
  }
  const regions = paintRegions(model, shown, computeNormals(shown, model.faces), frame, parts)
  const scalp = Float32Array.from(regions, (region) => (region === Region.scalp ? 1 : 0))
  if (hair) {
    addSideburns(scalp, photographed, parts, hair, image, pose, eyeMid, d)
    const skull = fitSkull({
      positions: photographed,
      head: triangles,
      eyeMid,
      eyeDistance: d,
      image,
      mask: hair,
      pose,
    })
    skull(photographed)
    skull(shown)
  }

  const centre = headCentre(eyeMid, d)
  const uvs = new Float32Array(model.vertexCount * 2)
  const radii = new Float32Array(model.vertexCount)
  for (const v of head) {
    const [x, y, z] = [shown[v * 3]!, shown[v * 3 + 1]!, shown[v * 3 + 2]!]
    uvs.set(headUv(centre, x, y, z), v * 2)
    radii[v] = Math.hypot(x - centre[0], y - centre[1], z - centre[2])
  }
  const covered = coverage(covers, detection.landmarks, image.height)
  const projection = projectSkin({
    positions: photographed,
    normals: computeNormals(photographed, model.faces),
    uvs,
    radii,
    triangles,
    scalp,
    image,
    hair,
    covered,
    pose,
  })
  const tone = unlight(projection)
  const { gain } = photoLight(image, detection.landmarks, tone, (x, y) => covered(x, y) > 0.3)
  const skinTone = toRgb(tone.map((value, k) => value * gain[k]!))
  const box = textureSize / hairlineSize
  const hairline = Uint8Array.from({ length: hairlineSize ** 2 }, (_, i) => {
    const row = Math.floor(i / hairlineSize) * box + box / 2
    return Math.round(255 * projection.hairline[row * textureSize + (i % hairlineSize) * box + box / 2]!)
  })
  const baked = bakeSkin(projection, tone, gain)
  const encodeSkin = (data: Uint8ClampedArray<ArrayBuffer>) =>
    input.encode({ width: textureSize, height: textureSize, data }, "image/jpeg")
  const skin = { color: await encodeSkin(baked.color), normal: await encodeSkin(baked.normal) }

  const local = (x: number, y: number, z: number): V3 => [(x - eyeMid[0]) / d, (y - eyeMid[1]) / d, (z - eyeMid[2]) / d]
  const hairLinear = toLinear(input.colors.hair)
  let strands: Likeness["hair"] = null
  if (hair) {
    const grown = growHair({
      positions: photographed,
      faces: [...triangles, ...rest],
      head: triangles,
      scalp,
      eyeMid,
      eyeDistance: d,
      image,
      mask: hair,
      pose,
      color: hairLinear,
    })
    // The mask missed the hair the scan still found: the catalogue's style is the better guess.
    if (grown.covered > 0.15) {
      const { points, shades, layers, long } = grown
      for (let at = 0; at < points.length; at += 3) points.set(local(points[at]!, points[at + 1]!, points[at + 2]!), at)
      strands = { points, shades, layers, long, curly: input.curly }
    }
  }
  let glasses: Likeness["glasses"] = null
  const found = readGlasses({
    image,
    parts: covers,
    pose,
    positions: photographed,
    head: triangles,
    eyeMid,
    eyeDistance: d,
    eyeRadius: frame.eyeRadius,
    gain,
  })
  if (found) {
    const { texture, ...shape } = found
    glasses = {
      ...shape,
      image: await input.encode({ width: glassesSize * 2, height: glassesSize, data: texture }, "image/png"),
    }
  }

  const eyes = ["eye.L", "eye.R"].map((name) => model.boneLabels.indexOf(name) * 3)
  const top = readTop(image, detection.landmarks, pose.scale * 0.1)
  return {
    likeness: {
      vertices: Uint16Array.from(head),
      offsets: Float32Array.from({ length: head.length * 3 }, (_, k) => {
        const at = head[Math.floor(k / 3)]! * 3 + (k % 3)
        return (shown[at]! - neutral.vertices[at]!) / d
      }),
      uvs: Float32Array.from({ length: head.length * 2 }, (_, k) => uvs[head[k >> 1]! * 2 + (k % 2)]!),
      eyeOffsets: Float32Array.from(
        eyes.flatMap((bone) => [0, 1, 2].map((axis) => (bones[bone + axis]! - neutral.bones[bone + axis]!) / d)),
      ),
      expression,
      gaze: readGaze(detection.landmarks, image.width / image.height),
      tone: skinTone,
      hairline,
      hair: strands,
      glasses,
      skin,
    },
    colors: {
      skin: skinTone,
      hair: toRgb(relightHair(hairLinear, gain)),
      brows: toRgb(relightHair(toLinear(input.colors.brows), gain)),
      beard: input.colors.beard && toRgb(relightHair(toLinear(input.colors.beard), gain)),
      top: top && toRgb(relight(top, gain, 1)),
    },
  }
}

/** Sideburns grow in front of the painted scalp, wherever the photo shows hair beside the temples. */
function addSideburns(
  scalp: Float32Array,
  positions: Float32Array,
  parts: Uint8Array,
  hair: PersonMask,
  image: RgbaImage,
  { rotation: r, scale, translation }: Similarity,
  eyeMid: V3,
  d: number,
): void {
  for (let v = 0; v < scalp.length; v++) {
    const [x, y, z] = [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!]
    if (parts[v] !== 0 || Math.abs(x) < 0.75 * d || z > eyeMid[2] - 0.55 * d || z < eyeMid[2] - 1.6 * d) continue
    if (y < eyeMid[1] - 0.35 * d || y > eyeMid[1] + 1.2 * d) continue
    const px = (r[0] * x + r[1] * y + r[2] * z) * scale + translation[0]
    const py = -((r[3] * x + r[4] * y + r[5] * z) * scale + translation[1])
    const at = Math.floor((py / image.height) * hair.height) * hair.width + Math.floor((px / image.width) * hair.width)
    if ((hair.data[at] ?? 0) > 140) scalp[v] = 1
  }
}
