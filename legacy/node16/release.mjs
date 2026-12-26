#!/usr/bin/env node
// Releases the Node 16 build of the current main on GitHub, where every installed one finds it: builds upstream's
// bundle and the package from it, runs the end-to-end tests on Node 16, then publishes the tarball.
// Usage: node legacy/node16/release.mjs [--dry-run]   (--dry-run does everything but publish)
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LATEST_VERSION_FILE, PACKAGE_NAME, REPOSITORY, tagOf, tarballOf, versionOf } from "./releases.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const dryRun = process.argv.includes("--dry-run");
const read = (command, ...args) => execFileSync(command, args, { cwd: root, encoding: "utf8" }).trim();
const run = (command, ...args) => execFileSync(command, args, { cwd: root, stdio: "inherit" });

/** The commit to release: what is on GitHub's main, with nothing on top. */
function releasedCommit() {
	const commit = read("git", "rev-parse", "HEAD");
	if (dryRun) return commit;
	read("git", "fetch", "origin", "main");
	if (read("git", "status", "--porcelain") !== "") throw new Error("There are uncommitted changes.");
	if (commit !== read("git", "rev-parse", "FETCH_HEAD")) throw new Error("HEAD is not the main branch on GitHub.");
	return commit;
}

/** One more than the highest revision released of this upstream version. */
function nextVersion() {
	const { version } = JSON.parse(readFileSync(join(root, "packages", "coding-agent", "package.json"), "utf8"));
	const prefix = tagOf(versionOf(version, ""));
	const tags = read("gh", "api", "--paginate", `repos/${REPOSITORY}/releases`, "--jq", ".[].tag_name").split("\n");
	const revisions = tags.filter((tag) => tag.startsWith(prefix)).map((tag) => Number(tag.slice(prefix.length)));
	return versionOf(version, Math.max(0, ...revisions) + 1);
}

if (Number(process.versions.node.split(".")[0]) < 22) {
	throw new Error(`Upstream builds on Node 22 or newer, this is ${process.version}: run \`nvm use 24\` first.`);
}
const commit = releasedCommit();
const version = nextVersion();
console.log(`Releasing ${version} of ${commit.slice(0, 10)}`);
run("npm", "run", "build");
run("node", join(here, "build.mjs"), version);
run("node", "--test", join(here, "test.mjs"));

const latest = join(here, "dist", LATEST_VERSION_FILE);
writeFileSync(latest, `${JSON.stringify({ version, packageName: PACKAGE_NAME })}\n`);
if (dryRun) {
	console.log(`Dry run: ${version} is built and tested, not published.`);
} else {
	const notes = `Pi for Node 16. Update an installed one with \`pi update\`; to install it the first time:

\`\`\`bash
npm install -g --ignore-scripts https://github.com/${REPOSITORY}/releases/download/${tagOf(version)}/${tarballOf(version)}
\`\`\``;
	const files = [join(here, "dist", tarballOf(version)), latest];
	run("gh", "release", "create", tagOf(version), ...files, "--repo", REPOSITORY, "--target", commit, "--title", version, "--notes", notes, "--latest");
}
