// The character with a photo's likeness: the head's own shape under a texture, the photo's skin, hair and
// glasses.
import type { LikenessTextures } from "../likeness/textures.ts"
import type { V3 } from "../likeness/vec.ts"
import { collarStrip, uvSpan, whitePatch, widestEdge } from "../likeness/head-map.ts"
import { luminance, smoothstep } from "../likeness/vec.ts"
import { evaluateShape, type AnnyModel } from "./anny.ts"
import { anchoredSkin, mouthInside, type Character, type CharacterInput, type CharacterMesh } from "./character.ts"
import { computeNormals, srgbToLinear } from "./color-space.ts"
import { buildHair, neutralHairProportions } from "./hair.ts"
import { growLashes, type Lashes } from "./lashes.ts"
import type { HairStrands, Likeness } from "./likeness.ts"
import { dressBody, outfitPalettes, type DressedBody, type GarmentId } from "./outfit.ts"
import { headFrame, meshParts, paintRegions, type HeadFrame } from "./regions.ts"
import { icosphere } from "./sphere.ts"
import { growTeeth } from "./teeth.ts"
import { hairCards, type StrandPlace } from "./strand-hair.ts"
import { wearGlasses } from "./worn-glasses.ts"

/** Id of the hair read off the photo, next to the catalogue's. */
export const photoHairId = "photo"

export interface LikeCharacterInput extends Omit<CharacterInput, "mode"> {
  likeness: Likeness
  textures: LikenessTextures
  /** Wear the photo's hair instead of `hair`. */
  photoHair: boolean
}

/** The fitted shape with the photo's own on top. */
export function likeShape(model: AnnyModel, likeness: Likeness, body: ArrayLike<number>, face: ArrayLike<number>) {
  const fitted = evaluateShape(model, { body, face })
  const parts = meshParts(model, fitted.vertices)
  const { eyeDistance: d } = headFrame(model, fitted.bones)
  const vertices = new Float32Array(fitted.vertices)
  likeness.vertices.forEach((v, index) => {
    for (let axis = 0; axis < 3; axis++) vertices[v * 3 + axis]! += likeness.offsets[index * 3 + axis]! * d
  })
  const bones = new Float32Array(fitted.bones)
  ;["eye.L", "eye.R"].forEach((name, eye) => {
    const bone = model.boneLabels.indexOf(name) * 3
    for (let axis = 0; axis < 3; axis++) bones[bone + axis]! += likeness.eyeOffsets[eye * 3 + axis]! * d
  })
  return { fitted: fitted.vertices, vertices, bones, parts }
}

interface Skinned {
  positions: Float32Array
  normals: Float32Array
  colors: Float32Array
  uvs: Float32Array
  indices: Uint16Array
  copies: Uint16Array
}

/** Splits the body between the head's texture, the collar's strip and plain colours, copying the vertices they share. */
function textureBody(
  model: AnnyModel,
  likeness: Likeness,
  parts: Uint8Array,
  inside: Uint8Array,
  dressed: DressedBody,
  normals: Float32Array,
  neck: V3,
  /** Colour of a vertex outside both; `under` when the collar's cloth covers it. */
  plain: (v: number, under: boolean) => readonly number[],
): Skinned {
  const { vertices } = dressed
  const uvs = new Float32Array(model.vertexCount * 2).fill(Number.NaN)
  likeness.vertices.forEach((v, index) => uvs.set(likeness.uvs.subarray(index * 2, index * 2 + 2), v * 2))
  /** Height over the collar, a tilted ring around the neck. */
  const collar = (v: number) => {
    const [x, y, z] = [vertices[v * 3]! - neck[0], vertices[v * 3 + 1]! - neck[1], vertices[v * 3 + 2]! - neck[2]]
    if (Math.abs(x) > 0.2 || y < -0.16) return Number.NEGATIVE_INFINITY
    return y + 0.32 * z - 0.012 + (0.085 - Math.hypot(x, z)) * 0.55
  }
  const { reach, left, right, top, bottom } = collarStrip
  const heights = Float32Array.from({ length: model.vertexCount }, (_, v) => collar(v))
  const clothed = dressed.garment.includes("top")
  const white = [1, 1, 1] as const
  const owner = new Uint8Array(model.vertexCount)
  const copies: number[] = []
  const copyOf = new Map<number, number>()
  const outUv: number[] = Array.from({ length: model.vertexCount * 2 }, (_, k) => whitePatch[k % 2]!)
  const outColor: number[] = Array.from({ length: model.vertexCount * 3 }, () => 1)
  const claim = (v: number, kind: 1 | 2 | 3): number => {
    if (owner[v] === kind) return v
    const key = v * 4 + kind
    const known = copyOf.get(key)
    if (known !== undefined) return known
    let index = v
    if (owner[v]) {
      index = model.vertexCount + copies.length
      copies.push(v)
      copyOf.set(key, index)
    } else owner[v] = kind
    const uv =
      kind === 1
        ? [uvs[v * 2]!, uvs[v * 2 + 1]!]
        : kind === 2
          ? [
              (left + right) / 2,
              top + ((reach - Math.min(Math.max(heights[v]!, -reach), reach)) / 2 / reach) * (bottom - top),
            ]
          : whitePatch
    const color = kind === 3 ? plain(v, clothed && heights[v]! < 0) : white
    for (let k = 0; k < 2; k++) outUv[index * 2 + k] = uv[k]!
    for (let k = 0; k < 3; k++) outColor[index * 3 + k] = color[k]!
    return index
  }
  const indices: number[] = []
  for (let t = 0; t < model.faces.length; t += 3) {
    const ids = [model.faces[t]!, model.faces[t + 1]!, model.faces[t + 2]!] as const
    if (parts[ids[0]]! >= 2) continue
    const low = Math.min(...ids.map((v) => heights[v]!))
    const inHead =
      parts[ids[0]] === 0 &&
      !ids.some((v) => inside[v]) &&
      ids.every((v) => !Number.isNaN(uvs[v * 2]!)) &&
      (!clothed || low > 0.012)
    const above = ids.every((v) => vertices[v * 3 + 1]! > neck[1] - 0.01)
    let kind: 1 | 2 | 3 = 3
    if (inHead && above && uvSpan(uvs, ...ids) <= widestEdge) kind = 1
    else if (
      clothed &&
      parts[ids[0]] === 0 &&
      ids.some((v) => heights[v]! > -reach) &&
      ids.some((v) => heights[v]! < 0.02)
    )
      kind = 2
    indices.push(claim(ids[0], kind), claim(ids[1], kind), claim(ids[2], kind))
  }
  const extend = (data: Float32Array) => {
    const out = new Float32Array(data.length + copies.length * 3)
    out.set(data)
    copies.forEach((v, index) => out.set(data.subarray(v * 3, v * 3 + 3), data.length + index * 3))
    return out
  }
  return {
    positions: extend(vertices),
    normals: extend(normals),
    colors: Float32Array.from(outColor),
    uvs: Float32Array.from(outUv),
    indices: Uint16Array.from(indices),
    copies: Uint16Array.from(copies),
  }
}

const join = (own: Float32Array, more: ArrayLike<number>) => {
  const out = new Float32Array(own.length + more.length)
  out.set(own)
  out.set(more, own.length)
  return out
}

interface Growth extends Lashes {
  colors: ArrayLike<number>
}

/** Adds lashes or teeth to the body, so they move with the vertices they follow. */
function grow(body: Skinned, more: Growth): Skinned {
  const base = body.positions.length / 3
  const count = more.follow.length
  return {
    positions: join(body.positions, more.positions),
    normals: join(body.normals, more.normals),
    colors: join(body.colors, more.colors),
    uvs: join(
      body.uvs,
      Array.from({ length: count * 2 }, (_, k) => whitePatch[k % 2]!),
    ),
    indices: Uint16Array.from([...body.indices, ...more.indices.map((v) => v + base)]),
    copies: Uint16Array.from([...body.copies, ...more.follow]),
  }
}

/** Two textured eyeballs turned to where the photo's looked. */
function texturedEyes(frame: HeadFrame, [sideways, upwards]: readonly [number, number]) {
  const sphere = icosphere(4)
  const count = sphere.positions.length / 3
  const positions = new Float32Array(count * 6)
  const normals = new Float32Array(count * 6)
  const uvs = new Float32Array(count * 4)
  const [cy, sy, cx, sx] = [Math.cos(sideways), Math.sin(sideways), Math.cos(-upwards), Math.sin(-upwards)]
  ;[frame.eyeLeft, frame.eyeRight].forEach((centre, eye) => {
    for (let v = 0; v < count; v++) {
      const [x, y, z] = [sphere.positions[v * 3]!, sphere.positions[v * 3 + 1]!, sphere.positions[v * 3 + 2]!]
      const [ty, tz] = [y * cx - z * sx, y * sx + z * cx]
      const n = [x * cy + tz * sy, ty, tz * cy - x * sy]
      const at = eye * count + v
      normals.set(n, at * 3)
      for (let axis = 0; axis < 3; axis++) positions[at * 3 + axis] = centre[axis]! + n[axis]! * frame.eyeRadius
      uvs.set([x / 2 + 0.5, 0.5 - y / 2], at * 2)
    }
  })
  const indices = Uint16Array.from({ length: sphere.indices.length * 2 }, (_, k) =>
    k < sphere.indices.length ? sphere.indices[k]! : sphere.indices[k - sphere.indices.length]! + count,
  )
  return { positions, normals, uvs, indices, count }
}

/** Hair follows the head, and the upper back where it falls past the neck. */
function hangingSkin(model: AnnyModel, positions: Float32Array, bones: Float32Array) {
  const [head, back] = [model.boneLabels.indexOf("head"), model.boneLabels.indexOf("spine01")]
  const high = bones[head * 3 + 1]!
  const low = bones[back * 3 + 1]! - 0.02
  const count = positions.length / 3
  const joints = new Uint8Array(count * 4)
  const weights = new Uint8Array(count * 4)
  for (let v = 0; v < count; v++) {
    const own = Math.round(255 * smoothstep(low, high, positions[v * 3 + 1]!))
    joints.set([own > 0 ? head : 0, own < 255 ? back : 0], v * 4)
    weights.set([own, 255 - own], v * 4)
  }
  return { joints, weights }
}

const repeat = (count: number, color: readonly number[]) =>
  Float32Array.from({ length: count * 3 }, (_, k) => color[k % 3]!)

/** Strands shade each other, and the photo's colour already has that shade in it. */
const selfShade = { straight: 1.3, curly: 1.55 }

/** Light passes through fair hair, so its own shadows are shallower than dark hair's. */
const shaded = (shades: ArrayLike<number>, own: readonly number[], lift = 1) => {
  const color = own.map((value) => value * lift)
  const fair = smoothstep(0.04, 0.35, luminance(color))
  return Float32Array.from({ length: shades.length * 3 }, (_, k) =>
    Math.min(color[k % 3]! * (1 + 0.35 * fair) * shades[Math.floor(k / 3)]! ** (1 - 0.55 * fair), 1),
  )
}

export function buildLikeCharacter(input: LikeCharacterInput): Character {
  const { model, colors, likeness, textures } = input
  const outfit = input.outfit ?? "none"
  const face = Float32Array.from(model.faceModifierLabels, (_, index) => input.face[index] ?? 0)
  const shape = likeShape(model, likeness, input.body, face)
  const { vertices, bones, parts } = shape
  const frame = headFrame(model, bones, vertices, parts)
  const bareNormals = computeNormals(vertices, model.faces)
  const dressed = dressBody(model, vertices, bareNormals, bones, outfit)
  const normals = computeNormals(dressed.vertices, model.faces)

  const skin = srgbToLinear(colors.skin)
  const hairColor = srgbToLinear(colors.hair)
  const garments = outfit === "none" ? null : outfitPalettes[outfit]
  const garmentColor = (id: GarmentId) =>
    garments ? srgbToLinear(id === "top" && colors.top ? colors.top : garments[id]) : skin
  const hairy = input.photoHair || input.hair.length !== "none"
  const frameTop = frame.eyeMid[1] - 0.6 * frame.eyeDistance
  const neckBone = model.boneLabels.indexOf("neck01") * 3
  const neck: V3 = [bones[neckBone]!, bones[neckBone + 1]!, bones[neckBone + 2]!]
  const brows = srgbToLinear(colors.brows)
  const { inside, teeth } = growTeeth(model, shape.fitted, dressed.vertices, parts, frame)
  const bare = textureBody(model, likeness, parts, inside, dressed, normals, neck, (v, under) => {
    if (parts[v] === 1 || inside[v]) return mouthInside
    const id = dressed.garment[v] ?? (under && dressed.vertices[v * 3 + 1]! > neck[1] - 0.16 ? "top" : null)
    if (id) return garmentColor(id)
    // What is left of the head is its back.
    const behind = dressed.vertices[v * 3 + 2]! < frame.eyeMid[2] - 1.6 * frame.eyeDistance
    return hairy && behind && dressed.vertices[v * 3 + 1]! > frameTop ? hairColor.map((value) => value * 0.6) : skin
  })
  const lashes = growLashes(model, dressed.vertices, parts, frame)
  const lashColor = brows.map((value) => Math.min(value * 0.35, 0.09))
  const body = grow(grow(bare, { ...lashes, colors: repeat(lashes.follow.length, lashColor) }), teeth)
  const bodyBase = new Float32Array(body.positions)
  const source = (v: number) => (v < model.vertexCount ? v : body.copies[v - model.vertexCount]!)
  for (let v = 0; v < bodyBase.length / 3; v++)
    for (let axis = 0; axis < 3; axis++) {
      const at = source(v) * 3 + axis
      bodyBase[v * 3 + axis]! += model.meanVertices[at]! - shape.fitted[at]!
    }
  const meshes: CharacterMesh[] = [
    {
      name: "body",
      positions: body.positions,
      normals: body.normals,
      colors: body.colors,
      uvs: body.uvs,
      indices: body.indices,
      copies: body.copies,
      material: {
        role: "skin",
        color: textures.skin,
        normal: textures.normal,
        sheen: textures.sheen,
        roughness: 1,
      },
    },
  ]

  const eyes = texturedEyes(frame, likeness.gaze)
  const [eyeLeft, eyeRight, headBone] = ["eye.L", "eye.R", "head"].map((name) => model.boneLabels.indexOf(name)) as [
    number,
    number,
    number,
  ]
  meshes.push({
    name: "eyes",
    positions: eyes.positions,
    normals: eyes.normals,
    colors: repeat(eyes.count * 2, [1, 1, 1]),
    uvs: eyes.uvs,
    indices: eyes.indices,
    joint: Uint8Array.from({ length: eyes.count * 2 }, (_, v) => (v < eyes.count ? eyeLeft : eyeRight)),
    material: { role: "eyes", color: textures.eyes, roughness: 0.8, clearcoat: true },
  })

  const { eyeMid, eyeDistance: d } = headFrame(model, bones)
  const place: StrandPlace = {
    at: (x, y, z) => [eyeMid[0] + x * d, eyeMid[1] + y * d, eyeMid[2] + z * d],
    centre: [0, eyeMid[1] + 0.35 * d, eyeMid[2] - 1.45 * d],
    scale: d / 0.062,
  }
  const wearStrands = (name: "hair" | "beard", strands: HairStrands, color: readonly number[]) => {
    const hair = hairCards(strands, place)
    meshes.push({
      name,
      positions: hair.positions,
      normals: hair.normals,
      colors: shaded(hair.shades, color, strands.curly ? selfShade.curly : selfShade.straight),
      uvs: hair.uvs,
      indices: hair.indices,
      skin: hangingSkin(model, hair.positions, bones),
      material: {
        role: "hair",
        ...(textures.strands ? { color: textures.strands, alpha: "mask" } : {}),
        roughness: 0.6,
      },
    })
  }
  if (likeness.beard) wearStrands("beard", likeness.beard, colors.beard ? srgbToLinear(colors.beard) : hairColor)
  if (input.photoHair && likeness.hair) wearStrands("hair", likeness.hair, hairColor)
  else {
    const regions = paintRegions(model, vertices, bareNormals, frame, parts)
    const hair = buildHair(input.hair, dressed.vertices, normals, model.faces, regions, frame, {
      proportions: input.hairProportions ?? neutralHairProportions,
    })
    if (hair.indices.length > 0) {
      const count = hair.positions.length / 3
      meshes.push({
        name: "hair",
        positions: hair.positions,
        normals: computeNormals(hair.positions, hair.indices),
        colors: shaded(
          Float32Array.from({ length: count }, (_, v) => 0.4 + 0.6 * (hair.shade?.[v] ?? 1)),
          hairColor,
        ),
        indices: hair.indices,
        ...(hair.anchors && hair.anchorWeights
          ? { skin: anchoredSkin(model, hair.anchors, hair.anchorWeights) }
          : { joint: new Uint8Array(count).fill(headBone) }),
        material: { role: "hair", roughness: 0.6 },
      })
    }
  }

  if (likeness.glasses) {
    const { frame: rim, lenses, arms } = wearGlasses(likeness.glasses, place.at)
    const worn = (name: "glasses" | "lenses" | "arms", mesh: { positions: Float32Array; indices: Uint32Array }) => {
      const count = mesh.positions.length / 3
      return {
        name,
        positions: mesh.positions,
        normals: computeNormals(mesh.positions, mesh.indices),
        colors: repeat(count, name === "arms" ? likeness.glasses!.color : [1, 1, 1]),
        indices: mesh.indices,
        joint: new Uint8Array(count).fill(headBone),
      }
    }
    const { image } = likeness.glasses
    const material = { role: "glasses", color: image, roughness: 0.35 } as const
    meshes.push(
      { ...worn("glasses", rim), uvs: rim.uvs, material: { ...material, alpha: "mask" } },
      { ...worn("arms", arms), material: { role: "glasses", roughness: 0.35 } },
      { ...worn("lenses", lenses), uvs: lenses.uvs, material: { ...material, roughness: 0.05, alpha: "blend" } },
    )
  }
  return { meshes, bones, face, expression: likeness.expression, bodyBase }
}
