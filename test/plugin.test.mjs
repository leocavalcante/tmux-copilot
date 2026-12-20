import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { refreshCopilotWindowActivity } from "../src/tmux.mjs";

test("tmux plugin installs its status row without touching the live server", () => {
	const directory = mkdtempSync(join(tmpdir(), "tmux-copilot-test-"));
	const socket = join(directory, "server.sock");
	const plugin = resolve("tmux-copilot.tmux");
	const tmux = (args) => execFileSync("tmux", ["-S", socket, "-f", "/dev/null", ...args], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();

	try {
		tmux(["new-session", "-d", "-s", "plugin-test", "sleep 30"]);
		tmux(["set-option", "-g", "@tmux-copilot-status-interval", "5"]);
		tmux(["set-option", "-g", "window-status-format", "#I | #W"]);
		tmux(["set-option", "-g", "window-status-current-format", "current #I"]);
		tmux(["run-shell", plugin]);
		assert.equal(tmux(["show-options", "-gv", "status"]), "2");
		assert.equal(tmux(["show-options", "-gv", "status-interval"]), "5");
		assert.match(tmux(["show-options", "-gv", "status-format[1]"]), /tmux-session-activity/);
		assert.equal(
			tmux(["show-options", "-gv", "window-status-format"]),
			"#I | #W#{?@copilot_window_busy, #[fg=#fabd2f]●#[default],}",
		);
		assert.equal(
			tmux(["show-options", "-gv", "window-status-current-format"]),
			"current #I#{?@copilot_window_busy, #[fg=#fabd2f]●#[default],}",
		);
		tmux(["run-shell", plugin]);
		assert.equal(
			tmux(["show-options", "-gv", "window-status-format"]),
			"#I | #W#{?@copilot_window_busy, #[fg=#fabd2f]●#[default],}",
		);
		tmux(["set-option", "-w", "@copilot_window_busy", "1"]);
		assert.equal(
			tmux(["display-message", "-p", "#{?@copilot_window_busy,busy,idle}"]),
			"busy",
		);
		const paneId = tmux(["list-panes", "-F", "#{pane_id}"]);
		const windowId = tmux(["display-message", "-p", "-t", paneId, "#{window_id}"]);
		const env = { TMUX: socket, TMUX_PANE: paneId };
		const execute = (_command, args) => tmux(args);
		tmux(["set-option", "-w", "-u", "-t", windowId, "@copilot_window_busy"]);
		tmux(["set-option", "-p", "-t", paneId, "@copilot_busy_session-1", "1"]);
		assert.equal(refreshCopilotWindowActivity(env, execute), true);
		assert.equal(
			tmux(["display-message", "-p", "-t", windowId, "#{?@copilot_window_busy,busy,idle}"]),
			"busy",
		);
		tmux(["set-option", "-p", "-u", "-t", paneId, "@copilot_busy_session-1"]);
		assert.equal(refreshCopilotWindowActivity(env, execute), false);
		assert.equal(
			tmux(["display-message", "-p", "-t", windowId, "#{?@copilot_window_busy,busy,idle}"]),
			"idle",
		);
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
