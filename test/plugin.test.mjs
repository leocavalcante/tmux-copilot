import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { refreshCopilotWindowActivity, setCopilotActivity } from "../src/tmux.mjs";

test("tmux plugin installs its status row without touching the live server", () => {
	const directory = mkdtempSync(join(tmpdir(), "tmux-copilot-test-"));
	const socket = join(directory, "server.sock");
	const plugin = resolve("tmux-copilot.tmux");
	const tmux = (args) => execFileSync("tmux", ["-S", socket, "-f", "/dev/null", ...args], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();

	try {
		tmux(["new-session", "-d", "-s", "plugin-test", "-n", "shell", "sleep 30"]);
		tmux(["set-option", "-g", "@tmux-copilot-status-interval", "5"]);
		tmux(["set-option", "-g", "window-status-format", "#I | #W#{?@copilot_window_busy, #[fg=#fabd2f]●#[default],}"]);
		tmux(["set-option", "-g", "window-status-current-format", "#{?@copilot_window_busy,#[fg=#{?#{==:#{@copilot_window_busy},waiting},#fb4934,#fabd2f}]●#[default] ,}current #W"]);
		const statusRow = (index) => tmux(["show-options", "-gv", `status-format[${index}]`]);
		const windowRow = statusRow(0);
		tmux(["run-shell", plugin]);
		assert.equal(tmux(["show-options", "-gv", "status"]), "2");
		assert.equal(tmux(["show-options", "-gv", "status-interval"]), "5");
		const sessionRow = statusRow(0);
		assert.match(sessionRow, /tmux-session-activity/);
		assert.equal(statusRow(1), windowRow);
		tmux(["run-shell", plugin]);
		assert.equal(statusRow(0), sessionRow);
		assert.equal(statusRow(1), windowRow);
		const paneId = tmux(["list-panes", "-F", "#{pane_id}"]);
		const windowId = tmux(["display-message", "-p", "-t", paneId, "#{window_id}"]);
		const env = { TMUX: socket, TMUX_PANE: paneId };
		const execute = (_command, args) => tmux(args);
		const renderWindowStatus = (option) => tmux(["display-message", "-p", "-t", windowId, `#{E:${option}}`]);
		const tmuxPid = tmux(["display-message", "-p", "#{pid}"]);
		const renderSessionStatus = () => {
			assert.equal(execFileSync(resolve("scripts/tmux-session-activity"), [], {
				encoding: "utf8",
				env: { ...process.env, TMUX: `${socket},${tmuxPid},0` },
			}), "");
			const format = statusRow(0).replace(/#\([^)]*\)/, "");
			return tmux(["display-message", "-p", "-t", paneId, format]).replace(/^#\[align=left\] /, "");
		};
		tmux(["set-option", "-p", "-t", paneId, "@copilot_busy_session-1", "1"]);
		assert.equal(refreshCopilotWindowActivity(env, execute), true);
		assert.equal(renderWindowStatus("window-status-format"), "#[fg=#fabd2f]●#[default] 0 | shell");
		assert.equal(renderWindowStatus("window-status-current-format"), "#[fg=#fabd2f]●#[default] current shell");
		assert.match(renderSessionStatus(), /^#\[fg=#fabd2f\]●/);
		const otherPane = tmux(["split-window", "-d", "-P", "-F", "#{pane_id}", "sleep 30"]);
		const otherEnv = { ...env, TMUX_PANE: otherPane };
		setCopilotActivity("session-2", "waiting", otherEnv, execute);
		assert.equal(refreshCopilotWindowActivity(otherEnv, execute), true);
		assert.equal(renderWindowStatus("window-status-format"), "#[fg=#fb4934]●#[default] 0 | shell");
		assert.equal(renderWindowStatus("window-status-current-format"), "#[fg=#fb4934]●#[default] current shell");
		assert.match(renderSessionStatus(), /^#\[fg=#fb4934\]●/);
		setCopilotActivity("session-1", "compacting", env, execute);
		assert.equal(refreshCopilotWindowActivity(env, execute), true);
		assert.match(renderWindowStatus("window-status-format"), /^#\[fg=#fb4934\]●/);
		assert.match(renderSessionStatus(), /^#\[fg=#fb4934\]●/);
		setCopilotActivity("session-2", true, otherEnv, execute);
		assert.equal(refreshCopilotWindowActivity(otherEnv, execute), true);
		assert.equal(renderWindowStatus("window-status-format"), "#[fg=#d3869b]●#[default] 0 | shell");
		assert.equal(renderWindowStatus("window-status-current-format"), "#[fg=#d3869b]●#[default] current shell");
		assert.match(renderSessionStatus(), /^#\[fg=#d3869b\]●/);
		tmux(["set-option", "-p", "-u", "-t", paneId, "@copilot_busy_session-1"]);
		assert.equal(refreshCopilotWindowActivity(otherEnv, execute), true);
		assert.match(renderWindowStatus("window-status-current-format"), /^#\[fg=#fabd2f\]●/);
		assert.match(renderSessionStatus(), /^#\[fg=#fabd2f\]●/);
		setCopilotActivity("session-2", false, otherEnv, execute);
		assert.equal(refreshCopilotWindowActivity(env, execute), false);
		assert.equal(renderWindowStatus("window-status-format"), "0 | shell");
		assert.equal(renderWindowStatus("window-status-current-format"), "current shell");
		assert.equal(renderSessionStatus(), "plugin-test");
		tmux(["new-session", "-d", "-s", "other", "sleep 30"]);
		assert.equal(renderSessionStatus(), "other  plugin-test");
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
