// One material per mesh, with its images inside the GLB. `extras.eskais` tells renderers what each one is.
import type { CharacterMesh, MeshMaterial } from "./character.ts"
import type { GlbBuilder, Json } from "./glb-builder.ts"

/** For meshes built from the parameters alone. */
const plainMaterials: Partial<Record<CharacterMesh["name"], MeshMaterial>> = {
  body: { role: "skin", roughness: 1 },
  eyes: { role: "eyes", roughness: 0.3 },
  hair: { role: "hair", roughness: 1 },
}

export function writeMaterials(builder: GlbBuilder, meshes: CharacterMesh[], hairStyle: string) {
  const images: Json[] = []
  const known = new Map<Uint8Array, number>()
  const texture = (image: NonNullable<MeshMaterial["color"]>) => {
    let index = known.get(image.bytes)
    if (index === undefined) {
      index = images.length
      images.push(builder.image(image))
      known.set(image.bytes, index)
    }
    return { index }
  }
  const materials = meshes.map((mesh): Json => {
    const material = mesh.material ?? plainMaterials[mesh.name] ?? { role: "skin", roughness: 1 }
    const { role } = material
    return {
      name: mesh.name === "body" ? "skin" : mesh.name,
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        ...(material.color ? { baseColorTexture: texture(material.color) } : {}),
        ...(material.sheen ? { metallicRoughnessTexture: texture(material.sheen) } : {}),
        metallicFactor: 0,
        roughnessFactor: material.roughness,
      },
      ...(material.normal ? { normalTexture: texture(material.normal) } : {}),
      ...(material.alpha === "mask" ? { alphaMode: "MASK", alphaCutoff: 0.4 } : {}),
      ...(material.alpha === "blend" ? { alphaMode: "BLEND" } : {}),
      ...(role === "hair" || role === "glasses" ? { doubleSided: true } : {}),
      // Cards reflect like plastic sheets; strands would send most of that light elsewhere.
      ...(role === "hair" ? { extensions: { KHR_materials_specular: { specularFactor: 0.35 } } } : {}),
      ...(material.clearcoat
        ? { extensions: { KHR_materials_clearcoat: { clearcoatFactor: 1, clearcoatRoughnessFactor: 0.03 } } }
        : {}),
      extras: {
        eskais: { role },
        ...(role === "hair" ? { hairStyle } : {}),
      },
    }
  })
  return { materials, images, textures: images.map((_, source) => ({ source, sampler: 0 })) }
}
