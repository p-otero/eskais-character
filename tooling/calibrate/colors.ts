// Skin, eye and brow colour accuracy on cached synthetic detections (hair and beard go through the engine: `perf`): bun tooling/calibrate/colors.ts [--seed=1]
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { deltaE, sampleFaceColors } from "../../src/scan/colors.ts"
import { decodePng } from "../synth/png.ts"
import type { Subject } from "../synth/subjects.ts"

const seeds = (process.argv.find((a) => a.startsWith("--seed="))?.slice(7) ?? "1,2000").split(",")
const rows: { subject: Subject; colors: ReturnType<typeof sampleFaceColors> }[] = []
for (const seed of seeds) {
  const dir = `.cache/detections/seed-${seed}`
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const data = JSON.parse(readFileSync(join(dir, file), "utf8")) as {
      subject: Subject
      face: { landmarks: number[] | null }
    }
    if (!data.face.landmarks) continue
    const png = decodePng(readFileSync(join(dir, file.replace(".json", "-face.png"))))
    rows.push({
      subject: data.subject,
      colors: sampleFaceColors({ width: png.width, height: png.height, data: png.rgba }, data.face.landmarks),
    })
  }
}
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(xs.length, 1)
const median = (xs: number[]) => [...xs].toSorted((a, b) => a - b)[xs.length >> 1] ?? 0
for (const key of ["skin", "eyes", "brows"] as const) {
  const errors = rows.map(({ subject, colors }) => deltaE(subject.colors[key], colors[key]))
  console.log(
    `${key.padEnd(6)} ΔE mean ${mean(errors).toFixed(1)} median ${median(errors).toFixed(1)} (n ${String(errors.length)})`,
  )
}
