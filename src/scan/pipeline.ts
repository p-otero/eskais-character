// The scan, inside the worker: detect, sample colours, fit body then face, pick hair, export. Streams events as it
// goes; the photo's pixels are read once into memory for colour sampling and dropped with the bitmap.

import manifest from "../../assets/anny/anny.json" with { type: "json" }
import bodyCalibration from "../../assets/anny/body-calibration.json" with { type: "json" }
import bodyPriorData from "../../assets/anny/body-prior.json" with { type: "json" }
import facePriorData from "../../assets/anny/face-prior.json" with { type: "json" }
import faceMap from "../../assets/anny/face-landmarks.json" with { type: "json" }
import {
  bodyCoefficients,
  evaluateShape,
  neutralPhenotype,
  parseAnny,
  type AnnyManifest,
  type AnnyModel,
  type Phenotype,
} from "../model/anny.ts"
import { morphTargetNames, morphWeights, writeCharacterGlb, type CharacterColors } from "../model/glb.ts"
import { hairStyle } from "../model/hair.ts"
import { encodeImage } from "../likeness/codec.ts"
import { captureLikeness } from "../likeness/capture.ts"
import { cropReach } from "../likeness/parts.ts"
import { photoHairId } from "../model/like-character.ts"
import { withStature } from "./body-type.ts"
import { exportCharacter } from "./export.ts"
import { resolveLook } from "./look.ts"
import { hairColor, hex, sampleFaceColors } from "./colors.ts"
import type { Detectors, PersonMask } from "./detect.ts"
import { ScanError } from "./errors.ts"
import { createBodyFeatureModel, fitBody, type BodyCalibration } from "./fit-body.ts"
import { fitFace, type FaceLandmarkMap } from "./fit-face.ts"
import { fitHairToPhoto, viewHead } from "./fit-hair.ts"
import { outlineThresholds, readHairOutline } from "./hair-outline.ts"
import { loadHairAsset } from "./hair-asset.ts"
import { readHairMasks } from "./hair-mask.ts"
import { fetchPinned, type AssetUrls, type FetchOptions } from "./loader.ts"
import { downsampleMask } from "./mask.ts"
import { readHairTexture, textureThresholds } from "./texture.ts"
import { bodyFeatureNames, measureBody } from "./measure-body.ts"
import { alignedFaceShape, predictLinear, type FacePrior, type LinearPrior } from "./priors.ts"
import type { ScanRequest } from "./protocol.ts"
import type { CharacterParams, ScanEvent, ScanStage } from "./types.ts"

export interface ScanContext {
  emit(event: ScanEvent, transfer?: Transferable[]): void
  cancelled(): boolean
}

export class ScanCancelled extends Error {
  override name = "ScanCancelled"
}

let modelPromise: Promise<AnnyModel> | undefined

export function loadModel(urls: AssetUrls, options: FetchOptions = {}): Promise<AnnyModel> {
  modelPromise ??= fetchPinned("annyModel", urls, options).then((buffer) => parseAnny(buffer, manifest as AnnyManifest))
  return modelPromise
}

function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

function readPixels(image: ImageBitmap) {
  const canvas = new OffscreenCanvas(image.width, image.height)
  const context = canvas.getContext("2d", { willReadFrequently: true })
  if (!context) throw new Error("No 2D canvas in this worker.")
  context.drawImage(image, 0, 0)
  const pixels = context.getImageData(0, 0, image.width, image.height)
  // Shrink the canvas so its backing store with the photo is released now, not at GC.
  canvas.width = 1
  canvas.height = 1
  return pixels
}

function emitMask(context: ScanContext, source: "face" | "body", mask: PersonMask): void {
  const small = downsampleMask(mask)
  context.emit({ type: "mask", source, width: small.width, height: small.height, data: small.data }, [
    small.data.buffer,
  ])
}

function points2d(landmarks: Float32Array, stride: number): Float32Array {
  const count = landmarks.length / stride
  const out = new Float32Array(count * 2)
  for (let index = 0; index < count; index++) {
    out[index * 2] = landmarks[index * stride] ?? 0
    out[index * 2 + 1] = landmarks[index * stride + 1] ?? 0
  }
  return out
}

export async function runScan(
  detectors: Detectors,
  request: ScanRequest,
  context: ScanContext,
  urls: AssetUrls = {},
): Promise<void> {
  const model = await loadModel(urls)
  const timings: Partial<Record<ScanStage, number>> = {}
  let stageStart = 0
  let currentStage: ScanStage | undefined
  const stage = async (next: ScanStage | null) => {
    if (currentStage) {
      const ms = performance.now() - stageStart
      timings[currentStage] = ms
      context.emit({ type: "stage", stage: currentStage, ms })
    }
    // The stages themselves are synchronous: a cancel message is only read when the worker's event loop turns.
    await nextTask()
    if (context.cancelled()) throw new ScanCancelled("The scan was cancelled.")
    currentStage = next ?? undefined
    stageStart = performance.now()
    if (next) context.emit({ type: "stage", stage: next })
  }
  const warnings: string[] = []
  const look = resolveLook(request.look)

  await stage("detect-face")
  const face = detectors.detectFace(request.face)
  if (!face) throw new ScanError("no-face", "No face found in the face photo.")
  const faceLandmarks = points2d(face.landmarks, 3)
  context.emit({ type: "landmarks", source: "face", points: faceLandmarks, aspect: face.width / face.height }, [
    faceLandmarks.buffer,
  ])
  // The face photo's person mask comes from the pose model too: a head-and-shoulders photo is enough for it.
  const faceMask = detectors.detectBody(request.face)?.mask
  if (faceMask) emitMask(context, "face", faceMask)

  await stage("colors")
  const { hair: hairMask, beard: beardMask } = readHairMasks(
    detectors.detectHair(request.face),
    detectors.detectParts(request.face, face.landmarks, cropReach.head),
    face.landmarks,
    face,
  )
  const covers = detectors.detectParts(request.face, face.landmarks, cropReach.face)
  const pixels = readPixels(request.face)
  request.face.close()
  const sampled = sampleFaceColors(pixels, face.landmarks)
  const { coherence, beard } = readHairTexture(pixels, face.landmarks, hairMask, beardMask)
  // Hair that can't be read takes the brows' colour.
  const colors: CharacterColors = {
    skin: sampled.skin,
    eyes: sampled.eyes,
    brows: sampled.brows,
    hair: hairColor(pixels, hairMask) ?? sampled.brows,
    beard: beard ? sampled.lowerFace : null,
  }

  let measured: ReturnType<typeof measureBody> = null
  if (request.body) {
    await stage("detect-body")
    const body = detectors.detectBody(request.body)
    request.body.close()
    if (!body) warnings.push("No body found in the body photo; the body keeps average proportions.")
    else {
      const bodyLandmarks = points2d(body.landmarks, 4)
      context.emit({ type: "landmarks", source: "body", points: bodyLandmarks, aspect: body.width / body.height }, [
        bodyLandmarks.buffer,
      ])
      if (body.mask) emitMask(context, "body", body.mask)
      measured = body.mask ? measureBody(body.landmarks, body.mask, body.width, body.height) : null
      if (!measured) warnings.push("The body outline was not found; the body keeps average proportions.")
    }
  }

  await stage("export")
  const targetNames = morphTargetNames(model)
  const base = writeCharacterGlb({
    model,
    body: bodyCoefficients(model, neutralPhenotype),
    face: new Float32Array(model.faceModifierLabels.length),
    colors,
    hair: hairStyle("none"),
    outfit: look.outfit,
    mode: "base",
  })
  context.emit({ type: "model", glb: base.glb, targetNames }, [base.glb.buffer])

  let phenotype: Phenotype = neutralPhenotype
  const emptyFace = new Float32Array(model.faceModifierLabels.length)
  const stature = request.hints.heightCm ? request.hints.heightCm / 100 : undefined
  let bodyQuality: number | null = null
  let bodyStature = stature ?? null
  if (measured) {
    await stage("fit-body")
    const bodyPrior = bodyPriorData as LinearPrior
    const features = measured.features
    const prior = {
      mean: predictLinear(
        bodyPrior,
        bodyFeatureNames.map((name) => features[name]),
      ),
      sigma: bodyPrior.residualSigma,
    }
    const fit = fitBody(
      model,
      bodyCalibration as BodyCalibration,
      measured.features,
      {
        prior,
        ...(stature === undefined ? {} : { stature }),
        onIteration: (current, iteration, iterations) => {
          const weights = morphWeights(model, bodyCoefficients(model, current), emptyFace)
          context.emit({ type: "progress", value: (0.6 * (iteration + 1)) / iterations, weights }, [weights.buffer])
        },
      },
      createBodyFeatureModel(model),
    )
    phenotype = fit.phenotype
    bodyStature = fit.stature
    bodyQuality = Math.max(0, Math.min(1, measured.confidence * Math.exp(-Math.max(fit.residual - 1, 0) / 2)))
  }
  if (!measured && stature !== undefined) phenotype = withStature(model, neutralPhenotype, stature)
  const body = bodyCoefficients(model, phenotype)

  await stage("fit-face")
  const facePrior = facePriorData as FacePrior
  const priorFace = predictLinear(
    facePrior,
    alignedFaceShape(face.landmarks, face.width, face.height, facePrior.landmarks, facePrior.meanShape),
  )
  const faceFit = fitFace(model, faceMap as FaceLandmarkMap, body, face, {
    prior: priorFace,
    // Only modifiers the landmarks predict on held-out synthetic people (R² ≥ 0.15) move; the rest stay at the prior.
    free: model.faceModifierLabels.map((_, index) => (facePrior.r2?.[index] ?? 0) >= 0.15),
    lambda: 2e-5,
    onIteration: (current, iteration, iterations) => {
      const weights = morphWeights(model, body, current)
      context.emit({ type: "progress", value: 0.6 + (0.35 * (iteration + 1)) / iterations, weights }, [weights.buffer])
    },
  })
  if (faceFit.rmsMm > 4) warnings.push("The face fit is loose; a frontal, evenly lit face photo works best.")

  await stage("hair")
  const view = viewHead(model, evaluateShape(model, { body, face: faceFit.face }), faceFit.pose, face)
  const outline = readHairOutline(hairMask, face.landmarks, face)
  const curly = coherence !== null && coherence < textureThresholds.curly
  const hair = fitHairToPhoto(await loadHairAsset(urls), view, hairMask, { ...outline, curly })

  await stage("likeness")
  const likeness = await captureLikeness({
    model,
    map: faceMap as FaceLandmarkMap,
    body,
    face: faceFit.face,
    expression: faceFit.expression,
    pose: faceFit.pose,
    detection: face,
    image: pixels,
    hair: outline.length === "none" && outline.area < outlineThresholds.buzz ? null : hairMask,
    beard: beardMask,
    curly,
    colors,
    parts: covers,
    encode: encodeImage,
  })

  await stage("export")
  const fitted: CharacterParams = {
    phenotype,
    face: Object.fromEntries(model.faceModifierLabels.map((label, index) => [label, faceFit.face[index] ?? 0])),
  }
  const character = await exportCharacter(model, {
    body: { type: request.hints.body ?? "auto", fitted, measured: measured !== null, stature: bodyStature },
    colors: {
      skin: hex(likeness.colors.skin),
      eyes: hex(likeness.colors.eyes),
      hair: hex(likeness.colors.hair),
      brows: hex(likeness.colors.brows),
      beard: likeness.colors.beard && hex(likeness.colors.beard),
      top: likeness.colors.top && hex(likeness.colors.top),
    },
    hairId: likeness.likeness.hair ? photoHairId : hair.id,
    closestHair: hair.id,
    likeness: likeness.likeness,
    hairProportions: hair.proportions,
    look,
    quality: {
      face: Math.max(0, Math.min(1, 1 - faceFit.rmsMm / 8)),
      body: bodyQuality,
      hair: hair.overlap,
      warnings,
    },
  })
  await stage(null)
  context.emit({ type: "progress", value: 1, weights: character.weights.slice() })
  context.emit({ type: "done", character }, [character.glb.buffer])
}
