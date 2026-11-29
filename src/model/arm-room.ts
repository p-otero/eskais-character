// How far this character's arms can come down from the A-pose before a forearm or hand meets the torso, hips or thighs:
// a thin body gets the full relaxed stance, a wide one keeps its arms further out.

import type { AnnyModel } from "./anny.ts"
import { relaxedArm, type ClipRig, type Vec3 } from "./clips.ts"

const forearmBones = /^(lowerarm|wrist|finger|metacarpal)/
const bodyBones = /^(root|pelvis|spine|breast|upperleg)/
/** Size of the columns, front to back and up, that the body's outline is measured in. */
const cell = 0.02
/** Air to keep: the idle sways 1.5° and skinning isn't rigid near the elbow. */
const clearance = 0.004

export const fullyLoweredArm = 25

function column(y: number, z: number): number {
  return Math.round(y / cell) * 4096 + Math.round(z / cell)
}

/** Rig data for the clips, with the stance this body has room for. */
export function clipRig(model: AnnyModel, positions: ArrayLike<number>, bones: ArrayLike<number>): ClipRig {
  const rig = { boneLabels: model.boneLabels, bones }
  return { ...rig, loweredArm: loweredArm(model, positions, rig) }
}

function loweredArm(
  model: AnnyModel,
  positions: ArrayLike<number>,
  rig: Pick<ClipRig, "boneLabels" | "bones">,
): number {
  const outline = new Map<number, number>()
  const forearm: Vec3[] = []
  for (let v = 0; v < model.vertexCount; v++) {
    const bone = model.boneLabels[model.skinJoints[v * 4] ?? 0] ?? ""
    // The body is symmetric and so is the stance: the left side stands for both.
    const p: Vec3 = [positions[v * 3] ?? 0, positions[v * 3 + 1] ?? 0, positions[v * 3 + 2] ?? 0]
    if (p[0] < 0) continue
    if (forearmBones.test(bone)) forearm.push(p)
    else if (bodyBones.test(bone)) {
      // Each vertex fills its neighbouring columns too, so a coarse patch of the mesh leaves no hole.
      for (const dy of [-cell, 0, cell])
        for (const dz of [-cell, 0, cell]) {
          const key = column(p[1] + dy, p[2] + dz)
          outline.set(key, Math.max(outline.get(key) ?? 0, p[0]))
        }
    }
  }
  for (let degrees = fullyLoweredArm; degrees > -10; degrees -= 2.5) {
    const place = relaxedArm(rig, "L", degrees)
    const clear = forearm.every((p) => {
      const [x, y, z] = place(p)
      return x - (outline.get(column(y, z)) ?? Number.NEGATIVE_INFINITY) > clearance
    })
    if (clear) return degrees
  }
  return -10
}
