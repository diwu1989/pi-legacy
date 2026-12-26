# Pi on Node 16

Upstream Pi needs Node 22.19 or newer. This folder builds a package of the same Pi that runs on Node 16.20, including on macOS versions too old for newer Node. No file outside this folder differs from upstream.

## Build

Build on a machine with the Node version upstream requires (24 works). Node 16 only runs the result: TypeScript 7 and esbuild do not support it. For an Intel Mac, build on macOS with Xcode's command line tools, or the package has no clipboard helper.

From the repository root:

```bash
npm ci --ignore-scripts
npm run build
npm --prefix legacy/node16 ci --ignore-scripts
npm --prefix legacy/node16 run build
npm --prefix legacy/node16 test
```

The test installs the package into a temporary folder and runs it on the Node 16 that nvm has. Set `PI_TEST_NODE` to the path of another node binary to use that one.

## Install

Copy `legacy/node16/dist/diwu1989-pi-legacy-<version>.tgz` to the machine with Node 16. It contains its dependencies, so installing needs no network:

```bash
npm install -g --ignore-scripts ./diwu1989-pi-legacy-<version>.tgz
```

The package is named `@diwu1989/pi-legacy`; the command is still `pi`. npm does not let two packages own one command, so first remove an upstream Pi, or a build of this from before it had its own name:

```bash
npm uninstall -g @earendil-works/pi-coding-agent
```

For the same reason npm refuses to install upstream's Pi over this one, unless forced. The package is not on npm's registry, so a plain `npm update -g` stops with a "not found" error: name the packages to update instead.

## Update

`pi update` does not update this build, as upstream's releases need Node 22; `pi update --extensions` still updates extensions. Merge upstream instead, then build, test and install again:

```bash
git remote add upstream https://github.com/earendil-works/pi.git   # once
git fetch upstream
git merge upstream/main
```

The build stops if something it edits in the bundle has changed. An API Node 16 lacks usually shows as a failing test: add it to `polyfills.js`.

## How it works

`build.mjs` takes upstream's finished bundle, `packages/coding-agent/dist/bundle`, and for each file:

- lowers the syntax to Node 16 with esbuild, and rewrites `v`-flag regular expressions
- loads `polyfills.js` first, in workers too
- sends imports of builtin modules through the polyfilled module objects, because importing a name that a module lacks is an error before any code runs

It also stops `fetch` from offering servers zstd, which Node 16 cannot decode, and builds the Intel Mac clipboard helper for macOS 10.12 instead of 10.15.

## Limits

- An extension can use what `polyfills.js` adds. One that needs other newer Node APIs, or a dependency that does, fails.
- A program that imports this package as a library has to set a global `fetch` itself. The `pi` command does it at startup.
- Pi downloads the search tools `fd` and `rg` as upstream does. Whether their builds run depends on the macOS version; Pi uses the ones on `PATH` if it finds them.
- Pi Roam (`apps/roam`) is not part of this.
