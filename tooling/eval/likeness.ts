// How much the character looks like the person, on pinned photorealistic faces of Microsoft's SynthHuman (rendered people,
// CDLA-Permissive-2.0). Evaluation only: never calibrate on them, never commit them. The hair rules were tuned while
// looking at `faces` and `seen`; `heldOut` was labelled before its first run. Writes .local/likeness/<name>/.
// Usage: bun run eval:likeness [-- --set heldOut] [--body masculine] [--only 00216,01464] [--name x]
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { buildHarness } from "../browser/build-harness.mjs"
import { openPage, root } from "../browser/serve.mjs"
import { landmarkError } from "./landmark-error.ts"
import set from "./synthhuman.json" with { type: "json" }

const arg = (name: string) => {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}
const only = arg("only")?.split(",")
const faces = set[(arg("set") ?? "faces") as "faces" | "seen" | "heldOut"].filter(
  (face) => !only || only.includes(face.id),
)
const options = arg("body") ? { body: arg("body") } : {}
const cache = join(root, ".cache/eval/synthhuman")
const out = join(root, ".local/likeness", arg("name") ?? "latest")
mkdirSync(cache, { recursive: true })
mkdirSync(out, { recursive: true })

async function photo(face: (typeof faces)[number]): Promise<Buffer> {
  const path = join(cache, `${face.id}.png`)
  let bytes: Buffer
  if (existsSync(path)) bytes = readFileSync(path)
  else {
    const response = await fetch(`${set.mirror}/resolve/${set.revision}/${face.path}`)
    if (!response.ok) throw new Error(`${face.id}: HTTP ${String(response.status)}`)
    bytes = Buffer.from(await response.arrayBuffer())
  }
  if (createHash("sha256").update(bytes).digest("hex") !== face.sha256) throw new Error(`${face.id}: wrong SHA-256.`)
  writeFileSync(path, bytes)
  return bytes
}

interface Portrait {
  error?: string
  hair: { id: string; length: string; overlap: number | null }
  photo: number[]
  render: number[] | null
  image: string
}

await buildHarness()
const queue = await Promise.all(faces.map(async (face) => ({ face, bytes: await photo(face) })))
const results: {
  id: string
  error: number | null
  expected: string
  got: string
  ok: boolean
  style: boolean
  overlap: number
}[] = []
const cells = new Map<string, string>()

async function run(): Promise<void> {
  const { browser, page } = await openPage(join(root, ".cache/harness"))
  try {
    await page.evaluate(() =>
      (globalThis as never as { harness: { init(a: string, b: string): Promise<unknown> } }).harness.init(
        "auto",
        "full",
      ),
    )
    for (let next = queue.pop(); next; next = queue.pop()) {
      const { face, bytes } = next
      const result = (await page.evaluate(
        ([data, scanOptions]) =>
          (globalThis as never as { harness: { portrait(...args: unknown[]): Promise<unknown> } }).harness.portrait(
            data,
            scanOptions,
          ),
        [bytes.toString("base64"), options] as const,
      )) as Portrait
      if (result.error) {
        console.error(`${face.id}: ${result.error}`)
        continue
      }
      const error = result.render ? landmarkError(result.photo, result.render) : null
      results.push({
        id: face.id,
        error,
        expected: `${face.hair.length} (${face.hair.styles.join("/")})`,
        got: `${result.hair.length} (${result.hair.id})`,
        ok: result.hair.length === face.hair.length,
        style: face.hair.styles.includes(result.hair.id),
        overlap: result.hair.overlap ?? 0,
      })
      writeFileSync(join(out, `${face.id}-photo.png`), bytes)
      writeFileSync(join(out, `${face.id}-character.png`), Buffer.from(result.image, "base64"))
      cells.set(
        face.id,
        `<figure><img src="${face.id}-photo.png"><img src="${face.id}-character.png"><figcaption>${face.id} · ${error === null ? "no face" : (error * 100).toFixed(1)} · ${result.hair.id}</figcaption></figure>`,
      )
    }
  } finally {
    await browser.close()
  }
}
await Promise.all(Array.from({ length: Math.min(4, faces.length) }, run))

results.sort((a, b) => a.id.localeCompare(b.id))
const errors = results
  .flatMap((result) => (result.error === null ? [] : [result.error * 100]))
  .toSorted((a, b) => a - b)
const share = (key: "ok" | "style") =>
  `${String(results.filter((result) => result[key]).length)}/${String(results.length)}`
const summary = {
  landmarkErrorMedian: errors[errors.length >> 1],
  landmarkErrorMean: errors.reduce((sum, value) => sum + value, 0) / errors.length,
  undetected: results.length - errors.length,
  hairLength: share("ok"),
  hairStyle: share("style"),
  hairOverlapMean: results.reduce((sum, result) => sum + result.overlap, 0) / results.length,
}
writeFileSync(join(out, "results.json"), `${JSON.stringify({ options, summary, results }, null, 2)}\n`)
writeFileSync(
  join(out, "sheet.html"),
  `<!doctype html><meta charset="utf-8"><style>body{margin:8px;font:12px sans-serif;display:grid;grid-template-columns:repeat(7,1fr);gap:8px}figure{margin:0}img{width:50%;aspect-ratio:3/4;object-fit:cover}</style>${[
    ...cells,
  ]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([, cell]) => cell)
    .join("")}`,
)
const { browser, page } = await openPage(out, "sheet.html")
await page.setViewportSize({ width: 1700, height: 900 })
await page.screenshot({ path: join(out, "sheet.png"), fullPage: true })
await browser.close()
console.table(
  results.map(({ id, error, expected, got }) => ({ id, error: error && +(error * 100).toFixed(2), expected, got })),
)
console.log(summary, out)
