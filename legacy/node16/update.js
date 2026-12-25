#!/usr/bin/env node
// What `pi update` runs in the Node 16 build in place of npm (see cli.js).
console.error(
	`This is the Node 16 build of Pi. Upstream's releases need Node 22, so \`pi update\` does not install them.
To update, merge upstream into the pi-legacy checkout, rebuild, and install the new tarball: legacy/node16/README.md.`,
);
process.exit(1);
