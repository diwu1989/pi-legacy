// What Node 16 lacks of the platform Pi's bundle is written for. Loaded before any other module of the Node 16 build,
// on the main thread and in every worker. Everything is added only where missing, so the build also runs on newer Node.
//
// Must stay free of import.meta: build.mjs inlines this file into the codemode worker, which runs from a data: URL.

// The parts of the language Node 22 has and Node 16 lacks, one by one. All of core-js would also replace functions
// Node 16 has, for corner cases Pi does not meet, with slower ones: Array.prototype.push by 8 times.
import "core-js/modules/es.array.find-last.js";
import "core-js/modules/es.array.find-last-index.js";
import "core-js/modules/es.array.from-async.js";
import "core-js/modules/es.array.to-reversed.js";
import "core-js/modules/es.array.to-sorted.js";
import "core-js/modules/es.array.to-spliced.js";
import "core-js/modules/es.array.with.js";
import "core-js/modules/es.array-buffer.detached.js";
import "core-js/modules/es.array-buffer.transfer.js";
import "core-js/modules/es.array-buffer.transfer-to-fixed-length.js";
import "core-js/modules/es.async-disposable-stack.constructor.js";
import "core-js/modules/es.async-iterator.async-dispose.js";
import "core-js/modules/es.disposable-stack.constructor.js";
import "core-js/modules/es.error.is-error.js";
import "core-js/modules/es.iterator.constructor.js";
import "core-js/modules/es.iterator.dispose.js";
import "core-js/modules/es.iterator.drop.js";
import "core-js/modules/es.iterator.every.js";
import "core-js/modules/es.iterator.filter.js";
import "core-js/modules/es.iterator.find.js";
import "core-js/modules/es.iterator.flat-map.js";
import "core-js/modules/es.iterator.for-each.js";
import "core-js/modules/es.iterator.from.js";
import "core-js/modules/es.iterator.map.js";
import "core-js/modules/es.iterator.reduce.js";
import "core-js/modules/es.iterator.some.js";
import "core-js/modules/es.iterator.take.js";
import "core-js/modules/es.iterator.to-array.js";
import "core-js/modules/es.map.group-by.js";
import "core-js/modules/es.object.group-by.js";
import "core-js/modules/es.promise.try.js";
import "core-js/modules/es.promise.with-resolvers.js";
import "core-js/modules/es.regexp.escape.js";
import "core-js/modules/es.set.difference.v2.js";
import "core-js/modules/es.set.intersection.v2.js";
import "core-js/modules/es.set.is-disjoint-from.v2.js";
import "core-js/modules/es.set.is-subset-of.v2.js";
import "core-js/modules/es.set.is-superset-of.v2.js";
import "core-js/modules/es.set.symmetric-difference.v2.js";
import "core-js/modules/es.set.union.v2.js";
import "core-js/modules/es.string.is-well-formed.js";
import "core-js/modules/es.string.to-well-formed.js";
import "core-js/modules/es.suppressed-error.constructor.js";
import "core-js/modules/es.symbol.async-dispose.js";
import "core-js/modules/es.symbol.dispose.js";
import "core-js/modules/es.typed-array.find-last.js";
import "core-js/modules/es.typed-array.find-last-index.js";
import "core-js/modules/es.typed-array.to-reversed.js";
import "core-js/modules/es.typed-array.to-sorted.js";
import "core-js/modules/es.typed-array.with.js";

import { minimatch } from "minimatch";
import { builtinModules, createRequire } from "node:module";

// Any absolute path works: only builtin modules are required through it.
const require = createRequire(process.execPath);
const buffer = require("buffer");
const crypto = require("crypto");
const diagnosticsChannel = require("diagnostics_channel");
const events = require("events");
const fs = require("fs");
const http = require("http");
const Module = require("module");
const net = require("net");
const path = require("path");
const readline = require("readline");
const stream = require("stream");
const webStreams = require("stream/web");
const workerThreads = require("worker_threads");
const zlib = require("zlib");

/** Adds `value` as a builtin would be: writable, configurable, not enumerable. Keeps what is there. */
function define(target, name, value) {
	if (target[name] === undefined) {
		Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false });
	}
}

/** The same for a builtin module, whose exports are enumerable (interop code copies the enumerable ones). */
function defineExport(module, name, value) {
	if (module[name] === undefined) module[name] = value;
}

const isNode16 = process.versions.node.startsWith("16.");

if (isNode16) {
	// The image library's WebAssembly uses `externref`. V8 9.4 has it behind this flag; V8 9.6 has it on. The flag is
	// read whenever a module compiles, so it has to be set before the first one does.
	require("v8").setFlagsFromString("--experimental-wasm-reftypes");
}

// --- Globals Node 16 has only inside modules ---

for (const name of Object.keys(webStreams)) define(globalThis, name, webStreams[name]);
define(globalThis, "Blob", buffer.Blob);
define(globalThis, "crypto", crypto.webcrypto);
defineExport(crypto, "subtle", crypto.webcrypto.subtle);
defineExport(crypto, "getRandomValues", (array) => crypto.webcrypto.getRandomValues(array));

if (globalThis.DOMException === undefined) {
	try {
		atob("\u0100");
	} catch (error) {
		define(globalThis, "DOMException", error.constructor);
	}
}

if (buffer.File === undefined) {
	class File extends buffer.Blob {
		#name;
		#lastModified;
		constructor(bits, name, options = {}) {
			super(bits, options);
			this.#name = String(name);
			this.#lastModified = options.lastModified === undefined ? Date.now() : Number(options.lastModified);
		}
		get name() {
			return this.#name;
		}
		get lastModified() {
			return this.#lastModified;
		}
		get [Symbol.toStringTag]() {
			return "File";
		}
	}
	buffer.File = File;
}
define(globalThis, "File", buffer.File);

if (globalThis.structuredClone === undefined) {
	// The engine's own algorithm, through a message sent and received in the same turn.
	const { port1, port2 } = new workerThreads.MessageChannel();
	port1.unref();
	port2.unref();
	define(globalThis, "structuredClone", function structuredClone(value, options) {
		port1.postMessage(value, options?.transfer ?? []);
		return workerThreads.receiveMessageOnPort(port2).message;
	});
}

define(URL, "canParse", function canParse(url, base) {
	try {
		new URL(url, base);
		return true;
	} catch {
		return false;
	}
});

// --- AbortSignal.any ---

if (AbortSignal.any === undefined) {
	// Source signal -> weak references to the signals that follow it. A long-lived source (a session's signal) must not
	// keep every request that ever followed it alive.
	const followersOf = new WeakMap();
	const controllers = new WeakMap();
	const dropped = new FinalizationRegistry(({ followers, reference }) => followers.delete(reference));

	const follow = (source, follower) => {
		let followers = followersOf.get(source);
		if (followers === undefined) {
			followers = new Set();
			followersOf.set(source, followers);
			const current = followers;
			source.addEventListener(
				"abort",
				() => {
					for (const reference of current) {
						const signal = reference.deref();
						if (signal !== undefined) controllers.get(signal).abort(source.reason);
					}
					current.clear();
				},
				{ once: true },
			);
		}
		const reference = new WeakRef(follower);
		followers.add(reference);
		dropped.register(follower, { followers, reference });
	};

	// A signal somebody listens to has to survive until it fires, even if only its sources are referenced.
	const listenedTo = new Set();
	const keepWhileListenedTo = (signal) => {
		const listeners = new Set();
		const { addEventListener, removeEventListener } = EventTarget.prototype;
		Object.defineProperties(signal, {
			addEventListener: {
				configurable: true,
				writable: true,
				value(type, listener, options) {
					addEventListener.call(this, type, listener, options);
					if (type === "abort" && listener && !this.aborted) {
						listeners.add(listener);
						listenedTo.add(this);
					}
				},
			},
			removeEventListener: {
				configurable: true,
				writable: true,
				value(type, listener, options) {
					removeEventListener.call(this, type, listener, options);
					if (type === "abort" && listeners.delete(listener) && listeners.size === 0) listenedTo.delete(this);
				},
			},
		});
		addEventListener.call(signal, "abort", () => listenedTo.delete(signal), { once: true });
	};

	define(AbortSignal, "any", function any(signals) {
		const sources = [...signals];
		const controller = new AbortController();
		const { signal } = controller;
		const aborted = sources.find((source) => source.aborted);
		if (aborted !== undefined) {
			controller.abort(aborted.reason);
			return signal;
		}
		controllers.set(signal, controller);
		keepWhileListenedTo(signal);
		for (const source of sources) follow(source, signal);
		return signal;
	});
}

// --- Node modules ---

defineExport(events, "addAbortListener", (signal, listener) => {
	if (signal.aborted) queueMicrotask(() => listener());
	else signal.addEventListener("abort", listener, { once: true });
	return { [Symbol.dispose]: () => signal.removeEventListener("abort", listener) };
});

// undici binds this when it loads. build.mjs removes zstd from what fetch offers servers, so it is not called.
defineExport(zlib, "createZstdDecompress", () => {
	throw new Error("zstd is not supported on Node 16");
});

// A tracing channel nobody can subscribe to: the traced functions just run.
defineExport(diagnosticsChannel, "tracingChannel", () => ({
	hasSubscribers: false,
	traceSync: (fn, _context, self, ...args) => fn.apply(self, args),
	tracePromise: (fn, _context, self, ...args) => fn.apply(self, args),
	traceCallback: (fn, _position, _context, self, ...args) => fn.apply(self, args),
}));

defineExport(workerThreads, "markAsUncloneable", () => {});
if (isNode16) {
	// undici reports every fetch here. Node 16 keeps all the entries for as long as it runs, where newer Node stops at
	// 250. Nothing in Pi reads them.
	Object.defineProperty(performance, "markResourceTiming", { value: () => {} });
}

define(process, "getBuiltinModule", (id) => {
	const name = id.replace(/^node:/, "");
	return builtinModules.includes(name) ? require(name) : undefined;
});

define(stream.Readable, "fromWeb", (webStream, options) => {
	const reader = webStream.getReader();
	return new stream.Readable({
		...options,
		read() {
			reader.read().then(
				({ done, value }) => this.push(done ? null : value),
				(error) => this.destroy(error),
			);
		},
		destroy(error, callback) {
			reader.cancel(error).then(
				() => callback(error),
				() => callback(error),
			);
		},
	});
});

define(stream.Readable, "toWeb", (readable) => {
	const iterator = readable[Symbol.asyncIterator]();
	return new ReadableStream({
		async pull(controller) {
			const { done, value } = await iterator.next();
			if (done) controller.close();
			else controller.enqueue(typeof value === "string" ? value : new Uint8Array(value));
		},
		async cancel() {
			await iterator.return();
		},
	});
});

if (isNode16) {
	// stream.finished() takes web streams since Node 18. undici's fetch waits for the end of each response body with it,
	// to stop listening to the request's abort signal: too early and a running answer cannot be cancelled, never and
	// every request leaks a listener. Only the stream's internal state says when a body somebody else reads has ended.
	// Node 16 gets no more releases, so that state stays as it is.
	const finished = stream.finished;
	const waiting = new WeakMap();
	const watch = (webStream, callback) => {
		const state = webStream[Object.getOwnPropertySymbols(webStream).find((key) => key.description === "kState")];
		const settle = () => queueMicrotask(() => callback(state.state === "errored" ? state.storedError : undefined));
		if (state.state !== "readable") return settle();
		if (waiting.has(state)) return waiting.get(state).push(settle);
		waiting.set(state, [settle]);
		let current = state.state;
		Object.defineProperty(state, "state", {
			configurable: true,
			enumerable: true,
			get: () => current,
			set(next) {
				current = next;
				for (const callback of waiting.get(state).splice(0)) callback();
			},
		});
	};
	stream.finished = Object.defineProperties(function (target, options, callback) {
		if (!(target instanceof ReadableStream)) return finished(target, options, callback);
		watch(target, callback ?? options);
		return () => {};
	}, Object.getOwnPropertyDescriptors(finished));
}

define(ReadableStream, "from", (iterable) => {
	const iterator = (iterable[Symbol.asyncIterator] ?? iterable[Symbol.iterator]).call(iterable);
	return new ReadableStream(
		{
			async pull(controller) {
				const { done, value } = await iterator.next();
				if (done) controller.close();
				else controller.enqueue(await value);
			},
			async cancel(reason) {
				await iterator.return?.(reason);
			},
		},
		{ highWaterMark: 0 },
	);
});

if (http.Server.prototype.closeAllConnections === undefined) {
	const connections = new WeakMap();
	http.Server.prototype.listen = function listen(...args) {
		if (!connections.has(this)) {
			const sockets = new Set();
			connections.set(this, sockets);
			this.on("connection", (socket) => {
				sockets.add(socket);
				socket.once("close", () => sockets.delete(socket));
			});
		}
		return net.Server.prototype.listen.apply(this, args);
	};
	http.Server.prototype.closeAllConnections = function closeAllConnections() {
		for (const socket of connections.get(this) ?? []) socket.destroy();
	};
}

// Covers what Pi uses: string patterns and `cwd`. Like Node's, `**` does not enter symlinked directories.
defineExport(fs, "globSync", (pattern, { cwd = process.cwd() } = {}) => {
	const patterns = [pattern].flat().map((entry) => path.posix.normalize(entry.split(path.sep).join("/")));
	const matches = new Set();
	for (const entry of patterns) {
		// Start at the pattern's fixed leading folders, which may lead out of `cwd` (`../shared/*`).
		const parts = entry.split("/");
		const firstMagic = parts.findIndex((part) => /[*?[\]{}()!+@]/.test(part));
		if (firstMagic === -1) {
			if (fs.existsSync(path.resolve(cwd, entry))) matches.add(path.normalize(entry));
			continue;
		}
		const deep = parts.includes("**");
		const walk = (folder, depth) => {
			let children;
			try {
				children = fs.readdirSync(path.resolve(cwd, folder), { withFileTypes: true });
			} catch {
				return;
			}
			for (const child of children) {
				const name = path.posix.join(folder, child.name);
				if (minimatch(name, entry)) matches.add(path.normalize(name));
				if (!deep && depth + 1 >= parts.length) continue;
				const enter = child.isDirectory() || (!deep && child.isSymbolicLink());
				if (enter) walk(name, depth + 1);
			}
		};
		walk(parts.slice(0, firstMagic).join("/") || (entry.startsWith("/") ? "/" : "."), firstMagic);
		if (deep && minimatch(parts.slice(0, firstMagic).join("/"), entry)) {
			matches.add(path.normalize(parts.slice(0, firstMagic).join("/")));
		}
	}
	return [...matches];
});

// --- node:readline/promises, a module Node 16 does not have ---

if (!builtinModules.includes("readline/promises")) {
	const createInterface = (...args) => {
		const prompt = readline.createInterface(...args);
		const question = prompt.question.bind(prompt);
		prompt.question = (query, { signal } = {}) =>
			new Promise((resolve, reject) => {
				const abort = () => {
					const error = new Error("The operation was aborted", { cause: signal.reason });
					reject(Object.assign(error, { name: "AbortError", code: "ABORT_ERR" }));
				};
				if (signal?.aborted) {
					abort();
					return;
				}
				signal?.addEventListener("abort", abort, { once: true });
				question(query, signal ? { signal } : {}, (answer) => {
					signal?.removeEventListener("abort", abort);
					resolve(answer);
				});
			});
		return prompt;
	};
	const promises = { createInterface, Interface: readline.Interface };
	defineExport(readline, "promises", promises);
	const load = Module._load;
	Module._load = function _load(request, ...rest) {
		if (request === "readline/promises" || request === "node:readline/promises") return promises;
		return load.call(this, request, ...rest);
	};
}

// The bundle's imports of builtin modules go through this (build.mjs). An ES import of a name a module does not have
// fails to link; a property of the module object, completed above, does not.
define(globalThis, "__piNode16Require", require);
