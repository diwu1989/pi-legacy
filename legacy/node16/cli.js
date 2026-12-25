#!/usr/bin/env node
// The `pi` command of the Node 16 build. Upstream's launcher uses node:module's compile cache, which Node 16 lacks.
import "./node16-polyfills.js";

// Upstream's releases need Node 22: do not announce them, and do not let `pi update` install one over this build.
process.env.PI_SKIP_VERSION_CHECK ??= "1";
process.env.PI_SELF_UPDATE_COMMAND ??= "pi-node16-update";

await import("./cli-runtime.js");
