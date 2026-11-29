export { pinnedAssets, assetIds } from "./assets.ts"
export type { AssetId, PinnedAsset } from "./assets.ts"
export { createScanEngine } from "./engine.ts"
export type { DownloadProgress, LoadOptions, ScanEngine, ScanEngineOptions } from "./engine.ts"
export { AssetIntegrityError, AssetLoadError } from "./loader.ts"
export { ScanError, scanErrorCodes } from "./errors.ts"
export type { AssetUrls } from "./loader.ts"
export { CapabilityError } from "./errors.ts"
export type { Delegate } from "./detect.ts"
export type {
  Character,
  CharacterColors,
  CharacterLook,
  CharacterParams,
  HairChoice,
  LookOptions,
  OutfitId,
  RestyleOptions,
  Hex,
  ScanErrorCode,
  ScanEvent,
  ScanHints,
  ScanInput,
  ScanOptions,
  ScanStage,
  StyleId,
} from "./types.ts"
export { hairCatalogue } from "../model/hair.ts"
export { stylePresets, styleIds } from "../model/style.ts"
export type { StylePreset } from "../model/style.ts"
export { outfitIds } from "../model/outfit.ts"
export { defaultLook } from "./look.ts"
export type { HairStyle, HairLength } from "../model/hair.ts"

import type { ScanEngine, ScanEngineOptions } from "./engine.ts"
import { createScanEngine } from "./engine.ts"
import type { ScanEvent, ScanInput, ScanOptions } from "./types.ts"

let shared: ScanEngine | undefined

/** One-call form of the contract: `for await (const e of scanCharacter({ face, body }, { signal }))`. */
export function scanCharacter(
  input: ScanInput,
  options: ScanOptions & { engine?: ScanEngineOptions } = {},
): AsyncGenerator<ScanEvent, void, undefined> {
  shared ??= createScanEngine(options.engine)
  const { engine: _engine, ...scanOptions } = options
  return shared.scan(input, scanOptions)
}
