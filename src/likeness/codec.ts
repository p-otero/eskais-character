// Textures travel as encoded images: in the character's data and in its GLB. Encoding needs a canvas, so it lives apart
// from the maths, which unit tests run without one.

export interface Pixels {
  width: number
  height: number
  data: Uint8ClampedArray<ArrayBuffer>
}

export interface EncodedImage {
  bytes: Uint8Array<ArrayBuffer>
  type: "image/jpeg" | "image/png"
}

function canvas2d(width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext("2d", { willReadFrequently: true })
  if (!context) throw new Error("No 2D canvas in this worker.")
  return { canvas, context }
}

export async function encodeImage(pixels: Pixels, type: EncodedImage["type"]): Promise<EncodedImage> {
  const { canvas, context } = canvas2d(pixels.width, pixels.height)
  context.putImageData(new ImageData(pixels.data, pixels.width, pixels.height), 0, 0)
  const blob = await canvas.convertToBlob({ type, quality: 0.88 })
  return { bytes: new Uint8Array(await blob.arrayBuffer()), type }
}

export async function decodeImage(image: EncodedImage): Promise<Pixels> {
  const bitmap = await createImageBitmap(new Blob([image.bytes], { type: image.type }))
  const { width, height } = bitmap
  const { context } = canvas2d(width, height)
  context.drawImage(bitmap, 0, 0)
  bitmap.close()
  return { width, height, data: context.getImageData(0, 0, width, height).data }
}
