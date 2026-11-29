// The only module allowed to touch the network (lint: character/no-network-outside-loader). It fetches pinned assets
// and verifies their SHA-256 before anything uses them; it never sends data, only GETs.

import { pinnedAssets, type AssetId } from "./assets.ts"

export class AssetLoadError extends Error {
  override name = "AssetLoadError"
}

/** The browser reports it has no connection. */
export class AssetOfflineError extends AssetLoadError {
  override name = "AssetOfflineError"
}

export class AssetIntegrityError extends Error {
  override name = "AssetIntegrityError"
}

function hex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

export type AssetUrls = Partial<Record<AssetId, string>>

export interface FetchOptions {
  signal?: AbortSignal
  /** Bytes of this asset received so far (decompressed, so they end at the pinned size). */
  onProgress?: (id: AssetId, loaded: number) => void
}

/**
 * Whether this code runs in a classic worker. Bundlers differ: Vite and webpack start `new Worker(…, { type: "module" })`
 * as a module worker, Next's Turbopack as a classic one that loads chunks with importScripts. MediaPipe ships a loader
 * for each. A module worker throws on importScripts, even with no arguments; a classic one does nothing.
 */
export function isClassicWorker(): boolean {
  const scope = globalThis as { importScripts?: (...urls: string[]) => void }
  if (typeof scope.importScripts !== "function") return false
  try {
    scope.importScripts()
    return true
  } catch {
    return false
  }
}

/**
 * Fetches a pinned asset from the host's copy when there is one, else from its pinned URL; when the host's copy can't
 * be loaded at all (a bundler that didn't emit it), from the pinned URL. Either way the bytes must match the pin.
 */
export async function fetchPinned(id: AssetId, urls: AssetUrls, options: FetchOptions = {}): Promise<ArrayBuffer> {
  const pinned = pinnedAssets[id]
  const own = urls[id]
  if (own && own !== pinned.url)
    try {
      return await fetchFrom(id, own, options)
    } catch (error) {
      if (!(error instanceof AssetLoadError)) throw error
    }
  return fetchFrom(id, pinned.url, options)
}

/** The body as it arrives, into one buffer of the pinned size: nothing longer than the pin is kept. */
async function readBody(id: AssetId, response: Response, onProgress: FetchOptions["onProgress"]): Promise<Uint8Array> {
  const pinned = pinnedAssets[id]
  const bytes = new Uint8Array(pinned.bytes)
  let loaded = 0
  const reader = response.body?.getReader()
  if (!reader) return new Uint8Array(await response.arrayBuffer())
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- chunks arrive in order
    const { done, value } = await reader.read()
    if (done) break
    if (loaded + value.byteLength > pinned.bytes) {
      // oxlint-disable-next-line no-await-in-loop -- the loop ends here
      await reader.cancel()
      throw new AssetIntegrityError(`${id} is larger than its pinned ${String(pinned.bytes)} bytes.`)
    }
    bytes.set(value, loaded)
    loaded += value.byteLength
    onProgress?.(id, loaded)
  }
  return loaded === pinned.bytes ? bytes : bytes.subarray(0, loaded)
}

async function fetchFrom(id: AssetId, url: string, { signal, onProgress }: FetchOptions): Promise<ArrayBuffer> {
  const pinned = pinnedAssets[id]
  let response: Response
  try {
    response = await fetch(url, {
      method: "GET",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "force-cache",
      ...(signal ? { signal } : {}),
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw failedRequest(id)
  }
  if (!response.ok) throw new AssetLoadError(`Could not load ${id} (${String(response.status)}).`)
  // A dev server or a static host that answers a missing file with its index page: not our file, so not a tampered one.
  if (response.headers.get("content-type")?.startsWith("text/html"))
    throw new AssetLoadError(`Could not load ${id}: the server answered with a page.`)
  let bytes: Uint8Array
  try {
    bytes = await readBody(id, response, onProgress)
  } catch (error) {
    if (signal?.aborted || error instanceof AssetIntegrityError) throw error
    throw failedRequest(id)
  }
  if (bytes.byteLength !== pinned.bytes)
    throw new AssetIntegrityError(`${id} is ${String(bytes.byteLength)} bytes; the pin says ${String(pinned.bytes)}.`)
  const digest = hex(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>))
  if (digest !== pinned.sha256) throw new AssetIntegrityError(`${id} does not match its pinned SHA-256.`)
  return bytes.buffer as ArrayBuffer
}

function failedRequest(id: AssetId): AssetLoadError {
  return navigator.onLine === false
    ? new AssetOfflineError(`Could not load ${id}: the browser is offline.`)
    : new AssetLoadError(`Could not load ${id}: the request failed.`)
}

/** A verified asset as a same-origin blob URL, for MediaPipe's loader, which wants URLs. */
export async function pinnedBlobUrl(
  id: AssetId,
  urls: AssetUrls,
  type: string,
  options: FetchOptions = {},
): Promise<string> {
  const bytes = await fetchPinned(id, urls, options)
  return URL.createObjectURL(new Blob([bytes], { type }))
}
