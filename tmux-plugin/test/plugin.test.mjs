import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout } from "node:timers/promises";
import test from "node:test";
import { refreshCopilotWindowActivity, setCopilotActivity } from "../../copilot-plugin/src/tmux.mjs";

test("tmux plugin installs its status row without touching the live server", () => {
	const directory = mkdtempSync(join(tmpdir(), "tmux-copilot-test-"));
	const socket = join(directory, "server.sock");
	const plugin = fileURLToPath(new URL("../../tmux-copilot.tmux", import.meta.url));
	const statusScript = fileURLToPath(new URL("../scripts/tmux-session-activity", import.meta.url));
	const tmux = (args) => execFileSync("tmux", ["-S", socket, "-f", "/dev/null", ...args], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();

	try {
		tmux(["new-session", "-d", "-s", "plugin-test", "-n", "shell", "sleep 30"]);
		tmux(["set-option", "-g", "@tmux-copilot-status-interval", "5"]);
		tmux(["set-option", "-g", "window-status-format", "#I | #W#{?@copilot_window_busy, #[fg=#fabd2f]●#[default],}"]);
		tmux(["set-option", "-g", "window-status-current-format", "#{?@copilot_window_busy,#[fg=#{?#{==:#{@copilot_window_busy},waiting},#fb4934,#{?#{==:#{@copilot_window_busy},compacting},#d3869b,#fabd2f}}]●#[default] ,}#[fg=blue,bold]  #W"]);
		tmux(["set-option", "-g", "status-left", "LEFT"]);
		tmux(["set-option", "-g", "status-right", "RIGHT"]);
		const statusRow = (index) => tmux(["show-options", "-gv", `status-format[${index}]`]);
		const windowRow = statusRow(0);
		tmux(["set-option", "-g", "status-format[1]", windowRow]);
		tmux(["set-option", "-g", "status-format[0]", "#[align=right] #(tmux-session-activity)old"]);
		tmux(["run-shell", plugin]);
		assert.equal(tmux(["show-options", "-gv", "status"]), "on");
		assert.equal(tmux(["show-options", "-gv", "status-justify"]), "centre");
		assert.equal(tmux(["show-options", "-gv", "status-interval"]), "5");
		const sessionRow = statusRow(0);
		assert.ok(sessionRow.includes(statusScript));
		assert.match(sessionRow, /^#\{@tmux-copilot-single-row\}/);
		assert.match(sessionRow, /#\[fg=#83a598\]#\[bold\]#\{session_name\}/);
		assert.match(sessionRow, /#\{W:/);
		assert.ok(sessionRow.indexOf("status-left}") > sessionRow.indexOf("status-right-style"));
		assert.equal(statusRow(1), windowRow);
		tmux(["run-shell", plugin]);
		assert.equal(statusRow(0), sessionRow);
		assert.equal(statusRow(1), windowRow);
		const windowFormat = tmux(["show-options", "-gv", "window-status-format"]);
		const currentWindowFormat = tmux(["show-options", "-gv", "window-status-current-format"]);
		tmux(["run-shell", plugin]);
		assert.equal(tmux(["show-options", "-gv", "window-status-format"]), windowFormat);
		assert.equal(tmux(["show-options", "-gv", "window-status-current-format"]), currentWindowFormat);
		const paneId = tmux(["list-panes", "-F", "#{pane_id}"]);
		const windowId = tmux(["display-message", "-p", "-t", paneId, "#{window_id}"]);
		const env = { TMUX: socket, TMUX_PANE: paneId };
		const execute = (_command, args) => tmux(args);
		const renderWindowStatus = (option) => tmux(["display-message", "-p", "-t", windowId, `|#{E:${option}}|`]).slice(1, -1);
		const tmuxPid = tmux(["display-message", "-p", "#{pid}"]);
		const renderSessionStatus = () => {
			assert.equal(execFileSync(statusScript, [], {
				encoding: "utf8",
				env: { ...process.env, TMUX: `${socket},${tmuxPid},0` },
			}), "");
			const row = statusRow(0);
			const start = row.indexOf("#{S/n:");
			const end = row.indexOf("#[pop-default]", start);
			return tmux(["display-message", "-p", "-t", paneId, row.slice(start, end)]).trim();
		};
		const renderedRow = tmux(["display-message", "-p", "-t", paneId, "#{E:status-format[0]}"]);
		assert.ok(renderedRow.indexOf("plugin-test") < renderedRow.indexOf("shell"));
		assert.ok(renderedRow.indexOf("shell") < renderedRow.indexOf("LEFT"));
		assert.ok(renderedRow.indexOf("LEFT") < renderedRow.indexOf("RIGHT"));
		tmux(["set-option", "-p", "-t", paneId, "@copilot_busy_session-1", "1"]);
		assert.equal(refreshCopilotWindowActivity(env, execute), true);
		assert.equal(renderWindowStatus("window-status-format"), "#[fg=brightmagenta]●#[default] 0 | shell");
		assert.equal(renderWindowStatus("window-status-current-format"), "  #[fg=brightmagenta]●#[default] #[fg=blue,bold]shell");
		assert.match(renderSessionStatus(), /^#\[fg=brightmagenta\]●/);
		const frames = ["●", "◉", "◎", "○", "◎", "◉"];
		for (let frame = 0; frame < 42; frame++) {
			tmux(["set-option", "-g", "@tmux-copilot-animation-frame", String(frame)]);
			const colorFrame = frame % 14;
			const color = [0, 1, 6, 7, 8, 13].includes(colorFrame) ? "brightmagenta" : "magenta";
			const dot = `#[fg=${color}]${frames[frame % 6]}#[default]`;
			assert.equal(renderWindowStatus("window-status-format"), `${dot} 0 | shell`);
			assert.ok(renderSessionStatus().startsWith(dot));
		}
		tmux(["set-option", "-g", "@tmux-copilot-animation-frame", "0"]);
		const otherPane = tmux(["split-window", "-d", "-P", "-F", "#{pane_id}", "sleep 30"]);
		const otherEnv = { ...env, TMUX_PANE: otherPane };
		setCopilotActivity("session-2", "waiting", otherEnv, execute);
		assert.equal(refreshCopilotWindowActivity(otherEnv, execute), true);
		assert.equal(renderWindowStatus("window-status-format"), "#[fg=#dc322f]●#[default] 0 | shell");
		assert.equal(renderWindowStatus("window-status-current-format"), "  #[fg=#dc322f]●#[default] #[fg=blue,bold]shell");
		assert.match(renderSessionStatus(), /^#\[fg=#dc322f\]●/);
		tmux(["set-option", "-g", "@tmux-copilot-animation-frame", "3"]);
		assert.match(renderWindowStatus("window-status-format"), /^#\[fg=#dc322f\]●/);
		assert.match(renderSessionStatus(), /^#\[fg=#dc322f\]●/);
		tmux(["set-option", "-g", "@tmux-copilot-animation-frame", "0"]);
		setCopilotActivity("session-1", "compacting", env, execute);
		assert.equal(refreshCopilotWindowActivity(env, execute), true);
		assert.match(renderWindowStatus("window-status-format"), /^#\[fg=#dc322f\]●/);
		assert.match(renderSessionStatus(), /^#\[fg=#dc322f\]●/);
		setCopilotActivity("session-2", true, otherEnv, execute);
		assert.equal(refreshCopilotWindowActivity(otherEnv, execute), true);
		assert.equal(renderWindowStatus("window-status-format"), "#[fg=blue]●#[default] 0 | shell");
		assert.equal(renderWindowStatus("window-status-current-format"), "  #[fg=blue]●#[default] #[fg=blue,bold]shell");
		assert.match(renderSessionStatus(), /^#\[fg=blue\]●/);
		for (let frame = 0; frame < frames.length; frame++) {
			tmux(["set-option", "-g", "@tmux-copilot-animation-frame", String(frame)]);
			const dot = `#[fg=blue]${frames[frame]}#[default]`;
			assert.ok(renderWindowStatus("window-status-format").startsWith(dot));
			assert.ok(renderSessionStatus().startsWith(dot));
		}
		tmux(["set-option", "-g", "@tmux-copilot-animation-frame", "0"]);
		tmux(["set-option", "-p", "-u", "-t", paneId, "@copilot_busy_session-1"]);
		assert.equal(refreshCopilotWindowActivity(otherEnv, execute), true);
		assert.match(renderWindowStatus("window-status-current-format"), /^  #\[fg=brightmagenta\]●/);
		assert.match(renderSessionStatus(), /^#\[fg=brightmagenta\]●/);
		setCopilotActivity("session-2", false, otherEnv, execute);
		assert.equal(refreshCopilotWindowActivity(env, execute), false);
		assert.equal(renderWindowStatus("window-status-format"), "0 | shell");
		assert.equal(renderWindowStatus("window-status-current-format"), "#[fg=blue,bold]  shell");
		assert.equal(renderSessionStatus(), "plugin-test");
		tmux(["new-session", "-d", "-s", "other", "sleep 30"]);
		assert.equal(renderSessionStatus(), "other  plugin-test");
		tmux(["set-option", "-g", "status-format[0]", windowRow]);
		tmux(["run-shell", plugin]);
		assert.equal(statusRow(0), sessionRow);
		const previousDots = [
			"#{?@copilot_window_busy,#[fg=#{?#{==:#{@copilot_window_busy},waiting},#dc322f,#{?#{==:#{@copilot_window_busy},compacting},#6c71c4,#b58900}}]●#[default] ,}",
			"#{?@copilot_window_busy,#[fg=#{?#{==:#{@copilot_window_busy},waiting},#fb4934,#{?#{==:#{@copilot_window_busy},compacting},#d3869b,#fabd2f}}]●#[default] ,}",
		];
		for (const previousDot of previousDots) {
			tmux(["set-option", "-g", "window-status-current-format", `#{?@copilot_window_busy,  ,}${previousDot}#[fg=blue,bold]#{?@copilot_window_busy,,  }#W`]);
			tmux(["run-shell", plugin]);
			assert.equal(tmux(["show-options", "-gv", "window-status-current-format"]), currentWindowFormat);
		}
	} finally {
		if (existsSync(socket)) {
			tmux(["kill-server"]);
		}
		if (existsSync(socket)) {
			unlinkSync(socket);
		}
		rmdirSync(directory);
	}
});

test("activity pulses with an attached client and pauses while waiting or idle", async () => {
	const directory = mkdtempSync(join(tmpdir(), "tmux-copilot-animation-test-"));
	const socket = join(directory, "server.sock");
	const plugin = fileURLToPath(new URL("../../tmux-copilot.tmux", import.meta.url));
	const tmux = (args) => execFileSync("tmux", ["-S", socket, "-f", "/dev/null", ...args], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
	let client;

	try {
		tmux(["new-session", "-d", "-s", "animation-test", "sleep 30"]);
		tmux(["run-shell", plugin]);
		client = spawn("tmux", ["-S", socket, "-C", "attach-session", "-t", "animation-test"], {
			stdio: ["pipe", "pipe", "pipe"],
		});
		client.stdout.resume();
		client.stderr.resume();
		const frame = () => tmux(["show-options", "-gqv", "@tmux-copilot-animation-frame"]);
		tmux(["set-option", "-t", "animation-test", "@copilot_session_busy", "1"]);
		const initial = frame();
		const deadline = Date.now() + 2500;
		while (frame() === initial && Date.now() < deadline) {
			await setTimeout(50);
		}
		assert.notEqual(frame(), initial);
		tmux(["run-shell", plugin]);
		assert.equal(tmux(["show-options", "-gqv", "@tmux-copilot-animation-running"]), "1");
		tmux(["set-option", "-t", "animation-test", "@copilot_session_busy", "waiting"]);
		await setTimeout(200);
		const waitingFrame = frame();
		await setTimeout(250);
		assert.equal(frame(), waitingFrame);
		tmux(["set-option", "-t", "animation-test", "@copilot_session_busy", "compacting"]);
		const resumeDeadline = Date.now() + 2500;
		while (frame() === waitingFrame && Date.now() < resumeDeadline) {
			await setTimeout(50);
		}
		assert.notEqual(frame(), waitingFrame);
		tmux(["set-option", "-u", "-t", "animation-test", "@copilot_session_busy"]);
		await setTimeout(200);
		const idleFrame = frame();
		await setTimeout(250);
		assert.equal(frame(), idleFrame);
		tmux(["new-session", "-d", "-s", "detached-work", "sleep 30"]);
		tmux(["set-option", "-t", "detached-work", "@copilot_session_busy", "1"]);
		const detachedDeadline = Date.now() + 2500;
		while (frame() === idleFrame && Date.now() < detachedDeadline) {
			await setTimeout(50);
		}
		assert.notEqual(frame(), idleFrame);
		const exited = new Promise((resolve) => client.once("exit", resolve));
		client.stdin.end();
		await exited;
		await setTimeout(200);
		const unattachedFrame = frame();
		await setTimeout(250);
		assert.equal(frame(), unattachedFrame);
	} finally {
		client?.stdin.end();
		if (existsSync(socket)) {
			tmux(["kill-server"]);
		}
		if (existsSync(socket)) {
			unlinkSync(socket);
		}
		rmdirSync(directory);
	}
});
