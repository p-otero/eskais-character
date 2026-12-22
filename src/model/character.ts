// The character from fitted parameters alone, in plain colours: what the page shows while a scan runs, and what a
// character without a photo's likeness looks like. like-character.ts builds the finished one.

import type { EncodedImage } from "../likeness/codec.ts"
import { evaluateShape, type AnnyModel } from "./anny.ts"
import { eyeballs } from "./eyes.ts"
import { buildHair, neutralHairProportions, type HairProportions, type HairStyle } from "./hair.ts"
import { computeNormals, srgbToLinear, type Rgb } from "./color-space.ts"
import { dressBody, outfitPalettes, type GarmentId, type OutfitId } from "./outfit.ts"
import { headFrame, meshParts, paintRegions, Region } from "./regions.ts"

export interface CharacterColors {
  skin: Rgb
  eyes: Rgb
  hair: Rgb
  brows: Rgb
  beard: Rgb | null
  /** The garment at the neck, instead of the outfit's own colour. */
  top?: Rgb | null
}

export interface CharacterInput {
  model: AnnyModel
  body: ArrayLike<number>
  face: ArrayLike<number>
  colors: CharacterColors
  hair: HairStyle
  hairProportions?: HairProportions
  /** Defaults to "none", the fitted body. */
  outfit?: OutfitId
  /** "base": the mean body, for live morphing while a scan runs; "character": the fitted body. */
  mode: "base" | "character"
}

export interface MeshMaterial {
  role: "skin" | "eyes" | "hair" | "glasses"
  color?: EncodedImage
  normal?: EncodedImage
  roughness: number
  /** Scales the roughness, in its green channel. */
  sheen?: EncodedImage
  /** Cut out by the texture's alpha, or see-through. */
  alpha?: "mask" | "blend"
  /** A wet film over the surface. */
  clearcoat?: boolean
}

export interface CharacterMesh {
  name: "body" | "eyes" | "hair" | "beard" | "glasses" | "lenses" | "arms"
  positions: Float32Array
  normals: Float32Array
  /** Linear RGB per vertex. */
  colors: Float32Array
  indices: Uint16Array | Uint32Array
  /** Texture coordinates, origin at the top left. */
  uvs?: Float32Array
  /** The body only: vertices after the model's own are copies of these, along a seam of the texture. */
  copies?: Uint16Array
  material?: MeshMaterial
  /** Bone index per vertex for single-joint meshes (eyes); the body uses Anny's skin. */
  joint?: Uint8Array
  /** Four joints and normalized byte weights per vertex (hair: blended from the skin of the vertices it hangs from). */
  skin?: { joints: Uint8Array; weights: Uint8Array }
}

export interface Character {
  meshes: CharacterMesh[]
  /** Joint heads, bone order. */
  bones: Float32Array
  /** Face modifier values the morph weights carry. */
  face: Float32Array
  /** Facial-action weights the character wears by default. */
  expression?: Float32Array
  /**
   * What the GLB stores as the body's POSITION: the mean shape plus the part of the final shape morph targets can't
   * express (the photo's own surface, garments), so mean + Σ weights × targets lands on the final body.
   */
  bodyBase: Float32Array
}

/** Where a brow starts, in eye distances from the middle of the face. */
const browInnerEdge = 0.24

export const mouthInside: [number, number, number] = [0.08, 0.015, 0.015]

/**
 * Skin for hair: each hair vertex takes the blended skin of the three body vertices it hangs from, so long hair
 * follows the neck and back in clips instead of moving rigidly with the head.
 */
export function anchoredSkin(
  model: AnnyModel,
  anchors: Uint32Array,
  anchorWeights: Float32Array,
): { joints: Uint8Array; weights: Uint8Array } {
  const count = anchors.length / 3
  const joints = new Uint8Array(count * 4)
  const weights = new Uint8Array(count * 4)
  for (let v = 0; v < count; v++) {
    const total = new Map<number, number>()
    for (let corner = 0; corner < 3; corner++) {
      const vertex = anchors[v * 3 + corner] ?? 0
      const w = anchorWeights[v * 3 + corner] ?? 0
      for (let slot = 0; slot < 4; slot++) {
        const joint = model.skinJoints[vertex * 4 + slot] ?? 0
        const share = ((model.skinWeights[vertex * 4 + slot] ?? 0) / 255) * w
        if (share > 0) total.set(joint, (total.get(joint) ?? 0) + share)
      }
    }
    const top = [...total.entries()].toSorted((a, b) => b[1] - a[1]).slice(0, 4)
    const sum = top.reduce((acc, [, w]) => acc + w, 0) || 1
    const bytes = top.map(([, w]) => Math.round((w / sum) * 255))
    // glTF wants the normalized weights to sum to exactly 255.
    if (bytes.length > 0) bytes[0] = (bytes[0] ?? 0) + 255 - bytes.reduce((acc, b) => acc + b, 0)
    top.forEach(([joint], slot) => {
      // A slot whose weight rounds to 0 points at joint 0, as glTF recommends.
      joints[v * 4 + slot] = (bytes[slot] ?? 0) > 0 ? joint : 0
      weights[v * 4 + slot] = bytes[slot] ?? 0
    })
  }
  return { joints, weights }
}

export function buildCharacter(input: CharacterInput): Character {
  const { model, colors, hair, mode } = input
  const outfit = input.outfit ?? "none"
  const character = mode === "character"
  const face = Float32Array.from(model.faceModifierLabels, (_, index) => (character ? (input.face[index] ?? 0) : 0))
  const body = character ? input.body : new Float32Array(model.bodyRank)
  const morphed = evaluateShape(model, { body, face })
  const { vertices, bones } = morphed
  const parts = meshParts(model, vertices)
  const bareNormals = computeNormals(vertices, model.faces)
  const frame = headFrame(model, bones, vertices, parts)
  const regions = paintRegions(model, vertices, bareNormals, frame, parts)
  // Per-vertex colour bleeds half an edge past a region on this mesh, so brows painted as wide as the photo-like
  // renders' meet over the nose: the character keeps their middle.
  for (let v = 0; v < model.vertexCount; v++) {
    if (regions[v] !== Region.brows) continue
    const across = Math.abs((vertices[v * 3] ?? 0) - frame.eyeMid[0]) / frame.eyeDistance
    if (across < browInnerEdge) regions[v] = Region.skin
  }
  const dressed = dressBody(model, vertices, bareNormals, bones, outfit)
  const normals = computeNormals(dressed.vertices, model.faces)

  const skin = srgbToLinear(colors.skin)
  // Softer lips than the photo-like renders: per-vertex colour blurs a strong lip edge on this mesh.
  const lips = skin.map((c, k) => c * ([0.9, 0.7, 0.7][k] ?? 1))
  const palette: Record<number, readonly number[]> = {
    [Region.skin]: skin,
    [Region.lips]: lips,
    [Region.brows]: srgbToLinear(colors.brows),
    [Region.scalp]: hair.length === "none" ? skin : srgbToLinear(colors.hair),
    [Region.beard]: colors.beard ? srgbToLinear(colors.beard) : skin,
    [Region.eyeball]: skin,
    [Region.mouthInside]: mouthInside,
  }
  const garments = outfit === "none" ? null : outfitPalettes[outfit]
  const garmentColor = (id: GarmentId) => (garments ? srgbToLinear(garments[id]) : skin)
  const bodyColors = new Float32Array(model.vertexCount * 3)
  for (let v = 0; v < model.vertexCount; v++) {
    const id = dressed.garment[v]
    bodyColors.set(id ? garmentColor(id) : (palette[regions[v] ?? 0] ?? skin), v * 3)
  }

  // Anny's low-poly eyeballs (parts 2 and 3) are replaced by the eyes mesh. Their vertices stay, unreferenced, so the
  // vertex order matches the model and every morph target lines up with it.
  const bodyIndices: number[] = []
  for (let t = 0; t < model.faces.length; t += 3)
    if ((parts[model.faces[t] ?? 0] ?? 0) < 2)
      bodyIndices.push(model.faces[t] ?? 0, model.faces[t + 1] ?? 0, model.faces[t + 2] ?? 0)

  const meshes: CharacterMesh[] = [
    { name: "body", positions: dressed.vertices, normals, colors: bodyColors, indices: new Uint16Array(bodyIndices) },
  ]

  const eyes = eyeballs(frame, srgbToLinear(colors.eyes))
  const eyeLeft = model.boneLabels.indexOf("eye.L")
  const eyeRight = model.boneLabels.indexOf("eye.R")
  const eyeCount = eyes.positions.length / 3
  meshes.push({
    name: "eyes",
    positions: eyes.positions,
    normals: computeNormals(eyes.positions, eyes.indices),
    colors: eyes.colors,
    indices: eyes.indices,
    joint: Uint8Array.from({ length: eyeCount }, (_, v) => (v < eyeCount / 2 ? eyeLeft : eyeRight)),
  })

  const hairMesh = buildHair(hair, dressed.vertices, normals, model.faces, regions, frame, {
    proportions: input.hairProportions ?? neutralHairProportions,
  })
  if (hairMesh.indices.length > 0) {
    const count = hairMesh.positions.length / 3
    const base = srgbToLinear(colors.hair)
    const hairColors = new Float32Array(count * 3)
    const shade = (hairMesh as { shade?: Float32Array }).shade
    for (let v = 0; v < count; v++) {
      const factor = shade ? 0.82 + 0.18 * (shade[v] ?? 1) : 1
      hairColors.set(
        base.map((channel) => channel * factor),
        v * 3,
      )
    }
    meshes.push({
      name: "hair",
      positions: hairMesh.positions,
      normals: (hairMesh as { normals?: Float32Array }).normals ?? computeNormals(hairMesh.positions, hairMesh.indices),
      colors: hairColors,
      indices: hairMesh.indices,
      ...(hairMesh.anchors && hairMesh.anchorWeights
        ? { skin: anchoredSkin(model, hairMesh.anchors, hairMesh.anchorWeights) }
        : { joint: new Uint8Array(count).fill(model.boneLabels.indexOf("head")) }),
    })
  }

  const bodyBase = new Float32Array(model.meanVertices)
  for (let index = 0; index < bodyBase.length; index++)
    bodyBase[index] = (bodyBase[index] ?? 0) + (dressed.vertices[index] ?? 0) - (morphed.vertices[index] ?? 0)
  return { meshes, bones, face, bodyBase }
}
