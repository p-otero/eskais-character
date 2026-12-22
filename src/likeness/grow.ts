// Hair grown strand by strand from the scalp. The photo's hair mask says where it is and how far it stands off the head,
// and the direction its strands run in the photo steers the ones that show; the rest follow how hair falls.
import type { RgbaImage } from "../scan/colors.ts"
import type { PersonMask } from "../scan/detect.ts"
import { hairEnvelope, type EnvelopeInput } from "./envelope.ts"
import { readPhotoHair } from "./photo-hair.ts"
import { add, clamp, cross, dot, luminance, randomizer, smoothstep, unit, type V3 } from "./vec.ts"

const step = 0.004
/** Points kept per strand. */
export const guidePoints = 12
const guideCount = 4200

const tangent = (v: V3, n: V3): V3 => add(v, n, -dot(v, n))

export interface GrowInput extends EnvelopeInput {
  /** 1 where hair grows from, per vertex. */
  scalp: Float32Array
  image: RgbaImage
  mask: PersonMask
  /** The photo's own hair colour, linear: strands vary around it. */
  color: readonly number[]
}

export interface Guides {
  /** `guidePoints` per strand, root first. */
  points: Float32Array
  /** Brightness per point, relative to the hair's colour. */
  shades: Float32Array
  /** 0 against the head, 1 on the outside, per strand. */
  layers: Float32Array
  long: boolean
  /** Share of the roots the photo shows that are under its hair. */
  covered: number
}

export function growHair(input: GrowInput): Guides {
  const { head, scalp, eyeMid, eyeDistance: d, image, mask, pose, curly } = input
  const random = randomizer(7)
  const photo = readPhotoHair(image, mask, (pose.scale * d) / 60)
  const {
    centre,
    look,
    right,
    up,
    vertex,
    project,
    cell,
    shows,
    outward,
    standOff,
    long,
    end,
    locate,
    wall,
    belowEars,
  } = hairEnvelope(input, photo)

  // Hair over the forehead below where hair grows from is a fringe: those strands come forward and down.
  let forehead = 0
  let fringed = 0
  for (let v = 0; v < scalp.length; v++) {
    const p = vertex(v)
    if (
      scalp[v]! > 0.2 ||
      p[1] < eyeMid[1] + 0.55 * d ||
      p[1] > eyeMid[1] + 1.1 * d ||
      Math.abs(p[0]) > 0.75 * d ||
      p[2] < eyeMid[2] - 0.3 * d
    )
      continue
    const q = project(p)
    const pixel = cell(q[0], q[1])
    if (pixel < 0) continue
    forehead++
    if (photo.cover[pixel]! > 0.5) fringed++
  }
  const fringe = forehead > 0 && fringed / forehead > 0.2

  const crown: V3 = [0, centre[1] + 1.6 * d, centre[2] - 0.5 * d]
  const fallDirection = (p: V3, n: V3, side: number): V3 => {
    const height = clamp((p[1] - centre[1]) / (1.6 * d), 0, 1)
    const front = clamp((p[2] - centre[2]) / d, -1, 1)
    const away = unit(tangent(add(p, crown, -1), n))
    const down = tangent([0, -1, 0], n)
    if (long)
      return unit(
        add(
          add(add([0, 0, 0], away, 0.5 * height), down, 1.1),
          tangent([fringe && front > 0.4 ? 0.15 * side : side, 0, fringe ? 0.7 * height : -0.35 * height], n),
          height,
        ),
      )
    if (fringe) return unit(add(away, down, 0.5))
    return unit(tangent([0.15 * side, front > 0 ? 0.35 * height - 0.8 * (1 - height) : -0.6, -1 * height - 0.45], n))
  }

  // Roots, evenly over the scalp.
  const areas: number[] = []
  let total = 0
  for (let t = 0; t < head.length; t += 3) {
    const grow = (scalp[head[t]!]! + scalp[head[t + 1]!]! + scalp[head[t + 2]!]!) / 3
    if (grow > 0.1) {
      const [a, b, c] = [vertex(head[t]!), vertex(head[t + 1]!), vertex(head[t + 2]!)]
      total += Math.hypot(...cross(add(b, a, -1), add(c, a, -1))) / 2
    }
    areas.push(total)
  }
  let seen = 0
  let accepted = 0
  const points: number[] = []
  const shades: number[] = []
  const layers: number[] = []
  const mean = Math.max(luminance(input.color), 1e-4)

  for (let g = 0; g < guideCount; g++) {
    const pick = ((g + random()) / guideCount) * total
    let low = 0
    let high = areas.length - 1
    while (low < high) {
      const middle = (low + high) >> 1
      if (areas[middle]! < pick) low = middle + 1
      else high = middle
    }
    const [a, b, c] = [vertex(head[low * 3]!), vertex(head[low * 3 + 1]!), vertex(head[low * 3 + 2]!)]
    let [u, v] = [random(), random()]
    if (u + v > 1) [u, v] = [1 - u, 1 - v]
    const root = add(add(a, add(b, a, -1), u), add(c, a, -1), v)
    const rootPixel = shows(project(root))
    // Near the head's outline a small error in the fit puts a root on the background or the forehead: the less the
    // photo faces it, the more the other half of the head decides.
    const facing = dot(outward(root), look)
    if (rootPixel >= 0 && facing > 0.15) {
      seen++
      let cover = photo.cover[rootPixel]!
      const mirrored: V3 = [-root[0], root[1], root[2]]
      const other = shows(project(mirrored))
      if (other >= 0 && dot(outward(mirrored), look) > facing) {
        const own = smoothstep(0.15, 0.7, facing)
        cover = cover * own + photo.cover[other]! * (1 - own)
      }
      if (cover < 0.45) continue
      accepted++
    } else {
      // The half the photo doesn't show wears what the other does.
      const mirrored: V3 = [-root[0], root[1], root[2]]
      const other = dot(outward(mirrored), look) > 0.3 ? shows(project(mirrored)) : -1
      if (other >= 0 && photo.cover[other]! < 0.45) continue
    }
    const off = standOff(root)
    const layer = 0.12 + 0.88 * Math.sqrt(random())
    // Curls stand off the head every way; only the lowest ones hang.
    const hangs = long && (!curly || root[1] < centre[1] + (0.2 + 0.5 * random()) * d)
    const scatter: V3 = [random() - 0.5, random() - 0.5, random() - 0.5]
    const bangs = curly && fringe && root[2] > centre[2] + 0.8 * d
    const reach = hangs
      ? 1.2
      : curly
        ? clamp(0.02 + 1.5 * off * layer, bangs ? 0.055 : 0.02, 0.17) * (0.8 + 0.4 * random())
        : clamp(0.012 + 2.1 * off + (fringe && root[2] > centre[2] ? 0.05 : 0), 0.014, 0.13) * (0.75 + 0.4 * random())
    const stopAt = end + random() ** 2 * 0.03
    const side = Math.sign(root[0] + (random() - 0.5) * 0.016) || 1
    // On the crown strands start within the hair's own thickness: rising out of a bare parting they would form a ridge
    // on each side of it.
    const lifted = curly ? 0 : smoothstep(0.75 * d, 1.3 * d, root[1] - centre[1])
    const start = add(root, outward(root), layer * off * lifted)
    const path: V3[] = [start]
    const shade: number[] = []
    let p = start
    let direction = fallDirection(root, outward(root), side)
    let lost = 0
    let s = 0
    while (s < reach) {
      const n = outward(p)
      const q = project(p)
      const pixel = shows(q)
      let want = curly
        ? unit(add(tangent(scatter, n), tangent([0, -1, 0], n), hangs || bangs ? 1.6 : 0.25))
        : fallDirection(p, n, side)
      if (pixel >= 0 && !curly) {
        const strength = photo.flow[pixel * 3 + 2]!
        if (photo.cover[pixel]! > 0.6 && strength > 0.15) {
          const [fx, fy] = [photo.flow[pixel * 3]!, photo.flow[pixel * 3 + 1]!]
          let along = unit(tangent(add(add([0, 0, 0], right, fx), up, -fy), n))
          if (dot(along, add(direction, want)) < 0) along = add([0, 0, 0], along, -1)
          want = unit(add(want, along, 2.6 * strength))
        }
        if (photo.wide[pixel]! < 0.75) {
          const [gx, gy] = [
            photo.wide[Math.min(pixel + 2, photo.wide.length - 1)]! - photo.wide[Math.max(pixel - 2, 0)]!,
            photo.wide[Math.min(pixel + 2 * photo.width, photo.wide.length - 1)]! -
              photo.wide[Math.max(pixel - 2 * photo.width, 0)]!,
          ]
          const size = Math.hypot(gx, gy)
          if (size > 1e-3)
            want = unit(
              add(
                want,
                tangent(add(add([0, 0, 0], right, gx / size), up, -gy / size), n),
                1.6 * (0.75 - photo.wide[pixel]!),
              ),
            )
        }
      }
      if (pixel >= 0) {
        if (photo.cover[pixel]! < 0.4) {
          if (++lost > (long ? 3 : 1)) break
        } else lost = 0
        const at = pixel * 3
        const value = 0.2126 * photo.color[at]! + 0.7152 * photo.color[at + 1]! + 0.0722 * photo.color[at + 2]!
        shade.push(photo.cover[pixel]! > 0.6 ? clamp(value / mean, 0.3, 1.9) : (shade.at(-1) ?? 0.8))
      } else shade.push(shade.at(-1) ?? 0.75)
      direction = unit(tangent(add(add([0, 0, 0], direction, 0.6), want, 0.4), n))
      let next = add(p, direction, step)
      const at = locate(next)
      const surface = wall(at)
      // Shoulders: the hair slides to the front or the back of them rather than through.
      if (belowEars(at) && surface > at.radius + 0.02) {
        const forward = next[2] > centre[2] - 0.01 ? 1 : -1
        next = [p[0] - Math.sign(p[0]) * step * 0.6, p[1] - step * 0.3, p[2] + forward * step]
        const again = locate(next)
        if (wall(again) > again.radius + 0.05) break
      } else {
        const rise = 1 - (1 - lifted) * Math.exp(-s / 0.02)
        const target = surface + 0.0015 + layer * standOff(next) * rise * (bangs ? 0.35 : 1)
        const pull = clamp(target - at.radius, -step, step * 1.2)
        next = add(next, outward(next), pull)
        const settled = locate(next)
        const floor = wall(settled) + 0.001
        if (settled.radius < floor) next = add(next, outward(next), floor - settled.radius)
      }
      p = next
      path.push(p)
      s += step
      if (hangs && p[1] < stopAt) break
    }
    if (lost) path.length = Math.max(path.length - lost, 1)
    if (path.length < 3) continue

    layers.push(layer)
    for (let k = 0; k < guidePoints; k++) {
      const along = (k / (guidePoints - 1)) * (path.length - 1)
      const i = Math.min(Math.floor(along), path.length - 2)
      points.push(...add(path[i]!, add(path[i + 1]!, path[i]!, -1), along - i))
      shades.push((shade[Math.min(Math.floor(along), shade.length - 1)] ?? 0.8) ** 0.65)
    }
  }
  return {
    points: Float32Array.from(points),
    shades: Float32Array.from(shades),
    layers: Float32Array.from(layers),
    long,
    covered: seen ? accepted / seen : 0,
  }
}
