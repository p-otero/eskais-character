// What a site that scans a visitor's photo needs from the packed package, checked in Chrome on a production Vite build
// with the synthetic photos: no network before a scan, download progress, stable errors, aborts, memory, phones.
import assert from "node:assert/strict"
import { devices, type Page as BrowserPage } from "playwright"
import { openPage } from "../browser/serve.mjs"

type Page = Awaited<ReturnType<typeof openPage>>["page"]
interface Outcome {
  types: string[]
  downloads: { loaded: number; total: number }[]
  error: string | null
  thrown: string | null
  ms: number
}

/** Page side: one scan, with an optional action when an event type first arrives. */
const helpers = () => {
  const scope = globalThis as unknown as {
    createScanEngine(options: object): {
      scan(
        input: object,
        options?: object,
      ): AsyncGenerator<{ type: string; loaded: number; total: number; error: { code: string } }>
      dispose(): void
    }
    engine: ReturnType<typeof scope.createScanEngine>
    photo(kind: string): Promise<Blob>
    blank(): Promise<Blob>
    enlarged(side: number): Promise<Blob>
    run(input: object, when?: string, action?: "abort" | "dispose"): Promise<object>
  }
  scope.engine = scope.createScanEngine({ delegate: "CPU", poseModel: "lite" })
  scope.photo = async (kind) => (await fetch(`/s001-${kind}.png`)).blob()
  scope.blank = () => {
    const canvas = new OffscreenCanvas(200, 200)
    canvas.getContext("2d")!.fillRect(0, 0, 200, 200)
    return canvas.convertToBlob()
  }
  scope.enlarged = async (side) => {
    const bitmap = await createImageBitmap(await scope.photo("face"))
    const height = Math.round((side * bitmap.height) / bitmap.width)
    const canvas = new OffscreenCanvas(side, height)
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, side, height)
    return canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 })
  }
  scope.run = async (input, when, action) => {
    const controller = new AbortController()
    const types: string[] = []
    const downloads: object[] = []
    let error: string | null = null
    let thrown: string | null = null
    let started = performance.now()
    try {
      for await (const event of scope.engine.scan(input, { signal: controller.signal })) {
        types.push(event.type)
        if (event.type === "download") downloads.push({ loaded: event.loaded, total: event.total })
        if (event.type === "error") error = event.error.code
        if (event.type === when && action && !controller.signal.aborted) {
          started = performance.now()
          if (action === "abort") controller.abort()
          else scope.engine.dispose()
          action = undefined
        }
      }
    } catch (reason) {
      thrown = (reason as Error).name
    }
    return { types, downloads, error, thrown, ms: Math.round(performance.now() - started) }
  }
}

async function open(dir: string, options: object = {}) {
  const opened = await openPage(dir, "index.html", options)
  await opened.page.goto("https://app.test/index.html?manual")
  await opened.page.waitForFunction(() => "createScanEngine" in globalThis)
  opened.requests.length = 0
  await opened.page.evaluate(helpers)
  return opened
}

function scan(page: Page, input: string, when = "", action = ""): Promise<Outcome> {
  return page.evaluate(
    `(async () => run(${input}, ${JSON.stringify(when)}, ${JSON.stringify(action)} || undefined))()`,
  ) as Promise<Outcome>
}
const both = `{ face: await photo("face"), body: await photo("body") }`

const isEngineRequest = (request: { url: string }) => /worker|\.bin|\.task|\.wasm|jsdelivr|googleapis/.test(request.url)

/** Milliseconds until no worker is left. Chrome may take two seconds to stop one that is busy computing. */
async function workersGone(page: BrowserPage): Promise<number> {
  const started = performance.now()
  while (page.workers().length > 0 && performance.now() - started < 3000) await page.waitForTimeout(50)
  assert.equal(page.workers().length, 0)
  return Math.round(performance.now() - started)
}

const checks: Record<string, (dir: string) => Promise<string>> = {
  async "no network before the scan, download progress, then none"(dir) {
    const { browser, page, requests } = await open(dir)
    try {
      await page.waitForTimeout(1500)
      assert.deepEqual(requests.filter(isEngineRequest), [])
      const first = await scan(page, both)
      assert.equal(first.types.at(-1), "done", JSON.stringify(first))
      assert.equal(first.types[0], "stage")
      assert.ok(first.downloads.length > 1, "progress arrives in steps")
      const loaded = first.downloads.map((step) => step.loaded)
      assert.deepEqual(
        loaded,
        loaded.toSorted((a, b) => a - b),
      )
      assert.equal(loaded.at(-1), first.downloads.at(-1)!.total)
      assert.ok(first.types.lastIndexOf("download") < first.types.indexOf("landmarks"))
      const before = requests.filter(isEngineRequest).length
      const second = await scan(page, both)
      assert.equal(second.types.at(-1), "done")
      assert.equal(second.downloads.length, 0)
      assert.equal(requests.filter(isEngineRequest).length, before)
      return `${String(first.downloads.length)} steps to ${String(first.downloads.at(-1)!.total)} bytes`
    } finally {
      await browser.close()
    }
  },
  async "no face and an unreadable file are error events"(dir) {
    const { browser, page } = await open(dir)
    try {
      assert.equal((await scan(page, `{ face: await blank() }`)).error, "no-face")
      assert.equal((await scan(page, `{ face: new Blob(["not an image"]) }`)).error, "unreadable-image")
      assert.equal((await scan(page, both)).types.at(-1), "done", "and the next scan works")
      return "no-face, unreadable-image"
    } finally {
      await browser.close()
    }
  },
  async "offline, then online again"(dir) {
    const { browser, context, page } = await open(dir)
    try {
      await page.evaluate("(async () => { globalThis.kept = " + both + " })()")
      let online = false
      // First the model hosts unreachable, then the browser's own offline state too.
      await context.route(/jsdelivr|googleapis|\.bin/, (route) =>
        online ? route.fallback() : route.abort("internetdisconnected"),
      )
      const failed = await scan(page, "kept")
      assert.equal(failed.error, "asset-load", JSON.stringify(failed))
      await context.setOffline(true)
      const offline = await scan(page, "kept")
      await context.setOffline(false)
      assert.ok(["offline", "worker"].includes(offline.error ?? ""), JSON.stringify(offline))
      online = true
      assert.equal((await scan(page, "kept")).types.at(-1), "done", "the same engine recovers")
      return `blocked hosts: ${failed.error ?? ""}; offline: ${offline.error ?? ""}; then done`
    } finally {
      await browser.close()
    }
  },
  async "aborting the download stops it and the engine can retry"(dir) {
    const { browser, page } = await open(dir)
    try {
      const aborted = await scan(page, both, "download", "abort")
      assert.equal(aborted.thrown, "AbortError", JSON.stringify(aborted))
      await page.waitForTimeout(300)
      assert.equal(page.workers().length, 0, "the worker is gone")
      assert.equal((await scan(page, both)).types.at(-1), "done")
      return `${String(aborted.ms)} ms`
    } finally {
      await browser.close()
    }
  },
  async "aborting mid-scan ends it at once and the next scan works"(dir) {
    const { browser, page } = await open(dir)
    try {
      const aborted = await scan(page, both, "landmarks", "abort")
      assert.equal(aborted.thrown, "AbortError", JSON.stringify(aborted))
      assert.ok(!aborted.types.includes("done"))
      assert.equal((await scan(page, both)).types.at(-1), "done")
      return `${String(aborted.ms)} ms`
    } finally {
      await browser.close()
    }
  },
  async "dispose mid-scan ends it, frees the worker, and the engine can be used again"(dir) {
    const { browser, page } = await open(dir)
    try {
      const disposed = await scan(page, both, "landmarks", "dispose")
      assert.equal(disposed.thrown, "AbortError", JSON.stringify(disposed))
      const first = await workersGone(page)
      assert.equal((await scan(page, both)).types.at(-1), "done")
      await page.evaluate("engine.dispose()")
      const second = await workersGone(page)
      return `no worker left after ${String(first)} and ${String(second)} ms`
    } finally {
      await browser.close()
    }
  },
  async "memory returns after dispose"(dir) {
    const { browser, page } = await open(dir)
    try {
      const memory = () =>
        page.evaluate(async () => {
          const measure = (performance as unknown as { measureUserAgentSpecificMemory(): Promise<{ bytes: number }> })
            .measureUserAgentSpecificMemory
          return Math.round((await measure.call(performance)).bytes / 1e6)
        })
      const start = await memory()
      for (let run = 0; run < 3; run++) {
        assert.equal((await scan(page, both)).types.at(-1), "done")
      }
      const loaded = await memory()
      await page.evaluate("engine.dispose()")
      await page.waitForTimeout(1000)
      const after = await memory()
      assert.ok(
        after < start + 25,
        `${String(start)} MB, ${String(loaded)} MB after 3 scans, ${String(after)} MB after dispose`,
      )
      return `${String(start)} MB, ${String(loaded)} MB after 3 scans, ${String(after)} MB after dispose`
    } finally {
      await browser.close()
    }
  },
  async "without WebGL nothing is downloaded"(dir) {
    const { browser, page, requests } = await open(dir, {
      args: ["--disable-gpu", "--disable-software-rasterizer"],
    })
    try {
      assert.equal((await scan(page, both)).error, "webgl2-unavailable")
      assert.deepEqual(
        requests.filter((request) => /\.bin|\.task|\.wasm/.test(request.url)),
        [],
      )
      return "webgl2-unavailable"
    } finally {
      await browser.close()
    }
  },
  async "an unsupported browser or an insecure page is an error event"(dir) {
    const { browser, page } = await open(dir)
    try {
      await page.evaluate(() =>
        Object.defineProperty(globalThis, "isSecureContext", { value: false, configurable: true }),
      )
      assert.equal((await scan(page, both)).error, "unsupported")
      await page.evaluate(() => {
        Object.defineProperty(globalThis, "isSecureContext", { value: true, configurable: true })
        Reflect.deleteProperty(globalThis, "OffscreenCanvas")
      })
      assert.equal((await scan(page, both)).error, "unsupported")
      return "unsupported"
    } finally {
      await browser.close()
    }
  },
  async "a phone (emulated Pixel 7, CPU 4× slower) with a photo 4000 px wide"(dir) {
    const { browser, page } = await open(dir, { device: devices["Pixel 7"], cpuThrottle: 4 })
    try {
      const first = await scan(page, `{ face: await enlarged(4000) }`)
      assert.equal(first.types.at(-1), "done", JSON.stringify(first))
      return `${String(first.ms)} ms including the load`
    } finally {
      await browser.close()
    }
  },
}

export async function siteChecks(dir: string): Promise<Record<string, string>> {
  const results: Record<string, string> = {}
  for (const [name, check] of Object.entries(checks)) {
    results[name] = await check(dir).then(
      (detail) => `DONE ${detail}`,
      (error: unknown) => `FAIL ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  return results
}
