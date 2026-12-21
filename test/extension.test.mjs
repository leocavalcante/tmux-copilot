import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("subagent lifecycle hooks do not clear the foreground dot after compaction", async (t) => {
	const directory = mkdtempSync(join(tmpdir(), "tmux-copilot-extension-"));
	const socket = join(directory, "server.sock");
	const tmux = (...args) => execFileSync("tmux", ["-S", socket, "-f", "/dev/null", ...args], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
	t.after(() => {
		if (existsSync(socket)) tmux("kill-server");
		if (existsSync(socket)) unlinkSync(socket);
		rmdirSync(directory);
	});

	const pane = tmux("new-session", "-d", "-P", "-F", "#{pane_id}", "sleep 30");
	const pid = tmux("display-message", "-p", "#{pid}");
	const env = { TMUX: `${socket},${pid},0`, TMUX_PANE: pane, TMUX_COMMAND: "tmux" };
	const savedEnv = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
	Object.assign(process.env, env);
	t.after(() => {
		for (const [key, value] of Object.entries(savedEnv)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});

	const sdkUrl = `data:text/javascript,${encodeURIComponent(`
		export let handlers;
		export const listeners = new Map();
		export async function joinSession(options) {
			handlers = options.hooks.handlers;
			return {
				sessionId: "foreground",
				on: (type, handler) => listeners.set(type, handler),
				log: (message) => { throw new Error(message); },
			};
		}
	`)}`;
	const { deregister } = registerHooks({
		resolve(specifier, context, nextResolve) {
			return nextResolve(specifier === "@microsoft/copilot-sdk/extension" ? sdkUrl : specifier, context);
		},
	});
	t.after(deregister);
	await import("../.github/extensions/copilot-tmux/extension.mjs");
	const { handlers, listeners } = await import(sdkUrl);
	const root = { sessionId: "foreground" };
	const subagent = { sessionId: "explore-agent" };
	const state = () => tmux("display-message", "-p", "-t", pane,
		"#{@copilot_busy_foreground}|#{@copilot_window_busy}|#{@copilot_session_busy}");

	await handlers.onSessionStart(root);
	await handlers.onUserPromptSubmitted(root);
	assert.equal(state(), "1|1|1");
	await handlers.onUserPromptSubmitted(subagent);
	await handlers.onAgentStop(subagent);
	await listeners.get("session.compaction_start")();
	assert.equal(state(), "compacting|compacting|compacting");
	await listeners.get("session.compaction_complete")();
	assert.equal(state(), "1|1|1");
	await handlers.onSessionStart(subagent);
	await handlers.onSessionEnd(subagent);
	assert.equal(state(), "1|1|1");
	assert.equal(tmux("show-options", "-pqv", "-t", pane, "@copilot_session_id"), "foreground");
	await handlers.onAgentStop(root);
	assert.equal(state(), "||");
	assert.equal(tmux("show-options", "-pqv", "-t", pane, "@copilot_busy_explore-agent"), "");
});
