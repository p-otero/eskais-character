// Main-thread side: owns the worker and turns its messages into an async event stream. Nothing heavy runs here, so a
// scan never blocks the UI thread.

import { bundledAssetUrls } from "./asset-urls.ts"
import type { Delegate } from "./detect.ts"
import { errorCode, errorMessage, ScanError } from "./errors.ts"
import type { AssetUrls } from "./loader.ts"
import type { WorkerRequest, WorkerResponse } from "./protocol.ts"
import type { ExportInput } from "./export.ts"
import { resolveLook } from "./look.ts"
import type { Character, RestyleOptions, ScanEvent, ScanInput, ScanOptions } from "./types.ts"

export interface ScanEngineOptions {
  /** Where to load each pinned asset from, when the host serves its own copies (same bytes, same SHA-256). */
  assetUrls?: AssetUrls
  /** MediaPipe delegate: "auto" tries the GPU and falls back to the CPU. */
  delegate?: Delegate | "auto"
  /** Pose model: "lite" (5.8 MB) or "full" (9.4 MB, more accurate). */
  poseModel?: "lite" | "full"
  /**
   * Where the worker script is served, for bundlers that don't emit `new Worker(new URL(…, import.meta.url))` targets
   * (bun's): copy `@eskais/character/worker` (dist/worker.js) to your static files and point here. Same origin only.
   */
  workerUrl?: string | URL
  /** Creates the worker yourself; overrides `workerUrl`. */
  createWorker?: () => Worker
}

export interface DownloadProgress {
  loaded: number
  total: number
}

export interface LoadOptions {
  signal?: AbortSignal
  /** Bytes after decompression, of everything a scan needs. */
  onProgress?: (progress: DownloadProgress) => void
}

export interface Loaded {
  /** Whether MediaPipe got the GPU. */
  delegate: Delegate
  ms: number
}

export interface ScanEngine {
  /**
   * Starts the worker and downloads the models, if they aren't loaded yet. Optional: `scan()` does it. Rejects with a
   * ScanError ("unsupported", "webgl2-unavailable", "offline", "asset-load", "asset-integrity" or "worker"); the next
   * call tries again. Aborting stops the download when nothing else waits for it.
   */
  load(options?: LoadOptions): Promise<Loaded>
  /** `load()` as a property: reading it starts the download. */
  readonly ready: Promise<Loaded>
  scan(input: ScanInput, options?: ScanOptions): AsyncGenerator<ScanEvent, void, undefined>
  /**
   * Re-exports a scanned character with another style, stylisation, outfit, hair or colours, without the photo:
   * everything it needs is in the Character. Rejects with a ScanError.
   */
  restyle(character: Character, options: RestyleOptions): Promise<Character>
  /** Test hook: landmarks of one image, without a scan. */
  detect(kind: "face" | "body", image: Blob | ImageBitmap): Promise<Extract<WorkerResponse, { type: "detected" }>>
  /**
   * Stops the worker and frees its memory (models, WASM heap, WebGL context). Scans in flight throw an AbortError. The
   * engine stays usable: the next scan loads again, from the HTTP cache.
   */
  dispose(): void
}

/** Longest side a photo is processed at: phone cameras go far beyond what the detectors use, and 48 MP is 190 MB. */
const maxPhotoSide = 2048

function defaultWorker(): Worker {
  return new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "eskais-character-scan" })
}

function failure(error: unknown): Extract<ScanEvent, { type: "error" }> {
  return { type: "error", error: { code: errorCode(error), message: errorMessage(error) } }
}

function requireBrowser(): void {
  const scope = globalThis as Record<string, unknown>
  if (scope["isSecureContext"] === false || !globalThis.crypto?.subtle)
    throw new ScanError("unsupported", "Scanning needs a secure page (https or localhost).")
  if (typeof Promise.withResolvers !== "function")
    throw new ScanError("unsupported", "This browser is too old to scan.")
  for (const name of ["Worker", "WebAssembly", "OffscreenCanvas", "createImageBitmap"])
    if (scope[name] === undefined) throw new ScanError("unsupported", `Scanning needs ${name}, which is missing here.`)
}

/** A copy, so transferring it to the worker never detaches the caller's bitmap, at most `maxPhotoSide` long. */
async function toBitmap(source: Blob | ImageBitmap): Promise<ImageBitmap> {
  const full = await createImageBitmap(source)
  const ratio = maxPhotoSide / Math.max(full.width, full.height)
  if (ratio >= 1) return full
  try {
    return await createImageBitmap(full, {
      resizeWidth: Math.round(full.width * ratio),
      resizeHeight: Math.round(full.height * ratio),
      resizeQuality: "high",
    })
  } finally {
    full.close()
  }
}

type Message = WorkerResponse | { type: "disposed" }

/** One worker, from its start until it is disposed or fails. */
interface Session {
  worker: Worker
  ready: Promise<Loaded>
  reject(error: unknown): void
  loaded: boolean
  /** Callers waiting for the models; when the last one aborts, the download stops. */
  waiting: number
  progress: DownloadProgress | null
  onProgress: Set<(progress: DownloadProgress) => void>
  listeners: Map<number, (message: Message) => void>
}

function disposedError(): DOMException {
  return new DOMException("The scan engine was disposed.", "AbortError")
}

/** Rejects with the signal's reason as soon as it aborts; the promise itself goes on. */
async function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise
  signal.throwIfAborted()
  const aborted = Promise.withResolvers<never>()
  const abort = () => aborted.reject(signal.reason as Error)
  signal.addEventListener("abort", abort, { once: true })
  try {
    return await Promise.race([promise, aborted.promise])
  } finally {
    signal.removeEventListener("abort", abort)
  }
}

/** Creating an engine does nothing: no worker and no network until the first `scan()`, `load()` or `restyle()`. */
export function createScanEngine(options: ScanEngineOptions = {}): ScanEngine {
  let current: Session | undefined
  let nextId = 1

  function end(session: Session, message: Message, error: unknown): void {
    if (current === session) current = undefined
    session.worker.terminate()
    session.reject(error)
    for (const listener of session.listeners.values()) listener(message)
    session.listeners.clear()
    session.onProgress.clear()
  }

  function start(): Session {
    requireBrowser()
    const worker = options.createWorker
      ? options.createWorker()
      : options.workerUrl
        ? new Worker(options.workerUrl, { type: "module", name: "eskais-character-scan" })
        : defaultWorker()
    const { promise, resolve, reject } = Promise.withResolvers<Loaded>()
    // Every caller awaits it too; this only keeps an abandoned load from being an unhandled rejection.
    promise.catch(() => undefined)
    const session: Session = {
      worker,
      ready: promise,
      reject,
      loaded: false,
      waiting: 0,
      progress: null,
      onProgress: new Set(),
      listeners: new Map(),
    }
    worker.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
      const message = event.data
      switch (message.type) {
        case "ready":
          session.loaded = true
          resolve({ delegate: message.delegate, ms: message.ms })
          return
        case "download":
          session.progress = { loaded: message.loaded, total: message.total }
          for (const listener of session.onProgress) listener(session.progress)
          return
        case "init-error":
          end(session, { type: "disposed" }, new ScanError(message.code, message.message))
          return
        default:
          session.listeners.get(message.id)?.(message)
      }
    })
    worker.addEventListener("error", (event) => {
      const message = event.message || "The scan worker failed."
      // A crash mid-scan ends every scan in flight with an error event.
      end(session, { type: "error", id: 0, code: "worker", message }, new ScanError("worker", message))
    })
    const init: WorkerRequest = {
      type: "init",
      urls: { ...bundledAssetUrls(), ...options.assetUrls },
      delegate: options.delegate ?? "auto",
      poseModel: options.poseModel ?? "full",
    }
    worker.postMessage(init)
    return session
  }

  async function loadSession({ signal, onProgress }: LoadOptions = {}): Promise<{ session: Session; loaded: Loaded }> {
    signal?.throwIfAborted()
    const session = (current ??= start())
    if (onProgress) {
      session.onProgress.add(onProgress)
      if (session.progress && !session.loaded) onProgress(session.progress)
    }
    session.waiting++
    try {
      return { session, loaded: await abortable(session.ready, signal) }
    } finally {
      session.waiting--
      if (onProgress) session.onProgress.delete(onProgress)
      if (signal?.aborted && session.waiting === 0 && !session.loaded && current === session)
        end(session, { type: "disposed" }, disposedError())
    }
  }

  const load = async (loadOptions?: LoadOptions) => (await loadSession(loadOptions)).loaded

  /** Sends one request and resolves with its answer. */
  async function request<T extends WorkerResponse["type"]>(
    session: Session,
    type: T,
    build: (id: number) => WorkerRequest,
    transfer: Transferable[] = [],
  ): Promise<Extract<WorkerResponse, { type: T }>> {
    const id = nextId++
    return new Promise((resolve, reject) => {
      session.listeners.set(id, (message) => {
        session.listeners.delete(id)
        if (message.type === type) resolve(message as Extract<WorkerResponse, { type: T }>)
        else if (message.type === "error") reject(new ScanError(message.code, message.message))
        else reject(disposedError())
      })
      session.worker.postMessage(build(id), transfer)
    })
  }

  async function* scan(input: ScanInput, scanOptions: ScanOptions = {}): AsyncGenerator<ScanEvent, void, undefined> {
    const { signal } = scanOptions
    signal?.throwIfAborted()
    const queue: (Message | { type: "loaded"; session: Session } | { type: "failed"; error: unknown })[] = []
    let wake: (() => void) | undefined
    const push = (message: (typeof queue)[number]) => {
      queue.push(message)
      wake?.()
    }
    const next = async () => {
      for (;;) {
        signal?.throwIfAborted()
        const message = queue.shift()
        if (message) return message
        const { promise, resolve } = Promise.withResolvers<void>()
        wake = resolve
        const abort = () => resolve()
        signal?.addEventListener("abort", abort, { once: true })
        // oxlint-disable-next-line no-await-in-loop -- events arrive one at a time; each wait is for the next one
        await promise
        signal?.removeEventListener("abort", abort)
        wake = undefined
      }
    }

    const loadStarted = performance.now()
    const wasLoaded = current?.loaded === true
    if (!wasLoaded) yield { type: "stage", stage: "load" }
    loadSession({
      ...(signal ? { signal } : {}),
      onProgress: (progress) => push({ type: "download", ...progress }),
    }).then(
      ({ session }) => push({ type: "loaded", session }),
      (error: unknown) => push({ type: "failed", error }),
    )
    let session: Session | undefined
    while (!session) {
      // oxlint-disable-next-line no-await-in-loop -- see next()
      const message = await next()
      if (message.type === "download") yield message
      else if (message.type === "loaded") session = message.session
      else if (message.type === "failed") {
        if (message.error instanceof DOMException) throw message.error
        yield failure(message.error)
        return
      }
    }
    if (!wasLoaded) yield { type: "stage", stage: "load", ms: performance.now() - loadStarted }

    let face: ImageBitmap | undefined
    let body: ImageBitmap | null = null
    try {
      face = await toBitmap(input.face)
      body = input.body ? await toBitmap(input.body) : null
    } catch {
      face?.close()
      yield { type: "error", error: { code: "unreadable-image", message: "A photo could not be decoded." } }
      return
    }
    // Aborted or disposed while the photos were decoding: the worker never sees them.
    if (signal?.aborted || current !== session) {
      face.close()
      body?.close()
      signal?.throwIfAborted()
      throw disposedError()
    }
    const id = nextId++
    let finished = false
    session.listeners.set(id, push)
    const run: WorkerRequest = {
      type: "scan",
      id,
      face,
      body,
      hints: scanOptions.hints ?? {},
      look: scanOptions.look ?? {},
    }
    session.worker.postMessage(run, body ? [face, body] : [face])
    try {
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- see next()
        const message = await next()
        if (message.type === "event") {
          finished = message.event.type === "done"
          yield message.event
        } else if (message.type === "end") return
        else if (message.type === "disposed") throw disposedError()
        else if (message.type === "error") {
          finished = true
          yield { type: "error", error: { code: message.code, message: message.message } }
          return
        }
      }
    } finally {
      session.listeners.delete(id)
      // Aborted, or the consumer stopped iterating: the worker drops the scan at its next stage.
      if (!finished) {
        const cancel: WorkerRequest = { type: "cancel", id }
        session.worker.postMessage(cancel)
      }
    }
  }

  return {
    load,
    get ready() {
      return load()
    },
    scan,
    async restyle(character, changes) {
      const { session } = await loadSession()
      const input: ExportInput = {
        params: character.params,
        colors: { ...character.colors, ...changes.colors },
        hairId: changes.hair ?? character.hair.id,
        look: resolveLook(changes, character.look),
        quality: character.quality,
      }
      return (await request(session, "restyled", (id) => ({ type: "restyle", id, input }))).character
    },
    async detect(kind, image) {
      const { session } = await loadSession()
      const bitmap = await toBitmap(image)
      return request(session, "detected", (id) => ({ type: "detect", id, kind, image: bitmap }), [bitmap])
    },
    dispose() {
      if (current) end(current, { type: "disposed" }, disposedError())
    },
  }
}
