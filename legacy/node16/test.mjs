#!/usr/bin/env node
// Installs the packed Node 16 build offline and runs it end to end on Node 16, against a provider served from here.
// Usage, after build.mjs: node legacy/node16/test.mjs [path to the node binary to test]
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { crc32, deflateSync, gzipSync } from "node:zlib";
import { LATEST_VERSION_URL, PACKAGE_NAME, SELF_UPDATE_COMMAND, versionOf } from "./releases.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const run = promisify(execFile);
const node = process.env.PI_TEST_NODE ?? process.argv[2] ?? findNode16();
const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-node16-")));
const prefix = join(root, "prefix");
const agentDir = join(root, "agent");
const project = join(root, "project");
const pi = join(prefix, "bin", "pi");
const { version } = JSON.parse(readFileSync(join(here, "dist", "package", "package.json"), "utf8"));

function findNode16() {
	const versions = join(process.env.NVM_DIR ?? join(homedir(), ".nvm"), "versions", "node");
	const version = existsSync(versions) && readdirSync(versions).find((name) => name.startsWith("v16."));
	if (!version) throw new Error("No Node 16 found in nvm: pass the path of its node binary.");
	return join(versions, version, "bin", "node");
}

function environment(extra = {}) {
	return {
		PATH: [dirname(node), join(prefix, "bin"), process.env.PATH].join(delimiter),
		HOME: root,
		TMPDIR: tmpdir(),
		PI_CODING_AGENT_DIR: agentDir,
		PI_OFFLINE: "1",
		...extra,
	};
}

/** Runs the installed `pi` to its end, with nothing on stdin. */
async function runPi(args, extra) {
	const running = run(pi, args, { cwd: project, env: environment(extra), timeout: 15_000, maxBuffer: 2 ** 26 });
	running.child.stdin.end();
	return running;
}

// --- The provider: calls the tool a prompt names, then answers with the tool's result ---

const requests = [];
const proxied = [];
let latestVersion;

function chunk(delta, finish = null) {
	const choice = { index: 0, delta, finish_reason: finish };
	return `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", created: 1, model: "m", choices: [choice] })}\n\n`;
}

const textOf = (message) =>
	typeof message.content === "string" ? message.content : message.content.map((part) => part.text ?? "").join("");

const provider = createServer(async (request, response) => {
	if (request.url === "/gzip") {
		response.setHeader("content-encoding", "gzip");
		response.end(gzipSync(JSON.stringify({ accept: request.headers["accept-encoding"] })));
		return;
	}
	if (request.url === "/latest") {
		response.end(JSON.stringify({ version: latestVersion, packageName: PACKAGE_NAME }));
		return;
	}
	let body = "";
	for await (const part of request) body += part;
	const { messages } = JSON.parse(body);
	requests.push(JSON.parse(body));
	response.setHeader("content-type", "text/event-stream");
	const last = messages.at(-1);
	const call = last.role === "user" && /CALL (\w+) (.*)/s.exec(textOf(last));
	if (call) {
		const [, name, args] = call;
		response.write(chunk({ role: "assistant", tool_calls: [{ index: 0, id: "c1", type: "function", function: { name, arguments: args } }] }));
		response.write(chunk({}, "tool_calls"));
	} else if (textOf(last).includes("HANG")) {
		response.write(chunk({ role: "assistant", content: "started" }));
		return;
	} else {
		for (const word of ["answer: ", textOf(last)]) response.write(chunk({ role: "assistant", content: word }));
		response.write(chunk({}, "stop"));
	}
	response.end("data: [DONE]\n\n");
});

const proxy = createServer().on("connect", (request, client) => {
	proxied.push(request.url);
	const [host, port] = request.url.split(":");
	const upstream = connect(Number(port), host, () => {
		client.write("HTTP/1.1 200 OK\r\n\r\n");
		upstream.pipe(client).pipe(upstream);
	});
	upstream.on("error", () => client.destroy());
	client.on("error", () => upstream.destroy());
});

/** An all black grayscale image. */
function png(width, height) {
	const part = (type, data) => {
		const body = Buffer.concat([Buffer.from(type), data]);
		const frame = Buffer.alloc(8);
		frame.writeUInt32BE(data.length);
		frame.writeUInt32BE(crc32(body), 4);
		return Buffer.concat([frame.subarray(0, 4), body, frame.subarray(4)]);
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width);
	header.writeUInt32BE(height, 4);
	header[8] = 8;
	const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const pixels = deflateSync(Buffer.alloc((width + 1) * height));
	return Buffer.concat([signature, part("IHDR", header), part("IDAT", pixels), part("IEND", Buffer.alloc(0))]);
}

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
let base;

const PROBE_EXTENSION = `
import { globSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { Readable } from "node:stream";
import { truncateHead, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getNativeClipboard } from "@earendil-works/pi-tui";
import { Type } from "typebox";

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "probe",
		label: "Probe",
		description: "Uses the platform as extensions do",
		parameters: Type.Object({ base: Type.String() }),
		async execute(_id, { base }: { base: string }) {
			const gzip = await (await fetch(base + "/gzip")).json();
			const controller = new AbortController();
			const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
			setTimeout(() => controller.abort(new Error("stop")), 50);
			const aborted = await fetch(base + "/v1", { method: "POST", body: '{"messages":[{"role":"user","content":"HANG"}]}', signal })
				.then((response) => response.text())
				.catch((error) => error.message);
			let piped = "";
			for await (const part of Readable.fromWeb(new Response("web stream").body as any)) piped += Buffer.from(part);
			const result = { version: process.version, gzip, aborted, piped, glob: globSync("*.txt", { cwd: process.cwd() }), helpers: [typeof truncateHead, typeof createInterface], clipboard: typeof getNativeClipboard()?.getText, timings: performance.getEntriesByType("resource").length };
			return { content: [{ type: "text", text: JSON.stringify(result) }], details: {} };
		},
	});
}
`;

before(async () => {
	for (const folder of [prefix, agentDir, project]) mkdirSync(folder, { recursive: true });
	const port = await listen(provider);
	base = `http://127.0.0.1:${port}`;
	writeFileSync(join(project, "note.txt"), "first line\n");
	writeFileSync(
		join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				fake: { baseUrl: `${base}/v1`, api: "openai-completions", apiKey: "none", models: [{ id: "m", input: ["text", "image"] }] },
			},
		}),
	);
	const tarball = readdirSync(join(here, "dist")).find((name) => name.endsWith(".tgz"));
	const npm = join(dirname(node), "npm");
	await run(npm, ["install", "-g", "--offline", "--ignore-scripts", "--prefix", prefix, join(here, "dist", tarball)], {
		env: environment({ npm_config_cache: join(root, "npm-cache") }),
		timeout: 40_000,
	});
});

after(() => {
	provider.closeAllConnections();
	provider.close();
	proxy.closeAllConnections();
	proxy.close();
	rmSync(root, { recursive: true, force: true });
});

const ask = async (prompt, args = [], extra) =>
	(await runPi(["--model", "fake/m", ...args, "-p", prompt], extra)).stdout.trim();
const call = (tool, args, options, extra) => ask(`CALL ${tool} ${JSON.stringify(args)}`, options, extra);

describe("the installed Node 16 build", { concurrency: 4 }, () => {
	it("starts, and says its version", async () => {
		assert.equal((await runPi(["--version"])).stdout.trim(), version);
	});

	it("updates from this repository's releases", async () => {
		const answer = await call("bash", { command: "echo $PI_SELF_UPDATE_COMMAND" });
		assert.ok(answer.includes(SELF_UPDATE_COMMAND));

		// A second install that reads its latest version from here, and prints the update command instead of running it.
		const copy = join(root, "copy");
		cpSync(join(prefix, "lib/node_modules/@diwu1989/pi-legacy"), copy, { recursive: true });
		const chunks = join(copy, "dist/bundle/chunks");
		const asking = readdirSync(chunks).filter((name) => readFileSync(join(chunks, name), "utf8").includes(LATEST_VERSION_URL));
		assert.equal(asking.length, 1);
		const chunk = join(chunks, asking[0]);
		writeFileSync(chunk, readFileSync(chunk, "utf8").replace(LATEST_VERSION_URL, `${base}/latest`));
		const update = async () => {
			const env = environment({ PI_OFFLINE: "", PI_SELF_UPDATE_COMMAND: "echo installing {version}" });
			return (await run(node, [join(copy, "dist/bundle/cli.js"), "update"], { cwd: project, env, timeout: 15_000 })).stdout;
		};
		latestVersion = version;
		assert.match(await update(), /already up to date/);
		const [upstream, revision] = version.split("-node16.");
		latestVersion = versionOf(upstream, Number(revision) + 1);
		assert.ok((await update()).includes(`installing ${latestVersion}`));
	});

	// A polyfill that replaces a function Node has makes every use of it slower, which no other test shows.
	// On newer Node, core-js corrects a few functions Node 16 does not have at all.
	it("keeps the functions Node 16 has", async (test) => {
		if (!(await run(node, ["--version"])).stdout.startsWith("v16.")) return test.skip("not Node 16");
		const polyfills = join(prefix, "lib/node_modules/@diwu1989/pi-legacy/dist/bundle/node16-polyfills.js");
		const script = `
			const owners = { Array, Object, Promise, RegExp, String, Map, Set, Error, Function, JSON, Number, Math, Reflect, Date, Uint8Array };
			owners.TypedArray = Object.getPrototypeOf(Uint8Array);
			const read = () => {
				const functions = new Map();
				for (const [name, owner] of Object.entries(owners)) {
					for (const [path, holder] of [[name, owner], [name + ".prototype", owner.prototype]]) {
						for (const key of holder ? Reflect.ownKeys(holder) : []) {
							const { value, get } = Object.getOwnPropertyDescriptor(holder, key);
							functions.set(path + "." + String(key), get ?? value);
						}
					}
				}
				return functions;
			};
			const before = read();
			await import(${JSON.stringify(polyfills)});
			const after = read();
			console.log([...before].filter(([name, value]) => !Object.is(after.get(name), value)).map(([name]) => name).join(" "));`;
		// core-js replaces this one to show its functions as native.
		const { stdout } = await run(node, ["--input-type=module", "-e", script], { timeout: 15_000 });
		assert.equal(stdout.trim().replace("Function.prototype.toString", ""), "");
	});

	// Providers and login flows load on first use, so one that cannot load would go unnoticed until then.
	it("loads every module of the bundle", async () => {
		const chunks = join(prefix, "lib/node_modules/@diwu1989/pi-legacy/dist/bundle/chunks");
		// The command installs undici's fetch and Response before any provider loads.
		const script = `
			globalThis.Response ??= class {};
			const { readdirSync } = await import("node:fs");
			for (const name of readdirSync(${JSON.stringify(chunks)})) {
				if (/-worker\\.js$/.test(name) || !name.endsWith(".js")) continue;
				await import(${JSON.stringify(chunks)} + "/" + name).catch((error) => console.log(name, error.message));
			}`;
		assert.equal((await run(node, ["--input-type=module", "-e", script], { timeout: 15_000 })).stdout, "");
	});

	it("streams an answer", async () => assert.equal(await ask("hello"), "answer: hello"));

	it("runs the read, bash, edit and write tools", async () => {
		assert.match(await call("read", { path: "note.txt" }), /first line/);
		assert.match(await call("bash", { command: "echo $((6 * 7))" }), /42/);
		await call("write", { path: "made.md", content: "old text" });
		await call("edit", { path: "made.md", edits: [{ oldText: "old", newText: "new" }] });
		assert.equal(readFileSync(join(project, "made.md"), "utf8"), "new text");
	});

	it("loads a TypeScript extension, whose code finds the platform it expects", async () => {
		const file = join(root, "probe.ts");
		writeFileSync(file, PROBE_EXTENSION);
		const probe = JSON.parse((await call("probe", { base }, ["-e", file])).replace("answer: ", ""));
		assert.equal(probe.version, (await run(node, ["--version"])).stdout.trim());
		assert.equal(probe.gzip.accept.includes("zstd"), false);
		assert.deepEqual([probe.aborted, probe.piped, probe.glob], ["stop", "web stream", ["note.txt"]]);
		assert.deepEqual(probe.helpers, ["function", "function"]);
		// Node 16 would keep one for every request for as long as Pi runs.
		if (probe.version.startsWith("v16.")) assert.equal(probe.timings, 0);
		if (process.platform === "darwin") assert.equal(probe.clipboard, "function");
	});

	it("loads a package whose manifest names extensions by pattern", async () => {
		const folder = join(root, "package");
		mkdirSync(join(folder, "extensions"), { recursive: true });
		writeFileSync(join(folder, "package.json"), '{"name":"p","version":"1.0.0","pi":{"extensions":["./extensions/*.ts"]}}');
		writeFileSync(join(folder, "extensions", "probe.ts"), PROBE_EXTENSION);
		assert.match(await call("probe", { base }, ["-e", folder]), /web stream/);
	});

	it("runs codemode scripts in their worker", async () => {
		const code = 'const r = await tools.bash({ command: "echo from-script" }); text(JSON.stringify(r)); text([1, 2, 3].map((n) => n * 2).join("-"));';
		const answer = await call("codemode", { code }, ["--tools", "+codemode"]);
		assert.match(answer, /from-script/);
		assert.match(answer, /2-4-6/);
	});

	it("resizes a large image", async () => {
		const file = join(root, "wide.png");
		writeFileSync(file, png(2400, 1200));
		await runPi(["--model", "fake/m", "-p", `@${file}`, "look at it"]);
		const parts = requests.flatMap(({ messages }) => messages).flatMap(({ content }) => (Array.isArray(content) ? content : []));
		assert.match(parts.map((part) => part.text ?? "").join(""), /original 2400x1200, displayed at 2000x1000/);
		assert.ok(parts.some((part) => part.type === "image_url"), "the image was sent");
	});

	// Pi resizes on its main thread when the worker fails, so the test above passes without it.
	it("resizes images in the worker, too", async () => {
		const worker = join(prefix, "lib/node_modules/@diwu1989/pi-legacy/dist/bundle/chunks/image-resize-worker.js");
		const file = join(root, "worker.png");
		writeFileSync(file, png(2400, 1200));
		const script = `
			const { Worker } = require("worker_threads");
			const worker = new Worker(${JSON.stringify(worker)});
			const inputBytes = new Uint8Array(require("fs").readFileSync(${JSON.stringify(file)}));
			worker.on("message", ({ error, result }) => { console.log(error ?? result?.width); worker.terminate(); });
			worker.postMessage({ inputBytes, mimeType: "image/png" });`;
		assert.equal((await run(node, ["-e", script], { timeout: 15_000 })).stdout.trim(), "2000");
	});

	it("goes through an HTTP proxy", async () => {
		const port = await listen(proxy);
		assert.equal(await ask("proxied", [], { HTTP_PROXY: `http://127.0.0.1:${port}` }), "answer: proxied");
		assert.deepEqual(proxied, [new URL(base).host]);
	});

	it("aborts a running answer over RPC, then answers the next prompt", async () => {
		const child = spawn(pi, ["--mode", "rpc", "--model", "fake/m", "--no-session"], { cwd: project, env: environment() });
		const send = (command) => child.stdin.write(`${JSON.stringify(command)}\n`);
		let output = "";
		const seen = [];
		try {
			await new Promise((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error(`RPC timed out after: ${seen.join(", ")}`)), 15_000);
				child.on("exit", (code) => reject(new Error(`pi exited with ${code}`)));
				child.stdout.on("data", (data) => {
					output += data;
					const lines = output.split("\n");
					output = lines.pop();
					for (const event of lines.map((line) => JSON.parse(line))) {
						seen.push(event.type);
						if (event.type === "message_update" && !seen.includes("abort sent")) {
							seen.push("abort sent");
							send({ type: "abort" });
						}
						if (event.type === "message_end" && event.message.role === "assistant") {
							if (event.message.stopReason === "aborted") send({ type: "prompt", message: "again", streamingBehavior: "followUp" });
							else {
								clearTimeout(timer);
								assert.equal(event.message.content[0].text, "answer: again");
								resolve();
							}
						}
					}
				});
				send({ type: "prompt", message: "HANG" });
			});
		} finally {
			child.removeAllListeners("exit");
			child.kill();
		}
	});
});
