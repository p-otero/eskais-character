// Restyle re-exports a scanned character with other hair, clothes, skin tone or body, without the photo.
import assert from "node:assert/strict"
import { validateGlb } from "../../validate-glb.mjs"
import { fixture, manifest } from "../fixtures.mjs"
import { openPage, root } from "../serve.mjs"

async function assertValid(glb, name) {
  const { errors, warnings } = await validateGlb(Buffer.from(glb, "base64"))
  assert.deepEqual([errors, warnings], [[], []], `${name} is a valid GLB`)
}

async function scanned(index, check) {
  const { browser, page } = await openPage(`${root}/.cache/harness`)
  try {
    await page.evaluate(() => globalThis.harness.init("CPU", "full"))
    const { id } = manifest.subjects[index]
    const images = [fixture(id, "face"), fixture(id, "body")]
    const scan = await page.evaluate(([face, body]) => globalThis.harness.scan(face, body, undefined, true), images)
    await check(page, scan, (options) => page.evaluate((change) => globalThis.harness.restyleLast(change), options))
  } finally {
    await browser.close()
  }
}

export async function hairClothesAndToneCanBeChanged() {
  await scanned(1, async (page, scan, restyle) => {
    const changes = {
      "the same": {},
      "another hair": { hair: "ponytail" },
      "another outfit": { outfit: "hoodie" },
      "another tone": { colors: { skin: "#8a5a3c" } },
    }
    const files = {}
    for (const [name, options] of Object.entries(changes)) {
      const { glb, look, hair } = await restyle(options)
      assert.equal(look.outfit, options.outfit ?? "casual")
      assert.equal(hair, options.hair ?? scan.hair)
      await assertValid(glb, name)
      files[name] = glb
    }
    assert.equal(new Set(Object.values(files)).size, Object.keys(files).length, "every change shows in the file")
    for (const hair of [scan.hair, "none"]) {
      const drawn = await page.evaluate((id) => globalThis.harness.renderGlb([], null, 0, 0, { hair: id }), hair)
      assert.deepEqual(drawn.clips, ["idle", "wave"], "it keeps its clips")
      assert.ok(drawn.covered > 20_000, `it draws (${String(drawn.covered)} pixels)`)
    }
  })
}

export async function theBodyCanBeSwitchedAndComesBack() {
  await scanned(3, async (_page, scan, restyle) => {
    const bodies = {}
    for (const body of ["masculine", "feminine"]) {
      bodies[body] = await restyle({ body })
      assert.equal(bodies[body].body.type, body)
      await assertValid(bodies[body].glb, `the ${body} body`)
    }
    const { feminine, masculine } = bodies
    assert.ok(feminine.params.phenotype.gender - masculine.params.phenotype.gender > 0.3, "the bodies differ")
    assert.deepEqual((await restyle({ body: "auto" })).params, scan.params, "the photo's body comes back exactly")
  })
}
