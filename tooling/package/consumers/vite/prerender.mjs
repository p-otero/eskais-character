// A static site imports and creates the engine while prerendering, without a browser.
import { createScanEngine } from "@eskais/character"
import { motionStatus } from "@eskais/character/motion"

createScanEngine().dispose()
if (motionStatus !== "planned") throw new Error("Unexpected motion entry.")
