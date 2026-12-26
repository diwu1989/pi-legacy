#!/usr/bin/env node
// The `pi` command of the Node 16 build. Upstream's launcher uses node:module's compile cache, which Node 16 lacks.
import "./node16-polyfills.js";

// Upstream's releases need Node 22: `pi update` installs this build's own ones. build.mjs fills in the command.
process.env.PI_SELF_UPDATE_COMMAND ??= "%SELF_UPDATE_COMMAND%";

await import("./cli-runtime.js");
