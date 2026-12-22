import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import test from "node:test";

test("foreground activity survives subagent events and completes across extension reloads", async (t) => {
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
	await import("../extensions/copilot-tmux/extension.mjs");
	const { handlers, listeners } = await import(sdkUrl);
	const root = { sessionId: "foreground" };
	const subagent = { sessionId: "explore-agent" };
	const state = () => tmux("display-message", "-p", "-t", pane,
		"#{@copilot_busy_foreground}|#{@copilot_window_busy}|#{@copilot_session_busy}");

	await handlers.onSessionStart(root);
	await t.test("session title changes rename only the containing window", async (t) => {
		const windowName = (target) => tmux("display-message", "-p", "-t", target, "#{window_name}");
		const other = tmux("new-window", "-P", "-F", "#{pane_id}", "-n", "unrelated", "sleep 30");
		t.after(() => tmux("kill-window", "-t", other));
		const rename = listeners.get("session.title_changed");
		assert.equal(typeof rename, "function");
		const title = "-API / user's $(echo literal); \u65e5\u672c\u8a9e";
		await rename({ data: { title } });
		assert.equal(windowName(pane), title);
		assert.equal(windowName(other), "unrelated");
		assert.equal(tmux("show-options", "-wv", "-t", pane, "automatic-rename"), "off");

		await rename({ agentId: "explore-agent", data: { title: "Subagent title" } });
		await rename({ data: { title: "" } });
		assert.equal(windowName(pane), title);

		delete process.env.TMUX;
		try {
			await rename({ data: { title: "Outside tmux" } });
			assert.equal(windowName(pane), title);
		} finally {
			process.env.TMUX = env.TMUX;
		}
	});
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
	assert.equal(state(), "ready|ready|ready");
	await listeners.get("session.idle")();
	assert.equal(state(), "ready|ready|ready");
	await handlers.onUserPromptSubmitted(root);
	assert.equal(state(), "1|1|1");
	await listeners.get("session.idle")();
	assert.equal(state(), "ready|ready|ready");
	await handlers.onSessionEnd(root);
	assert.equal(state(), "||");
	assert.equal(tmux("show-options", "-pqv", "-t", pane, "@copilot_busy_explore-agent"), "");

	for (const activity of ["1", "compacting", "waiting"]) {
		tmux("set-option", "-p", "-t", pane, "@copilot_busy_foreground", activity);
		tmux("set-option", "-w", "-t", pane, "@copilot_window_busy", activity);
		tmux("set-option", "-t", pane, "@copilot_session_busy", activity);
		await import(`../extensions/copilot-tmux/extension.mjs?reload=${activity}`);
		const reloaded = (await import(sdkUrl)).handlers;
		await reloaded.onAgentStop(subagent);
		assert.equal(state(), `${activity}|${activity}|${activity}`);
		if (activity === "waiting") {
			await listeners.get("session.idle")();
		} else {
			await reloaded.onAgentStop(root);
		}
		assert.equal(state(), "ready|ready|ready", `finishes ${activity} inherited from the previous extension`);
		await listeners.get("session.idle")();
		assert.equal(state(), "ready|ready|ready");
		tmux("set-option", "-p", "-u", "-t", pane, "@copilot_busy_foreground");
		tmux("set-option", "-w", "-u", "-t", pane, "@copilot_window_busy");
		tmux("set-option", "-u", "-t", pane, "@copilot_session_busy");
		await reloaded.onAgentStop(root);
		await listeners.get("session.idle")();
		assert.equal(state(), "||", "duplicate completion does not recreate an acknowledged notification");
	}

	const client = spawn("tmux", ["-S", socket, "-C", "attach-session"], {
		stdio: ["pipe", "pipe", "pipe"],
	});
	client.stdout.resume();
	client.stderr.resume();
	t.after(() => client.stdin.end());
	const deadline = Date.now() + 3000;
	while (!tmux("list-clients", "-F", "#{pane_id}") && Date.now() < deadline) {
		await setTimeout(25);
	}
	assert.equal(tmux("list-clients", "-F", "#{pane_id}"), pane);
	tmux("set-option", "-p", "-t", pane, "@copilot_busy_foreground", "1");
	tmux("set-option", "-w", "-t", pane, "@copilot_window_busy", "1");
	tmux("set-option", "-t", pane, "@copilot_session_busy", "1");
	await import("../extensions/copilot-tmux/extension.mjs?reload=visible");
	await (await import(sdkUrl)).handlers.onAgentStop(root);
	assert.equal(state(), "||", "completion after a reload clears progress in a visible window");
});
