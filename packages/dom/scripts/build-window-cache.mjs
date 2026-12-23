// Compiles the exact CommonJS Window bundle and warms the empty Window plus a test-like workload.
import { rmSync } from "node:fs";

import { cacheArtifact } from "./encode-cached-bundle.mjs";

cacheArtifact("window");
rmSync("dist/window.cjs.map", { force: true });
