// Visual side-by-side for the report: held-out synthetic people (left) next to the parameters the scan fitted (right),
// rendered by the repo's generator, so the image guard can re-render and verify them.
// Scans with the real engine in Chrome. Usage: bun tooling/calibrate/side-by-side.ts [--count=4]
import { createHash } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Phenotype } from "../../src/model/anny.ts"
import { loadAnny } from "../../test/load-anny.ts"
import { imageText, type ManifestImage, type SynthManifest } from "../synth/generate.ts"
import { encodePng } from "../synth/png.ts"
import { renderComparison, renderSubject } from "../synth/render.ts"
import type { HairProportions } from "../../src/model/hair.ts"
import type { CharacterColors, Hex } from "../../src/scan/types.ts"
import { buildHarness } from "../browser/build-harness.mjs"
import { openPage } from "../browser/serve.mjs"
import { generatorVersion, makeSubjects, type Rgb, type Subject } from "../synth/subjects.ts"

const count = Number(process.argv.find((a) => a.startsWith("--count="))?.slice(8) ?? "4")
const out = "docs/images"
const model = loadAnny()
mkdirSync(out, { recursive: true })
const subjects: (Subject & { fitted: Subject })[] = []
const images: ManifestImage[] = []
const rgb = (hex: Hex): Rgb => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as Rgb
interface Scan {
  params: { phenotype: Phenotype; face: Record<string, number> }
  colors: CharacterColors
  closestHair: string
  hairProportions: HairProportions
}
await buildHarness()
const { browser, page } = await openPage(".cache/harness")
await page.evaluate(() =>
  (globalThis as never as { harness: { init(a: string, b: string): Promise<unknown> } }).harness.init("CPU", "full"),
)
for (const truth of makeSubjects(model, 24, 1).slice(0, count)) {
  const photos = renderSubject(model, truth)
  const files = [photos.face, photos.body].map((image) => Array.from(encodePng(image.width, image.height, image.rgba)))
  const scan = (await page.evaluate(
    ([face, body]) =>
      (globalThis as never as { harness: { scan(...args: unknown[]): Promise<unknown> } }).harness.scan(
        face,
        body,
        undefined,
        true,
      ),
    files,
  )) as Scan
  const fitted: Subject = {
    ...truth,
    id: `${truth.id}-fit`,
    phenotype: scan.params.phenotype,
    face: Object.fromEntries(
      Object.entries(scan.params.face).map(([label, value]) => [label, Math.round(value * 1e4) / 1e4]),
    ),
    colors: {
      skin: rgb(scan.colors.skin),
      eyes: rgb(scan.colors.eyes),
      hair: rgb(scan.colors.hair),
      brows: rgb(scan.colors.brows),
      beard: scan.colors.beard && rgb(scan.colors.beard),
    },
    hair: scan.closestHair,
    hairProportions: scan.hairProportions,
  }
  const subject = { ...truth, fitted }
  subjects.push(subject)
  const rendered = renderComparison(model, truth, fitted)
  for (const kind of ["face", "body"] as const) {
    const image = rendered[kind]
    const bytes = encodePng(image.width, image.height, image.rgba, imageText(truth, kind, 1))
    const name = `${truth.id}-${kind}.png`
    writeFileSync(join(out, name), bytes)
    images.push({
      file: name,
      kind,
      subject: truth.id,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    })
  }
  console.log(`${truth.id}: hair ${truth.hair} → ${fitted.hair}`)
}
await browser.close()
const manifest: SynthManifest & { note: string } = {
  generator: generatorVersion,
  note: "Truth (left) and fitted character (right) for held-out synthetic people; tooling/calibrate/side-by-side.ts.",
  seed: 1,
  count: subjects.length,
  subjects,
  images,
}
writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n")
