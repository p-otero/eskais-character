// Demo assets for the UI library's ModelScan / ModelViewer docs, from a synthetic person (never a real one): a real
// scan of the committed fixture recorded as a replayable event stream, and compact character GLBs, as scanned and
// restyled, with an idle and a wave clip. Usage: bun tooling/demo-assets/export.ts [--subject=s002]
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { gzipSync } from "node:zlib"
import { morphTargetNames, type CompactOptions } from "../../src/model/glb.ts"
import type { RestyleOptions } from "../../src/scan/types.ts"
import { loadAnny } from "../../test/load-anny.ts"
import { buildHarness } from "../browser/build-harness.mjs"
import { openPage, root } from "../browser/serve.mjs"
import { validateGlb } from "../validate-glb.mjs"
import type { SynthManifest } from "../synth/generate.ts"

const subjectId = process.argv.find((arg) => arg.startsWith("--subject="))?.slice(10) ?? "s002"
const out = join(root, "demo-assets")
const fixtures = join(root, "fixtures/synthetic")
const manifest = JSON.parse(readFileSync(join(fixtures, "manifest.json"), "utf8")) as SynthManifest
const subject = manifest.subjects.find((entry) => entry.id === subjectId)
if (!subject) throw new Error(`No fixture subject ${subjectId}.`)
const files = ["character.glb", "character-restyled.glb"]
const changes: RestyleOptions[] = [{}, { outfit: "hoodie", hair: "ponytail" }]
// The targets the docs need: all of the body's first components, the observable face modifiers, every expression.
const compact: CompactOptions = {
  bodyTargets: 3,
  faceModifiers: ["head-scale-horiz", "eye-trans-out", "mouth-scale-horiz", "chin-height"],
  // The ARKit shapes a docs demo animates: blinks, jaw, smile, frown, brows, pucker, funnel.
  expressions: [
    "eyeBlinkLeft",
    "eyeBlinkRight",
    "jawOpen",
    "mouthSmileLeft",
    "mouthSmileRight",
    "mouthFrownLeft",
    "mouthFrownRight",
    "mouthPucker",
    "mouthFunnel",
    "browInnerUp",
    "browDownLeft",
    "browDownRight",
  ],
}

interface StreamEvent {
  type: string
  at: number
  [key: string]: unknown
}

await buildHarness()
const { browser, page } = await openPage(join(root, ".cache/harness"))
let recorded: {
  events: StreamEvent[]
  character: {
    params: { phenotype: Record<string, number>; face: Record<string, number> }
    colors: Record<string, string | null>
    hair: string
    look: { outfit: string }
  }
}
let exported: { glb: string; targetNames: string[] }[]
try {
  await page.evaluate(() =>
    (globalThis as never as { harness: { init(a: string, b: string): Promise<unknown> } }).harness.init("CPU", "full"),
  )
  const images = [
    Array.from(readFileSync(join(fixtures, `${subjectId}-face.png`))),
    Array.from(readFileSync(join(fixtures, `${subjectId}-body.png`))),
  ]
  recorded = await page.evaluate(
    ([face, body]) =>
      (globalThis as never as { harness: { scanStream(a: number[], b: number[]): Promise<never> } }).harness.scanStream(
        face!,
        body!,
      ),
    images,
  )
  exported = await page.evaluate(
    ([options, targets]) =>
      (
        globalThis as never as { harness: { compactGlbs(a: RestyleOptions[], b: CompactOptions): Promise<never> } }
      ).harness.compactGlbs(options, targets),
    [changes, compact] as const,
  )
} finally {
  await browser.close()
}

const names = morphTargetNames(loadAnny())
mkdirSync(out, { recursive: true })
const report: Record<string, unknown> = {}
for (const [index, file] of files.entries()) {
  const glb = Buffer.from(exported[index]!.glb, "base64")
  writeFileSync(join(out, file), glb)
  const { errors } = await validateGlb(glb)
  if (errors.length > 0) throw new Error(`${file}: ${JSON.stringify(errors.slice(0, 3))}`)
  report[file] = {
    bytes: glb.byteLength,
    gzip: gzipSync(glb, { level: 9 }).byteLength,
    targets: exported[index]!.targetNames.length,
  }
}
const first = Buffer.from(exported[0]!.glb, "base64")
const { meshes } = JSON.parse(first.subarray(20, 20 + first.readUInt32LE(12)).toString()) as {
  meshes: { name: string; extras: { targetNames: string[]; targetScales: number[] } }[]
}
const { targetNames, targetScales } = meshes.find((mesh) => mesh.name === "body")!.extras

// The stream, with its weights re-aligned to the compact GLBs' targets and multiplied by their scales.
const remap = (weights: number[]) =>
  targetNames.map((name, index) => {
    const full = names.indexOf(name)
    return Math.round((full < 0 ? 0 : (weights[full] ?? 0)) * (targetScales[index] ?? 1) * 1e5) / 1e5
  })
const events = recorded.events.map((event) => {
  if (event.type === "progress") return { ...event, weights: remap(event["weights"] as number[]) }
  if (event.type === "model") return { type: "model", at: event.at, glb: files[0], targetNames }
  if (event.type === "done")
    return {
      type: "done",
      at: event.at,
      character: { glb: files[0], ...recorded.character, weights: remap(event["weights"] as number[]) },
    }
  if (event.type === "landmarks")
    return { ...event, points: (event["points"] as number[]).map((value) => Math.round(value * 1e4) / 1e4) }
  return event
})
writeFileSync(
  join(out, "scan-replay.json"),
  JSON.stringify({
    note: "A recorded scan of a synthetic person (tooling/synth, CC0). Weights are aligned with targetNames and already multiplied by targetScales, so they apply to the GLBs here as they are. Mask events carry their bytes base64-encoded in data (row-major, 0-255 person confidence).",
    subject: subjectId,
    targetNames,
    targetScales,
    events,
  }) + "\n",
)

// The synthetic photos, listed in a generator manifest so the image guard re-renders and verifies them.
for (const kind of ["face", "body"] as const)
  copyFileSync(join(fixtures, `${subjectId}-${kind}.png`), join(out, `photo-${kind}.png`))
const images = manifest.images
  .filter((image) => image.subject === subjectId)
  .map((image) => ({ ...image, file: `photo-${image.kind}.png` }))
writeFileSync(
  join(out, "manifest.json"),
  JSON.stringify({ ...manifest, count: 1, subjects: [subject], images }, null, 2) + "\n",
)
writeFileSync(join(out, "sizes.json"), JSON.stringify(report, null, 2) + "\n")
console.log(JSON.stringify(report, null, 2))
