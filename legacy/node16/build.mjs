#!/usr/bin/env node
// Builds the Node 16 package of Pi from upstream's finished bundle: lowers its syntax to Node 16, loads polyfills.js
// first, and packs the result with its few runtime dependencies into one tarball that installs offline.
//
// Runs on the Node version upstream requires, after `npm run build`. Usage: node legacy/node16/build.mjs
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import rewritePattern from "regexpu-core";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");
const source = join(repoRoot, "packages", "coding-agent");
const sourceBundle = join(source, "dist", "bundle");
const output = join(here, "dist", "package");
const outputBundle = join(output, "dist", "bundle");
const TARGET = "node16.20";
/** Loaded at run time from node_modules; everything else is inside the bundle. */
const RUNTIME_DEPENDENCIES = ["@silvia-odwyer/photon-node", "jiti", "quickjs-wasi"];
/** Runs from a data: URL (see scripts/build-coding-agent-bundle.mjs), so the polyfills go into the file itself. */
const SELF_CONTAINED = "codemode-worker.js";

/** Sends imports of builtin modules through the polyfilled module objects. */
const builtinsPlugin = {
	name: "builtins",
	setup(api) {
		api.onResolve({ filter: /.*/ }, ({ path, importer }) => {
			if (importer.startsWith(sourceBundle) && isBuiltin(path)) return { path, namespace: "builtin" };
		});
		api.onLoad({ filter: /.*/, namespace: "builtin" }, ({ path }) => ({
			contents: `module.exports = globalThis.__piNode16Require(${JSON.stringify(path)});`,
			loader: "js",
		}));
	},
};

/** Leaves the bundle's files separate: they import each other by relative path. */
const separateFilesPlugin = {
	name: "separate-files",
	setup(api) {
		api.onResolve({ filter: /^\.\.?\// }, ({ importer, path }) =>
			importer.startsWith(sourceBundle) ? { path, external: true } : undefined,
		);
	},
};

/** What undici's fetch offers servers. Node 16's zlib has no zstd, so a server that chose it could not be read. */
const ACCEPT_ENCODING = '"br, gzip, deflate, zstd"';
let acceptEncodings = 0;

/** Edits what neither esbuild nor a polyfill can: `v`-flag regular expressions, rewritten to `u`, and the offer of zstd. */
const sourceEditsPlugin = {
	name: "source-edits",
	setup(api) {
		api.onLoad({ filter: /\.js$/ }, ({ path }) => {
			if (!path.startsWith(sourceBundle)) return;
			const text = readFileSync(path, "utf8").replaceAll(ACCEPT_ENCODING, () => {
				acceptEncodings++;
				return '"br, gzip, deflate"';
			});
			const contents = text.replace(
				/\bRegExp\(("(?:[^"\\]|\\.)*"),"([a-z]*v[a-z]*)"\)/g,
				(_, pattern, flags) => {
					const rewritten = rewritePattern(JSON.parse(pattern), flags, {
						unicodeSetsFlag: "transform",
						unicodePropertyEscapes: "transform",
					});
					return `RegExp(${JSON.stringify(rewritten)},"${flags.replace("v", "u")}")`;
				},
			);
			const missed = contents.match(/\bRegExp\([^()]{0,200},\s*["'`][a-z]*v[a-z]*["'`]\)/);
			if (missed) throw new Error(`${path}: cannot rewrite the regular expression ${missed[0]}`);
			return { contents, loader: "js" };
		});
	},
};

const options = {
	absWorkingDir: repoRoot,
	bundle: true,
	format: "esm",
	legalComments: "none",
	logLevel: "warning",
	minifySyntax: true,
	minifyWhitespace: true,
	platform: "node",
	target: TARGET,
	tsconfigRaw: { compilerOptions: {} },
};

function bundleFiles(folder) {
	return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
		const path = join(folder, entry.name);
		return entry.isDirectory() ? bundleFiles(path) : entry.name.endsWith(".js") ? [path] : [];
	});
}

async function buildBundle() {
	await build({ ...options, entryPoints: [join(here, "polyfills.js")], outfile: join(outputBundle, "node16-polyfills.js") });
	const files = bundleFiles(sourceBundle).filter((path) => path !== join(sourceBundle, "cli.js"));
	const groups = new Map();
	for (const file of files) {
		const key = file.endsWith(SELF_CONTAINED) ? SELF_CONTAINED : relative(dirname(file), sourceBundle);
		groups.set(key, [...(groups.get(key) ?? []), file]);
	}
	await Promise.all(
		[...groups].map(([key, entryPoints]) =>
			build({
				...options,
				entryPoints,
				outbase: sourceBundle,
				outdir: outputBundle,
				external: RUNTIME_DEPENDENCIES,
				plugins: [separateFilesPlugin, builtinsPlugin, sourceEditsPlugin],
				...(key === SELF_CONTAINED
					? { inject: [join(here, "polyfills.js")] }
					: { banner: { js: `import "./${key === "" ? "" : `${key}/`}node16-polyfills.js";` } }),
			}),
		),
	);
	if (acceptEncodings === 0) throw new Error(`undici no longer sends ${ACCEPT_ENCODING}: check how it offers zstd now.`);
	cpSync(join(here, "cli.js"), join(outputBundle, "cli.js"));
	cpSync(join(here, "update.js"), join(outputBundle, "node16-update.js"));
	for (const command of ["cli.js", "node16-update.js", "rpc-entry.js"]) chmodSync(join(outputBundle, command), 0o755);
}

/** Copies the clipboard and modifier key helpers to where the bundle looks for them, next to its chunks. */
function addNativeHelpers() {
	const native = join(repoRoot, "packages", "tui", "native");
	for (const system of ["darwin", "linux", "win32"]) {
		cpSync(join(native, system, "prebuilds"), join(outputBundle, "native", system, "prebuilds"), { recursive: true });
	}
	// Upstream's helper for Intel Macs is built for macOS 10.15 and calls objc_opt_class, which older systems lack: the
	// first use of the clipboard would abort the process. Without a helper Pi copies with pbcopy, and cannot paste images.
	const helper = join(outputBundle, "native", "darwin", "prebuilds", "darwin-x64", "darwin-platform.node");
	rmSync(helper);
	if (process.platform !== "darwin") {
		console.warn("Not building on macOS: the package has no clipboard helper for Intel Macs.");
		return;
	}
	const xcrun = (...args) => execFileSync("xcrun", ["--sdk", "macosx", ...args], { encoding: "utf8" }).trim();
	// The flags of packages/tui/native/darwin/build.sh, except for the target.
	execFileSync(xcrun("--find", "clang"), [
		...["-fobjc-arc", "-std=c11", "-Oz", "-flto", "-fvisibility=hidden", "--target=x86_64-apple-macos10.12"],
		...["-isysroot", xcrun("--show-sdk-path"), "-bundle", "-undefined", "dynamic_lookup", "-Wl,-dead_strip", "-Wl,-x"],
		...["AppKit", "CoreGraphics", "Foundation"].flatMap((framework) => ["-framework", framework]),
		...[join(native, "darwin", "src", "darwin-platform.m"), "-o", helper],
	]);
}

function replaceInFile(path, from, to) {
	const text = readFileSync(path, "utf8");
	if (text.split(from).length !== 2) throw new Error(`${path}: expected exactly one ${JSON.stringify(from)}`);
	writeFileSync(path, text.replace(from, () => to));
}

function copyAssets() {
	for (const path of [
		"dist/modes/interactive/theme",
		"dist/modes/interactive/assets",
		"dist/core/export-html",
		"docs",
		"examples",
		"schemas",
		"README.md",
		"CHANGELOG.md",
	]) {
		cpSync(join(source, path), join(output, path), {
			recursive: true,
			filter: (from) => !/node_modules|\.d\.ts(\.map)?$|\.js\.map$/.test(relative(source, from)),
		});
	}
}

function writePackage() {
	const manifest = JSON.parse(readFileSync(join(source, "package.json"), "utf8"));
	const { version, description, type, piConfig, bin, license, author } = manifest;
	const dependencies = Object.fromEntries(RUNTIME_DEPENDENCIES.map((dependency) => [dependency, manifest.dependencies[dependency]]));
	writeFileSync(
		join(output, "package.json"),
		`${JSON.stringify(
			{
				// Not upstream's name: `npm update -g` would replace this build with upstream's release for Node 22.
				name: "@diwu1989/pi-legacy",
				version,
				// Installed from its tarball, never published to npm.
				private: true,
				description: `${description} (Node 16 build)`,
				type,
				piConfig,
				bin: { ...bin, "pi-node16-update": "dist/bundle/node16-update.js" },
				exports: { ".": "./dist/bundle/index.js", "./rpc-entry": "./dist/bundle/rpc-entry.js" },
				author,
				license,
				engines: { node: ">=16.20.0" },
				dependencies,
				bundledDependencies: RUNTIME_DEPENDENCIES,
			},
			null,
			"\t",
		)}\n`,
	);
	for (const dependency of RUNTIME_DEPENDENCIES) {
		cpSync(join(repoRoot, "node_modules", dependency), join(output, "node_modules", dependency), { recursive: true });
	}
	// jiti gives extensions their builtin modules through a native import, which cannot see what the polyfills added.
	replaceInFile(
		join(output, "node_modules", "jiti", "lib", "jiti.cjs"),
		"const nativeImport = (id) => import(id);",
		`const { isBuiltin } = require("node:module");
const nativeImport = async (id) =>
  isBuiltin(id) || id === "node:readline/promises" ? require(id) : import(id);`,
	);
}

if (!existsSync(join(sourceBundle, "cli-runtime.js"))) {
	throw new Error("Upstream's bundle is missing: run `npm run build` in the repository root first.");
}
rmSync(join(here, "dist"), { recursive: true, force: true });
mkdirSync(outputBundle, { recursive: true });
await buildBundle();
addNativeHelpers();
copyAssets();
writePackage();
const [{ filename }] = JSON.parse(
	execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", join(here, "dist")], {
		cwd: output,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "ignore"],
	}),
);
console.log(`Built ${relative(process.cwd(), join(here, "dist", filename))}`);
