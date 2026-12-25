#!/usr/bin/env node
// The `pi` command of the Node 16 build. Upstream's launcher uses node:module's compile cache, which Node 16 lacks.
import "./node16-polyfills.js";
import "./cli-runtime.js";
