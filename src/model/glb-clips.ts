// Animation clips as glTF animations: one rotation channel per moving bone.
import type { AnnyModel } from "./anny.ts"
import { clipRig } from "./arm-room.ts"
import { buildClip, type ClipId } from "./clips.ts"
import { FLOAT, type GlbBuilder, type Json } from "./glb-builder.ts"

export function writeClips(
  builder: GlbBuilder,
  model: AnnyModel,
  clips: readonly ClipId[],
  positions: Float32Array,
  bones: Float32Array,
  jointBase: number,
): Json[] {
  const rig = clips.length > 0 ? clipRig(model, positions, bones) : null
  return (rig ? clips : []).map((id) => {
    const clip = buildClip(id, rig!)
    const times = builder.accessor({
      bufferView: builder.view(new Float32Array(clip.times)),
      componentType: FLOAT,
      count: clip.times.length,
      type: "SCALAR",
      min: [clip.times[0] ?? 0],
      max: [clip.times.at(-1) ?? 0],
    })
    const samplers: Json[] = []
    const channels: Json[] = []
    // A bone that holds still needs its first key only.
    let firstTime: number | undefined
    const constantTime = () =>
      (firstTime ??= builder.accessor({
        bufferView: builder.view(new Float32Array([0])),
        componentType: FLOAT,
        count: 1,
        type: "SCALAR",
        min: [0],
        max: [0],
      }))
    for (const track of clip.tracks) {
      const bone = model.boneLabels.indexOf(track.bone)
      if (bone < 0) continue
      const first = track.rotations[0] ?? []
      const still = track.rotations.every((q) => q.every((value, k) => value === first[k]))
      const rotations = still ? [first] : track.rotations
      samplers.push({
        input: still ? constantTime() : times,
        output: builder.accessor({
          bufferView: builder.view(new Float32Array(rotations.flat())),
          componentType: FLOAT,
          count: rotations.length,
          type: "VEC4",
        }),
        interpolation: "LINEAR",
      })
      channels.push({ sampler: samplers.length - 1, target: { node: jointBase + bone, path: "rotation" } })
    }
    return { name: clip.name, samplers, channels }
  })
}
