// Renders what the engine exports for the evaluation faces next to the photos.
// Usage: bun tooling/eval/preview.ts [--set heldOut | --only 00216,01464] [--views front,side,back,body] [--columns 4] [--name x].
// Writes .local/preview/<name>/ (never committed).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { build } from "vite"
import { openPage, root } from "../browser/serve.mjs"
import { landmarkError } from "./landmark-error.ts"
import type { Preview } from "./preview/page.ts"
import set from "./synthhuman.json" with { type: "json" }

const arg = (name: string, fallback: string) => {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback
}
const group = arg("set", "") as "faces" | "seen" | "heldOut" | ""
const ids = group
  ? set[group].map(({ id }) => id)
  : arg("only", "00216,00663,00699,01368,01680,02884,03551,03990").split(",")
const views = arg("views", "front,side").split(",").filter(Boolean) as Parameters<Preview["run"]>[1]
const out = join(root, ".local/preview", arg("name", "latest"))
mkdirSync(out, { recursive: true })
if (!process.argv.includes("--built")) await build({ configFile: join(import.meta.dirname, "preview/vite.config.ts") })

const flat = (points: number[], aspect: number) =>
  Array.from({ length: points.length / 3 }, (_, k) => [points[k * 3]! * aspect, points[k * 3 + 1]!]).flat()
const errors: number[] = []
const queue = [...ids]
async function work() {
  const { browser, page } = await openPage(join(root, ".cache/preview"), "index.html")
  try {
    await page.evaluate(() => (globalThis as never as { preview: Preview }).preview.init())
    for (let id = queue.shift(); id; id = queue.shift()) {
      const photo = readFileSync(join(root, `.cache/eval/synthhuman/${id}.png`))
      writeFileSync(join(out, `${id}-original.png`), photo)
      const result = await page.evaluate(
        ([data, shots]) => (globalThis as never as { preview: Preview }).preview.run(data, shots),
        [photo.toString("base64"), views] as const,
      )
      for (const [name, data] of Object.entries(result.images))
        writeFileSync(join(out, `${id}-${name}.png`), Buffer.from(data, "base64"))
      if (result.drawn)
        errors.push(landmarkError(flat(result.seen, result.aspect), flat(result.drawn, 480 / 640)) * 100)
      const { size, times, hair, closest, colors, glasses } = result
      console.log(id, JSON.stringify({ hair, closest, glasses, size, times, colors }))
    }
  } finally {
    await browser.close()
  }
}
await Promise.all(Array.from({ length: Math.min(4, ids.length) }, work))
errors.sort((a, b) => a - b)
console.log(`median landmark error ${(errors[errors.length >> 1] ?? 0).toFixed(2)} (${String(errors.length)})`)
const names = ["original", ...views]
const columns = Number(arg("columns", String(Math.max(1, Math.floor(10 / names.length))))) * names.length
writeFileSync(
  join(out, "sheet.html"),
  `<!doctype html><style>body{margin:0;display:grid;grid-template-columns:repeat(${String(columns)},1fr);gap:2px}img{display:block;width:100%;aspect-ratio:.8;object-fit:cover}</style>${ids
    .toSorted()
    .flatMap((id) => names.map((name) => `<img src="${id}-${name}.png">`))
    .join("")}`,
)
const { browser, page } = await openPage(out, "sheet.html")
await page.setViewportSize({ width: 1800, height: 300 })
await page.screenshot({ path: join(out, "sheet.png"), fullPage: true })
await browser.close()
console.log(join(out, "sheet.png"))
