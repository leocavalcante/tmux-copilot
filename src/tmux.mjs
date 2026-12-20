import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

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

export function setCopilotActivity(sessionId, busy, env = process.env, execute = run) {
	if (!env.TMUX || !/^%\d+$/.test(env.TMUX_PANE ?? "")) {
		return false;
	}
	const option = busyOptionName(sessionId);
	const args = busy
		? ["set-option", "-p", "-t", env.TMUX_PANE, option, "1"]
		: ["set-option", "-p", "-u", "-t", env.TMUX_PANE, option];
	execute("tmux", args, { stdio: "ignore" });
	return true;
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
	const busy = panes.some((paneId) => {
		const options = execute("tmux", ["show-options", "-pq", "-t", paneId]);
		return /^@copilot_busy_[A-Za-z0-9_-]+\s+1$/m.test(options);
	});
	const args = busy
		? ["set-option", "-w", "-t", windowId, "@copilot_window_busy", "1"]
		: ["set-option", "-w", "-u", "-t", windowId, "@copilot_window_busy"];
	execute("tmux", args, { stdio: "ignore" });
	return busy;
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
	for (const line of options.split("\n")) {
		const match = line.match(/^(@copilot_busy_[A-Za-z0-9_-]+)\s+1$/);
		if (match) {
			execute("tmux", ["set-option", "-p", "-u", "-t", env.TMUX_PANE, match[1]], { stdio: "ignore" });
		}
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
