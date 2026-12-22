// The character as GLB. Morph targets move vertices, not joints: "base" has the mean-shape skeleton for live morphing,
// "character" the fitted one. Deltas are normalized SHORT (KHR_mesh_quantization, ~0.03 mm steps, half the float32
// size); head-only targets are sparse.

import { faceModifierWeights, type AnnyModel } from "./anny.ts"
import {
  ARRAY_BUFFER,
  FLOAT,
  GlbBuilder,
  UNSIGNED_BYTE,
  byteNormals,
  byteTarget,
  colorBytes,
  denseTarget,
  packGlb,
  singleJointSkin,
  sparseTarget,
  type Json,
} from "./glb-builder.ts"
import type { ClipId } from "./clips.ts"
import { buildCharacter, type CharacterColors } from "./character.ts"
import { writeClips } from "./glb-clips.ts"
import { writeMaterials } from "./glb-materials.ts"
import type { HairProportions, HairStyle } from "./hair.ts"
import { buildLikeCharacter, type LikeCharacterInput } from "./like-character.ts"
import type { OutfitId } from "./outfit.ts"

export { computeNormals, srgbToLinear, type Rgb } from "./color-space.ts"
export type { CharacterColors } from "./character.ts"

export interface CharacterGlbInput {
  model: AnnyModel
  /** Body PCA coefficients: the weights of the body targets. */
  body: ArrayLike<number>
  /** Face modifier values in [-1, 1]: a positive value drives the "incr" target, a negative one the "decr" target. */
  face: ArrayLike<number>
  colors: CharacterColors
  hair: HairStyle
  hairProportions?: HairProportions
  /** Defaults to "none", the fitted body. */
  outfit?: OutfitId
  /**
   * A small file for demos: only these targets, quantized positions and normals, and byte targets scaled per target
   * (see `extras.targetScales`). Off by default: the engine's own exports keep every target at full precision.
   */
  compact?: CompactOptions
  /** The photo's own shape, textures and hair; without it the character is built from the parameters alone. */
  wear?: Pick<LikeCharacterInput, "likeness" | "textures" | "photoHair">
  /** Animation clips to include (demo assets); none by default. */
  clips?: readonly ClipId[]
  mode: "base" | "character"
}

export interface CompactOptions {
  /** How many body PCA targets to keep (from the first). */
  bodyTargets: number
  faceModifiers: readonly string[]
  /** ARKit names. */
  expressions: readonly string[]
}

export interface CharacterGlb {
  /** Scale per target in a compact GLB: send weight × scale (1 for every target otherwise). */
  targetScales?: Float32Array
  glb: Uint8Array
  targetNames: string[]
  weights: Float32Array
}

export function morphTargetNames(model: AnnyModel): string[] {
  const names: string[] = []
  for (let k = 0; k < model.bodyRank; k++) names.push(`body.pc${String(k).padStart(2, "0")}`)
  for (const label of model.faceModifierLabels) names.push(`face.${label}.incr`, `face.${label}.decr`)
  for (const label of model.facialActionLabels) names.push(`expr.${label}`)
  return names
}

export function morphWeights(
  model: AnnyModel,
  body: ArrayLike<number>,
  face: ArrayLike<number>,
  expression?: ArrayLike<number>,
): Float32Array {
  const faceCount = model.faceModifierLabels.length
  const weights = new Float32Array(model.bodyRank + 2 * faceCount + model.facialActionLabels.length)
  for (let k = 0; k < model.bodyRank; k++) weights[k] = body[k] ?? 0
  const values = Array.from({ length: faceCount }, (_, index) => face[index] ?? 0)
  weights.set(faceModifierWeights(values), model.bodyRank)
  if (expression)
    for (let index = 0; index < model.facialActionLabels.length; index++)
      weights[model.bodyRank + 2 * faceCount + index] = expression[index] ?? 0
  return weights
}

/** The compact target set: chosen body, face and expression targets as scaled byte deltas, sparse where they move. */
function compactTargets(builder: GlbBuilder, model: AnnyModel, copies: Uint16Array, options: CompactOptions) {
  const vertexCount = model.vertexCount + copies.length
  const { subset, extend } = headTargets(model, copies)
  const targets: Json[] = []
  const names: string[] = []
  const scales: number[] = []
  // Movement under 0.2 mm is below what a 1 MB demo file needs to show.
  const add = (name: string, entries: { vertex: number; delta: [number, number, number] }[], epsilon = 2e-4) => {
    const { accessor, scale } = byteTarget(builder, vertexCount, entries, epsilon)
    targets.push({ POSITION: accessor })
    names.push(name)
    scales.push(scale)
  }
  for (let k = 0; k < Math.min(options.bodyTargets, model.bodyRank); k++) {
    const deltas = bodyDeltas(model, k, copies)
    add(
      `body.pc${String(k).padStart(2, "0")}`,
      Array.from({ length: vertexCount }, (_, vertex) => ({
        vertex,
        delta: [0, 1, 2].map((axis) => deltas[vertex * 3 + axis] ?? 0) as [number, number, number],
      })),
    )
  }
  const headEntries = (block: Float32Array, target: number) => {
    const deltas = extend(block, target)
    return Array.from(subset, (vertex, local) => ({
      vertex,
      delta: [0, 1, 2].map((axis) => deltas[local * 3 + axis] ?? 0) as [number, number, number],
    }))
  }
  for (const label of options.faceModifiers) {
    const index = model.faceModifierLabels.indexOf(label)
    if (index < 0) throw new Error(`No face modifier "${label}".`)
    add(`face.${label}.incr`, headEntries(model.faceModifiers, 2 * index))
    add(`face.${label}.decr`, headEntries(model.faceModifiers, 2 * index + 1))
  }
  for (const label of options.expressions) {
    const index = model.facialActionLabels.indexOf(label)
    if (index < 0) throw new Error(`No expression "${label}".`)
    add(`expr.${label}`, headEntries(model.facialActions, index))
  }
  return { targets, names, scales: Float32Array.from(scales) }
}

/** Per-vertex data followed by its copies along the texture's seams. */
function withCopies(data: Uint8Array, size: number, copies: Uint16Array): Uint8Array {
  const out = new Uint8Array(data.length + copies.length * size)
  out.set(data)
  copies.forEach((v, index) => out.set(data.subarray(v * size, (v + 1) * size), data.length + index * size))
  return out
}

function bodyDeltas(model: AnnyModel, target: number, copies: Uint16Array): Float32Array {
  const stride = model.vertexCount * 3
  const own = model.bodyBasisVertices.subarray(target * stride, (target + 1) * stride)
  const out = new Float32Array(stride + copies.length * 3)
  out.set(own)
  copies.forEach((v, index) => out.set(own.subarray(v * 3, v * 3 + 3), stride + index * 3))
  return out
}

/** The head's subset with the copies of its vertices, and its deltas to match. */
function headTargets(model: AnnyModel, copies: Uint16Array) {
  const place = new Map(Array.from(model.headSubset, (v, local) => [v, local] as const))
  const copied = Array.from(copies, (v, index) => ({ v: model.vertexCount + index, local: place.get(v) })).filter(
    (entry): entry is { v: number; local: number } => entry.local !== undefined,
  )
  const subset = Uint16Array.from([...model.headSubset, ...copied.map(({ v }) => v)])
  const stride = model.headSubset.length * 3
  return {
    subset,
    extend(block: Float32Array, target: number): Float32Array {
      const own = block.subarray(target * stride, (target + 1) * stride)
      const out = new Float32Array(subset.length * 3)
      out.set(own)
      copied.forEach(({ local }, index) => out.set(own.subarray(local * 3, local * 3 + 3), stride + index * 3))
      return out
    },
  }
}

export function writeCharacterGlb(input: CharacterGlbInput): CharacterGlb {
  const { model, mode } = input
  const targetNames = morphTargetNames(model)
  const built = input.wear ? buildLikeCharacter({ ...input, ...input.wear }) : buildCharacter(input)
  const weights =
    mode === "character"
      ? morphWeights(model, input.body, built.face, built.expression)
      : new Float32Array(targetNames.length)
  const shape = { bones: built.bones }
  const [bodyMesh, ...extraMeshes] = built.meshes
  if (!bodyMesh) throw new Error("The character has no body.")

  // Anny keeps four influences per vertex; a slot whose weight rounded to 0 points at joint 0, as glTF recommends.
  const copies = bodyMesh.copies ?? new Uint16Array()
  const vertexCount = model.vertexCount + copies.length
  const bodyWeights = withCopies(model.skinWeights, 4, copies)
  const bodyJoints = withCopies(model.skinJoints, 4, copies).map((joint, slot) =>
    (bodyWeights[slot] ?? 0) > 0 ? joint : 0,
  )
  const builder = new GlbBuilder()
  const bodyAttributes: Json = {
    POSITION: builder.vec3(built.bodyBase, ARRAY_BUFFER),
    NORMAL: input.compact ? byteNormals(builder, bodyMesh.normals) : builder.vec3(bodyMesh.normals, ARRAY_BUFFER),
    COLOR_0: builder.accessor({
      bufferView: builder.view(colorBytes(bodyMesh.colors, vertexCount), ARRAY_BUFFER),
      componentType: UNSIGNED_BYTE,
      normalized: true,
      count: vertexCount,
      type: "VEC4",
    }),
    JOINTS_0: builder.accessor({
      bufferView: builder.view(bodyJoints, ARRAY_BUFFER),
      componentType: UNSIGNED_BYTE,
      count: vertexCount,
      type: "VEC4",
    }),
    WEIGHTS_0: builder.accessor({
      bufferView: builder.view(bodyWeights, ARRAY_BUFFER),
      componentType: UNSIGNED_BYTE,
      normalized: true,
      count: vertexCount,
      type: "VEC4",
    }),
  }
  if (bodyMesh.uvs) bodyAttributes["TEXCOORD_0"] = builder.vec2(bodyMesh.uvs)
  const compact = input.compact
  let targets: Json[] = []
  let names = targetNames
  let scales: Float32Array | undefined
  if (compact) {
    ;({ targets, names, scales } = compactTargets(builder, model, copies, compact))
    // Positions stay float: a tall body reaches past the ±1 m a normalized short can hold.
  } else {
    for (let k = 0; k < model.bodyRank; k++)
      targets.push({ POSITION: denseTarget(builder, bodyDeltas(model, k, copies), 0, vertexCount) })
    const { subset, extend } = headTargets(model, copies)
    const subsetIndicesView = builder.view(new Uint16Array(subset))
    for (let target = 0; target < model.faceModifierLabels.length * 2; target++)
      targets.push({
        POSITION: sparseTarget(
          builder,
          extend(model.faceModifiers, target),
          0,
          subset.length,
          vertexCount,
          subsetIndicesView,
        ),
      })
    for (let target = 0; target < model.facialActionLabels.length; target++)
      targets.push({
        POSITION: sparseTarget(
          builder,
          extend(model.facialActions, target),
          0,
          subset.length,
          vertexCount,
          subsetIndicesView,
        ),
      })
  }
  const fullWeights = weights
  const meshWeights = scales
    ? Float32Array.from(names, (name, index) => (fullWeights[targetNames.indexOf(name)] ?? 0) * (scales?.[index] ?? 1))
    : fullWeights

  const meshes: Json[] = [
    {
      name: "body",
      primitives: [{ attributes: bodyAttributes, indices: builder.indices(bodyMesh.indices), material: 0, targets }],
      weights: Array.from(meshWeights),
      extras: { targetNames: names, ...(scales ? { targetScales: Array.from(scales) } : {}) },
    },
  ]
  extraMeshes.forEach((mesh, index) => {
    const count = mesh.positions.length / 3
    meshes.push({
      name: mesh.name,
      primitives: [
        {
          attributes: {
            POSITION: builder.vec3(mesh.positions, ARRAY_BUFFER),
            NORMAL:
              compact || input.wear ? byteNormals(builder, mesh.normals) : builder.vec3(mesh.normals, ARRAY_BUFFER),
            COLOR_0: builder.accessor({
              bufferView: builder.view(colorBytes(mesh.colors, count), ARRAY_BUFFER),
              componentType: UNSIGNED_BYTE,
              normalized: true,
              count,
              type: "VEC4",
            }),
            ...(mesh.uvs ? { TEXCOORD_0: builder.shortUvs(mesh.uvs) } : {}),
            ...(mesh.skin
              ? {
                  JOINTS_0: builder.accessor({
                    bufferView: builder.view(mesh.skin.joints, ARRAY_BUFFER),
                    componentType: UNSIGNED_BYTE,
                    count,
                    type: "VEC4",
                  }),
                  WEIGHTS_0: builder.accessor({
                    bufferView: builder.view(mesh.skin.weights, ARRAY_BUFFER),
                    componentType: UNSIGNED_BYTE,
                    normalized: true,
                    count,
                    type: "VEC4",
                  }),
                }
              : singleJointSkin(builder, mesh.joint ?? new Uint8Array(count))),
          },
          indices: builder.indices(mesh.indices),
          material: index + 1,
        },
      ],
    })
  })

  // Joints: one node per bone, rest pose with identity rotations, so a joint's translation is its head relative to
  // its parent's head and its inverse bind matrix is a translation by minus its head.
  const boneCount = model.boneCount
  const jointBase = 1
  const nodes: Json[] = [{ name: "character", children: [] as number[] }]
  const children: number[][] = Array.from({ length: boneCount }, () => [])
  for (let bone = 1; bone < boneCount; bone++) children[model.boneParents[bone] ?? 0]?.push(jointBase + bone)
  const inverseBind = new Float32Array(boneCount * 16)
  for (let bone = 0; bone < boneCount; bone++) {
    const parent = bone === 0 ? -1 : (model.boneParents[bone] ?? 0)
    const headPoint = [0, 1, 2].map((axis) => shape.bones[bone * 3 + axis] ?? 0)
    const translation = [0, 1, 2].map(
      (axis) => (headPoint[axis] ?? 0) - (parent < 0 ? 0 : (shape.bones[parent * 3 + axis] ?? 0)),
    )
    const node: Json = { name: model.boneLabels[bone] ?? `bone${String(bone)}`, translation }
    const kids = children[bone] ?? []
    if (kids.length > 0) node["children"] = kids
    nodes.push(node)
    const matrix = inverseBind.subarray(bone * 16, bone * 16 + 16)
    matrix[0] = 1
    matrix[5] = 1
    matrix[10] = 1
    matrix[15] = 1
    matrix[12] = -(headPoint[0] ?? 0)
    matrix[13] = -(headPoint[1] ?? 0)
    matrix[14] = -(headPoint[2] ?? 0)
  }
  const inverseBindAccessor = builder.accessor({
    bufferView: builder.view(inverseBind),
    componentType: FLOAT,
    count: boneCount,
    type: "MAT4",
  })
  const meshNodes = meshes.map((mesh, index) => {
    nodes.push({ name: String(mesh["name"]), mesh: index, skin: 0 })
    return nodes.length - 1
  })
  nodes[0] = { name: "character", children: [jointBase] }

  const { materials, textures, images } = writeMaterials(builder, built.meshes, input.hair.id)

  const animations = writeClips(builder, model, input.clips ?? [], bodyMesh.positions, built.bones, jointBase)

  const json: Json = {
    asset: { version: "2.0", generator: "eskais-character" },
    extensionsUsed: [
      "KHR_mesh_quantization",
      ...(materials.some((material) => material["extensions"]) ? ["KHR_materials_clearcoat"] : []),
    ],
    extensionsRequired: ["KHR_mesh_quantization"],
    scene: 0,
    // Skinned meshes sit at the scene root: their parent transforms would not apply to them anyway.
    scenes: [{ name: "character", nodes: [0, ...meshNodes] }],
    nodes,
    meshes,
    materials,
    ...(images.length > 0
      ? { images, textures, samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }] }
      : {}),
    skins: [
      {
        name: "anny",
        inverseBindMatrices: inverseBindAccessor,
        skeleton: jointBase,
        joints: Array.from({ length: boneCount }, (_, bone) => jointBase + bone),
      },
    ],
    ...(animations.length > 0 ? { animations } : {}),
    accessors: builder.accessors,
    bufferViews: builder.bufferViews,
    buffers: [{ byteLength: 0 }],
  }
  const binPad = (4 - (builder.byteLength % 4)) % 4
  const binLength = builder.byteLength + binPad
  ;(json["buffers"] as Json[])[0] = { byteLength: binLength }
  return {
    glb: packGlb(json, builder.chunks, binLength),
    targetNames: names,
    weights: meshWeights,
    ...(scales ? { targetScales: scales } : {}),
  }
}
