// Reads a likeness off a face photo, given the fitted head. Everything derived from pixels stays in the returned data.
import { evaluateShape, type AnnyModel } from "../model/anny.ts"
import { computeNormals, type Rgb } from "../model/color-space.ts"
import type { Likeness } from "../model/likeness.ts"
import { headFrame, meshParts, paintRegions, Region, targetVectors, type HeadFrame } from "../model/regions.ts"
import { hairColor, linearToSrgb, srgbToLinear, type RgbaImage } from "../scan/colors.ts"
import type { FaceDetection, PersonMask } from "../scan/detect.ts"
import type { FaceLandmarkMap, Similarity } from "../scan/fit-face.ts"
import type { EncodedImage, Pixels } from "./codec.ts"
import { readGlasses, glassesSize } from "./glasses.ts"
import { growBeard } from "./beard.ts"
import { growHair } from "./grow.ts"
import { clearBald, smallHairline } from "./hairline.ts"
import { headCentre, headUv, textureSize } from "./head-map.ts"
import { photoLight } from "./light.ts"
import { measureJaw } from "./mouth.ts"
import { coverage, type FaceParts } from "./parts.ts"
import { landmarkField } from "./shape.ts"
import { bakeSkin, projectSkin, unlight } from "./skin.ts"
import { fitSkull } from "./skull.ts"
import { clamp, luminance, smoothstep, type V3 } from "./vec.ts"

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
  beard: PersonMask
  curly: boolean
  /** sRGB, as photographed. */
  colors: { eyes: Rgb; hair: Rgb; brows: Rgb; beard: Rgb | null }
  parts: FaceParts
  encode: (pixels: Pixels, type: EncodedImage["type"]) => Promise<EncodedImage>
}

export interface Captured {
  likeness: Likeness
  /** sRGB, with the photo's light taken out. */
  colors: { skin: Rgb; eyes: Rgb; hair: Rgb; brows: Rgb; beard: Rgb | null; top: Rgb | null }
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

/** The far half of a turned face shows little of its expression, so it takes the near half's. */
function evenExpression(model: AnnyModel, expression: Float32Array, pose: Similarity, bones: Float32Array) {
  const toLeft = pose.rotation[6] * Math.sign(bones[model.boneLabels.indexOf("eye.L") * 3]!)
  const share = smoothstep(0.2, 0.5, Math.abs(toLeft))
  const [near, far] = toLeft > 0 ? ["Left", "Right"] : ["Right", "Left"]
  const out = new Float32Array(expression)
  model.facialActionLabels.forEach((label, index) => {
    if (!label.endsWith(far!)) return
    const twin = model.facialActionLabels.indexOf(label.slice(0, -far!.length) + near!)
    if (twin >= 0) out[index] = expression[index]! * (1 - share) + expression[twin]! * share
  })
  return out
}

/** The colour of a thing under the photo's light. Lamps tint hair and cloth less than the correction for skin says. */
function relight(color: V3, gain: V3, share: number): V3 {
  const raw = color.map((value, k) => (value * gain[k]!) / Math.max(gain[k]!, 1) ** (1 - share)) as V3
  const peak = Math.max(...raw)
  return peak > 0.6 ? (raw.map((value) => (value * 0.6) / peak) as V3) : raw
}

/** No hair is blue or green, whatever the lamp made of a grey one. */
function relightHair(color: V3, full: V3): V3 {
  // A face in deep shade needs a strong correction; black hair beside it would come out grey.
  const strong = Math.max(luminance(full) / 3, 1) ** -0.5
  const gain = full.map((value) => value * strong) as V3
  const colorless = 1 - smoothstep(0.2, 0.6, 1 - Math.min(...color) / Math.max(...color))
  // Skin is held to how bright skin gets; hair that is lighter still, white or blond, is not grey for that.
  const exposure = Math.min(luminance(gain), 1) ** -0.5
  // White hair shows the lamp's own colour, so what makes the skin ruddy would dye it.
  const raw = relight(color, gain, 0.85 - 0.5 * colorless).map((value) => value * exposure) as V3
  const bright = luminance(raw)
  const white = colorless * smoothstep(0.12, 0.35, bright)
  const lift = (bright + (Math.max(whiteHair - bright, 0) * white) / 2) / bright
  const [red, green, blue] = raw.map((value) => Math.min(value * lift, 0.8)) as V3
  const kept = Math.min(green, red * Math.min(color[1] / color[0], 0.97))
  return [red, kept, Math.min(blue, kept * Math.min(color[2] / color[1], 0.96))]
}

/** Irises sit in the lids' shade, and in a dark photo what is left of their colour is noise: then brown is the safe guess. */
function relightIris(color: V3, gain: V3): V3 {
  const exposure = luminance(gain)
  const lit = color.map((value, k) => value * 1.25 * exposure * (gain[k]! / exposure) ** 0.7) as V3
  const bright = luminance(lit)
  const held = clamp(bright, 0.018, 0.13)
  const own = smoothstep(0.004, 0.02, luminance(color))
  const [red, green, blue] = lit.map(
    (value, k) => (value / Math.max(bright, 1e-4)) * held * own + [0.05, 0.026, 0.014][k]! * (1 - own),
  ) as V3
  // Red is the lids' colour, or the lamp's.
  const calm = Math.min(red, green * 2)
  const brown = smoothstep(1.2, 1.6, calm / green)
  return [calm, green, blue + (Math.min(blue, green * 0.6) - blue) * brown]
}

/** A character looks ahead: what is left of the photo's glance is a hint of it. */
const glance = [0.45, 0.25] as const

/** What white hair reflects, linear. */
const whiteHair = 0.65

export async function captureLikeness(input: CaptureInput): Promise<Captured> {
  const { model, map, body, face, detection, image, hair, parts: covers } = input
  const neutral = evaluateShape(model, { body, face })
  const expression = evenExpression(model, input.expression, input.pose, neutral.bones)
  const jaw = model.facialActionLabels.indexOf("jawOpen")
  const closed = evaluateShape(model, { body, face, expression: expression.with(jaw, 0) }).vertices
  expression[jaw] = measureJaw(closed, targetVectors(model, "jawOpen"), map, detection, input.pose)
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
  const { field, pose } = landmarkField(
    posed.vertices,
    computeNormals(posed.vertices, model.faces),
    map,
    detection,
    input.pose,
    anchors,
  )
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
    features: facialFeatures(regions, shown, frame, input.colors.beard !== null),
    image,
    hair,
    covered,
    pose,
  })
  const tone = unlight(projection)
  const { gain } = photoLight(image, detection.landmarks, tone, (x, y) => covered(x, y) > 0.3)
  const skinTone = toRgb(tone.map((value, k) => value * gain[k]!))
  const hairline = smallHairline(projection.hairline)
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
      curly: input.curly,
      pose,
      color: hairLinear,
    })
    // The mask missed the hair the scan still found: the catalogue's style is the better guess.
    if (grown.covered > 0.15) {
      const { points, shades, layers, long } = grown
      clearBald(hairline, points, centre)
      for (let at = 0; at < points.length; at += 3) points.set(local(points[at]!, points[at + 1]!, points[at + 2]!), at)
      strands = { points, shades, layers, long, curly: input.curly }
    }
  }
  const beardColor = toLinear(hairColor(image, input.beard) ?? input.colors.beard ?? input.colors.hair)
  // Skin shows through a beard and the chin shades it: hair about as light tells its colour better.
  const lighter = Math.log(luminance(beardColor) / luminance(hairLinear))
  const share = lighter < -1 ? 0 : lighter > 1 ? 0.8 : 0.5
  const beardLinear = beardColor.map((value, k) => value * (1 - share) + hairLinear[k]! * share) as V3
  const grownBeard = growBeard({
    positions: photographed,
    head: triangles,
    chin: Float32Array.from(regions, (region) => (region === Region.beard ? 1 : 0)),
    eyeMid,
    eyeDistance: d,
    image,
    chinAt: [detection.landmarks[152 * 3]! * image.width, detection.landmarks[152 * 3 + 1]! * image.height],
    mask: input.beard,
    pose,
    color: beardColor,
  })
  let beard: Likeness["beard"] = null
  if (grownBeard) {
    const { points } = grownBeard
    for (let at = 0; at < points.length; at += 3) points.set(local(points[at]!, points[at + 1]!, points[at + 2]!), at)
    beard = { ...grownBeard, long: false, curly: input.curly }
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

  const gaze = readGaze(detection.landmarks, image.width / image.height)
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
      gaze: gaze.map((angle, k) => angle * glance[k]!) as [number, number],
      tone: skinTone,
      hairline,
      hair: strands,
      beard,
      glasses,
      skin,
    },
    colors: {
      skin: skinTone,
      eyes: toRgb(relightIris(toLinear(input.colors.eyes), gain)),
      hair: toRgb(relightHair(hairLinear, gain)),
      brows: toRgb(relightHair(toLinear(input.colors.brows), gain)),
      beard: (beard ?? input.colors.beard) && toRgb(relightHair(beardLinear, gain)),
      top: top && toRgb(relight(top, gain, 1)),
    },
  }
}

/** Where a face is not skin-coloured: lips, brows, lids and lashes, and a beard. */
function facialFeatures(regions: Uint8Array, positions: Float32Array, frame: HeadFrame, bearded: boolean) {
  return Float32Array.from(regions, (region, v) => {
    if (region === Region.lips || region === Region.brows || (bearded && region === Region.beard)) return 1
    const [x, y, z] = [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!]
    if (z < frame.eyeMid[2] - 0.3 * frame.eyeDistance) return 0
    const eye = x > 0 === frame.eyeLeft[0] > 0 ? frame.eyeLeft : frame.eyeRight
    const [dx, dy] = [(x - eye[0]) / frame.eyeDistance, (y - eye[1]) / frame.eyeDistance]
    return (dx / 0.32) ** 2 + (dy / 0.17) ** 2 < 1 ? 1 : 0
  })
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
