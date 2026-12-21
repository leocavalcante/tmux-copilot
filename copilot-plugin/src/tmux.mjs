import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

const activityOptions = /^(@copilot_busy_[A-Za-z0-9_-]+)\s+(1|waiting|compacting|ready)$/gm;
const activityRank = { ready: 1, "1": 2, compacting: 3, waiting: 4 };

export function strongerActivity(current, candidate) {
	return (activityRank[candidate] ?? 0) > (activityRank[current] ?? 0) ? candidate : current;
}

export function busyOptionName(sessionId) {
	if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) {
		throw new Error("Invalid Copilot session ID.");
	}
	return `@copilot_busy_${sessionId}`;
}

export function shellQuote(value) {
	return `'${String(value).replaceAll("'", "'\\''")}'`;
}

export function safeWindowName(value) {
	const name = String(value ?? "copilot-task")
		.trim()
		.replace(/[^A-Za-z0-9._-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40);
	return name || "copilot-task";
}

export function requireDirectory(path) {
	if (typeof path !== "string" || !isAbsolute(path)) {
		throw new Error("Working directory must be an absolute path.");
	}
	const absolutePath = resolve(path);
	if (!statSync(absolutePath).isDirectory()) {
		throw new Error("Working directory must be an existing directory.");
	}
	return absolutePath;
}

export function run(command, args, options = {}) {
	const result = execFileSync(command, args, {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		...options,
	});
	return (result ?? "").trim();
}

export function getTmuxContext(env = process.env, execute = run) {
	if (!env.TMUX || !/^%\d+$/.test(env.TMUX_PANE ?? "")) {
		throw new Error("Run this Copilot session inside tmux to manage tmux windows.");
	}
	const paneId = env.TMUX_PANE;
	const sessionId = execute("tmux", ["display-message", "-p", "-t", paneId, "#{session_id}"]);
	if (!/^\$\d+$/.test(sessionId)) {
		throw new Error("Could not determine the current tmux session.");
	}
	return { paneId, sessionId };
}

export function setCopilotActivity(sessionId, activity, env = process.env, execute = run) {
	if (!env.TMUX || !/^%\d+$/.test(env.TMUX_PANE ?? "")) {
		return false;
	}
	const option = busyOptionName(sessionId);
	const value = ["waiting", "compacting", "ready"].includes(activity) ? activity : "1";
	if (activity === "ready") {
		const windowId = execute("tmux", ["display-message", "-p", "-t", env.TMUX_PANE, "#{window_id}"]);
		const visibleWindows = execute("tmux", ["list-clients", "-F", "#{window_id}"]).split("\n");
		if (visibleWindows.includes(windowId)) {
			activity = false;
		}
	}
	const args = activity
		? ["set-option", "-p", "-t", env.TMUX_PANE, option, value]
		: ["set-option", "-p", "-u", "-t", env.TMUX_PANE, option];
	execute("tmux", args, { stdio: "ignore" });
	return true;
}

export function readPaneActivity(options) {
	let activity = "";
	for (const [, , value] of options.matchAll(activityOptions)) {
		activity = strongerActivity(activity, value);
	}
	return activity;
}

export function refreshCopilotWindowActivity(env = process.env, execute = run) {
	if (!env.TMUX || !/^%\d+$/.test(env.TMUX_PANE ?? "")) {
		return false;
	}
	const windowId = execute("tmux", ["display-message", "-p", "-t", env.TMUX_PANE, "#{window_id}"]);
	if (!/^@\d+$/.test(windowId)) {
		throw new Error("Could not determine the current tmux window.");
	}
	const panes = execute("tmux", ["list-panes", "-t", windowId, "-F", "#{pane_id}"])
		.split("\n")
		.filter(Boolean);
	let activity = "";
	for (const paneId of panes) {
		const paneActivity = readPaneActivity(execute("tmux", ["show-options", "-pq", "-t", paneId]));
		activity = strongerActivity(activity, paneActivity);
	}
	const args = activity
		? ["set-option", "-w", "-t", windowId, "@copilot_window_busy", activity]
		: ["set-option", "-w", "-u", "-t", windowId, "@copilot_window_busy"];
	execute("tmux", args, { stdio: "ignore" });
	refreshCopilotSessionActivity(windowId, execute);
	return Boolean(activity);
}

function refreshCopilotSessionActivity(windowId, execute) {
	const sessionId = execute("tmux", ["display-message", "-p", "-t", windowId, "#{session_id}"]);
	if (!/^\$\d+$/.test(sessionId)) {
		return;
	}
	let activity = "";
	for (const value of execute("tmux", ["list-windows", "-t", sessionId, "-F", "#{@copilot_window_busy}"]).split("\n")) {
		if (value.trim() === "ready") {
			activity = "ready";
			break;
		}
		activity = strongerActivity(activity, value.trim());
	}
	const args = activity
		? ["set-option", "-t", sessionId, "@copilot_session_busy", activity]
		: ["set-option", "-u", "-t", sessionId, "@copilot_session_busy"];
	execute("tmux", args, { stdio: "ignore" });
}

export function setCopilotSessionPane(sessionId, env = process.env, execute = run) {
	if (!env.TMUX || !/^%\d+$/.test(env.TMUX_PANE ?? "")) {
		return false;
	}
	busyOptionName(sessionId);
	execute("tmux", ["set-option", "-p", "-t", env.TMUX_PANE, "@copilot_session_id", sessionId]);
	return true;
}

export function clearCopilotSessionPane(sessionId, env = process.env, execute = run) {
	if (!env.TMUX || !/^%\d+$/.test(env.TMUX_PANE ?? "")) {
		return false;
	}
	busyOptionName(sessionId);
	const current = execute("tmux", ["show-options", "-pqv", "-t", env.TMUX_PANE, "@copilot_session_id"]);
	if (current !== sessionId) {
		return false;
	}
	execute("tmux", ["set-option", "-p", "-u", "-t", env.TMUX_PANE, "@copilot_session_id"]);
	execute("tmux", ["set-option", "-p", "-u", "-t", env.TMUX_PANE, busyOptionName(sessionId)]);
	return true;
}

export function clearCopilotActivityOptions(env = process.env, execute = run) {
	if (!env.TMUX || !/^%\d+$/.test(env.TMUX_PANE ?? "")) {
		return;
	}
	const options = execute("tmux", ["show-options", "-pq", "-t", env.TMUX_PANE]);
	for (const [, option] of options.matchAll(activityOptions)) {
		execute("tmux", ["set-option", "-p", "-u", "-t", env.TMUX_PANE, option], { stdio: "ignore" });
	}
}

export function listCopilotPanes(sessionId, execute = run, tmuxSessionId) {
	busyOptionName(sessionId);
	const args = ["list-panes"];
	if (tmuxSessionId !== undefined) {
		if (!/^\$\d+$/.test(tmuxSessionId)) {
			throw new Error("Invalid tmux session ID.");
		}
		args.push("-s", "-t", tmuxSessionId);
	} else {
		args.push("-a");
	}
	args.push("-F", "#{pane_id}\t#{pane_current_command}\t#{@copilot_session_id}");
	const output = execute("tmux", args);
	return output.split("\n").filter(Boolean).flatMap((line) => {
		const [paneId, command, id] = line.split("\t");
		return id === sessionId && /^%\d+$/.test(paneId) && command === "copilot"
			? [{ paneId }]
			: [];
	});
}

export function listTmuxSessions(execute = run) {
	const output = execute("tmux", [
		"list-sessions",
		"-F",
		"#{session_id}\t#{session_name}\t#{session_windows}",
	]);
	return output.split("\n").filter(Boolean).map((line) => {
		const [id, name, windows] = line.split("\t");
		return { id, name, windows: Number(windows) };
	});
}

export function createWindow({ sessionId, name, cwd, command, execute = run }) {
	if (!/^\$\d+$/.test(sessionId)) {
		throw new Error("Invalid tmux session ID.");
	}
	const paneId = execute("tmux", [
		"new-window",
		"-d",
		"-P",
		"-F",
		"#{pane_id}",
		"-t",
		`${sessionId}:`,
		"-n",
		safeWindowName(name),
		"-c",
		cwd,
		command,
	]);
	if (!/^%\d+$/.test(paneId)) {
		throw new Error("tmux did not return a valid pane ID.");
	}
	return paneId;
}
