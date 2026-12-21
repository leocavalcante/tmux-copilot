import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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
		assert.equal(renderWindowStatus("window-status-format"), "#[fg=#b58900]●#[default] 0 | shell");
		assert.equal(renderWindowStatus("window-status-current-format"), "  #[fg=#b58900]●#[default] #[fg=blue,bold]shell");
		assert.match(renderSessionStatus(), /^#\[fg=#b58900\]●/);
		const otherPane = tmux(["split-window", "-d", "-P", "-F", "#{pane_id}", "sleep 30"]);
		const otherEnv = { ...env, TMUX_PANE: otherPane };
		setCopilotActivity("session-2", "waiting", otherEnv, execute);
		assert.equal(refreshCopilotWindowActivity(otherEnv, execute), true);
		assert.equal(renderWindowStatus("window-status-format"), "#[fg=#dc322f]●#[default] 0 | shell");
		assert.equal(renderWindowStatus("window-status-current-format"), "  #[fg=#dc322f]●#[default] #[fg=blue,bold]shell");
		assert.match(renderSessionStatus(), /^#\[fg=#dc322f\]●/);
		setCopilotActivity("session-1", "compacting", env, execute);
		assert.equal(refreshCopilotWindowActivity(env, execute), true);
		assert.match(renderWindowStatus("window-status-format"), /^#\[fg=#dc322f\]●/);
		assert.match(renderSessionStatus(), /^#\[fg=#dc322f\]●/);
		setCopilotActivity("session-2", true, otherEnv, execute);
		assert.equal(refreshCopilotWindowActivity(otherEnv, execute), true);
		assert.equal(renderWindowStatus("window-status-format"), "#[fg=#6c71c4]●#[default] 0 | shell");
		assert.equal(renderWindowStatus("window-status-current-format"), "  #[fg=#6c71c4]●#[default] #[fg=blue,bold]shell");
		assert.match(renderSessionStatus(), /^#\[fg=#6c71c4\]●/);
		tmux(["set-option", "-p", "-u", "-t", paneId, "@copilot_busy_session-1"]);
		assert.equal(refreshCopilotWindowActivity(otherEnv, execute), true);
		assert.match(renderWindowStatus("window-status-current-format"), /^  #\[fg=#b58900\]●/);
		assert.match(renderSessionStatus(), /^#\[fg=#b58900\]●/);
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
