import test from "node:test";
import assert from "node:assert/strict";
import {
	busyOptionName,
	clearCopilotActivityOptions,
	clearCopilotSessionPane,
	getTmuxContext,
	listCopilotPanes,
	refreshCopilotWindowActivity,
	requireDirectory,
	safeWindowName,
	setCopilotActivity,
	setCopilotSessionPane,
	shellQuote,
} from "../src/tmux.mjs";

test("busy option names are scoped to a valid Copilot session ID", () => {
	assert.equal(busyOptionName("abc-123"), "@copilot_busy_abc-123");
	assert.throws(() => busyOptionName("bad id"), /Invalid Copilot session ID/);
});

test("shell quoting preserves arbitrary prompt text as one argument", () => {
	assert.equal(shellQuote("it's safe; $(touch nope)"), "'it'\\''s safe; $(touch nope)'");
});

test("window names are safe and bounded", () => {
	assert.equal(safeWindowName("auth refresh / api"), "auth-refresh-api");
	assert.equal(safeWindowName("%%%"), "copilot-task");
	assert.equal(safeWindowName("x".repeat(60)).length, 40);
});

test("working directories must be absolute existing directories", () => {
	assert.throws(() => requireDirectory("."), /absolute path/);
	assert.throws(() => requireDirectory("/definitely/not/a/directory"), /ENOENT/);
	assert.equal(requireDirectory(process.cwd()), process.cwd());
});

test("activity hooks set and clear a pane-scoped session marker", () => {
	const calls = [];
	const env = { TMUX: "/tmp/tmux,1,0", TMUX_PANE: "%7" };
	const execute = (...args) => calls.push(args);

	assert.equal(setCopilotActivity("session-123", true, env, execute), true);
	assert.equal(setCopilotActivity("session-123", false, env, execute), true);
	assert.deepEqual(calls.map((call) => call[1]), [
		["set-option", "-p", "-t", "%7", "@copilot_busy_session-123", "1"],
		["set-option", "-p", "-u", "-t", "%7", "@copilot_busy_session-123"],
	]);
});

test("activity hooks are harmless outside tmux", () => {
	let called = false;
	assert.equal(setCopilotActivity("session-123", true, {}, () => { called = true; }), false);
	assert.equal(called, false);
	assert.throws(() => getTmuxContext({}), /Run this Copilot session inside tmux/);
});

test("window activity reflects busy panes and clears when the window is idle", () => {
	const calls = [];
	const env = { TMUX: "/tmp/tmux,1,0", TMUX_PANE: "%7" };
	const execute = (_command, args) => {
		calls.push(args);
		if (args[0] === "display-message") {
			return args.at(-1) === "#{session_id}" ? "$2" : "@4";
		}
		if (args[0] === "list-panes") {
			return "%7\n%8";
		}
		if (args[0] === "list-windows") {
			return "\nwaiting";
		}
		if (args[0] === "show-options" && args.includes("%7")) {
			return "@copilot_busy_session-123 1";
		}
		return "";
	};

	assert.equal(refreshCopilotWindowActivity(env, execute), true);
	assert.deepEqual(calls.at(-4), ["set-option", "-w", "-t", "@4", "@copilot_window_busy", "1"]);
	assert.deepEqual(calls.at(-1), ["set-option", "-t", "$2", "@copilot_session_busy", "waiting"]);
	calls.length = 0;
	assert.equal(refreshCopilotWindowActivity(env, (_command, args) => {
		calls.push(args);
		if (args[0] === "display-message") {
			return args.at(-1) === "#{session_id}" ? "$2" : "@4";
		}
		return args[0] === "list-panes" ? "%7" : "";
	}), false);
	assert.deepEqual(calls.at(-1), ["set-option", "-u", "-t", "$2", "@copilot_session_busy"]);
	assert.deepEqual(calls.at(-4), ["set-option", "-w", "-u", "-t", "@4", "@copilot_window_busy"]);
});

test("session hooks track the Copilot ID on its tmux pane", () => {
	const calls = [];
	const env = { TMUX: "/tmp/tmux,1,0", TMUX_PANE: "%7" };
	const execute = (_command, args) => {
		calls.push(args);
		return args[0] === "show-options" ? "session-123" : "";
	};

	assert.equal(setCopilotSessionPane("session-123", env, execute), true);
	assert.equal(clearCopilotSessionPane("session-123", env, execute), true);
	assert.deepEqual(calls, [
		["set-option", "-p", "-t", "%7", "@copilot_session_id", "session-123"],
		["show-options", "-pqv", "-t", "%7", "@copilot_session_id"],
		["set-option", "-p", "-u", "-t", "%7", "@copilot_session_id"],
		["set-option", "-p", "-u", "-t", "%7", "@copilot_busy_session-123"],
	]);
});

test("session lookup returns only the tracked Copilot pane", () => {
	const calls = [];
	const execute = (_command, args) => {
		calls.push(args);
		return [
			"%1\tcopilot\tsession-123",
			"%2\tzsh\tsession-123",
			"%3\tcopilot\tother-session",
		].join("\n");
	};
	assert.deepEqual(listCopilotPanes("session-123", execute, "$4"), [{ paneId: "%1" }]);
	assert.deepEqual(calls, [[
		"list-panes",
		"-s",
		"-t",
		"$4",
		"-F",
		"#{pane_id}\t#{pane_current_command}\t#{@copilot_session_id}",
	]]);
});

test("window creation validates tmux session IDs", async () => {
	const { createWindow } = await import("../src/tmux.mjs");
	assert.throws(
		() => createWindow({ sessionId: "bad;id", name: "test", cwd: process.cwd(), command: "true" }),
		/Invalid tmux session ID/,
	);
});

test("startup clears stale markers on only the current pane", () => {
	const calls = [];
	const execute = (_command, args) => {
		calls.push(args);
		if (args[0] === "show-options") {
			return "@copilot_busy_old-session 1\n@copilot_busy_old-question waiting\n@copilot_busy_old-result ready\n@unrelated value\n";
		}
		return "";
	};
	clearCopilotActivityOptions(
		{ TMUX: "/tmp/tmux,1,0", TMUX_PANE: "%7" },
		execute,
	);
	assert.deepEqual(calls.slice(1), [
		["set-option", "-p", "-u", "-t", "%7", "@copilot_busy_old-session"],
		["set-option", "-p", "-u", "-t", "%7", "@copilot_busy_old-question"],
		["set-option", "-p", "-u", "-t", "%7", "@copilot_busy_old-result"],
	]);
});
