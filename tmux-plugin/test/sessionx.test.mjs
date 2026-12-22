import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = (name) => fileURLToPath(new URL(`../scripts/${name}`, import.meta.url));

test("SessionX fzf shim appends status-bar dots to session entries and reloads", () => {
	const directory = mkdtempSync(join(tmpdir(), "tmux-copilot-sessionx-"));
	const socket = join(directory, "server.sock");
	const tmux = (args) => execFileSync("tmux", ["-S", socket, "-f", "/dev/null", ...args], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
	const stubDirectory = join(directory, "bin");
	execFileSync("mkdir", [stubDirectory]);
	writeFileSync(join(stubDirectory, "fzf-tmux"), `#!/bin/sh\ncat > "${directory}/stdin"\nprintf '%s\\0' "$@" > "${directory}/args"\n`);
	chmodSync(join(stubDirectory, "fzf-tmux"), 0o755);

	try {
		for (const session of ["idle", "asking", "done", "working"]) {
			tmux(["new-session", "-d", "-s", session, "sleep 30"]);
		}
		tmux(["run-shell", fileURLToPath(new URL("../../tmux-copilot.tmux", import.meta.url))]);
		tmux(["set-option", "-g", "@tmux-copilot-animation-frame", "0"]);
		tmux(["set-option", "-p", "-t", "asking:", "@copilot_busy_a", "waiting"]);
		tmux(["set-option", "-p", "-t", "done:", "@copilot_busy_b", "ready"]);
		tmux(["set-option", "-p", "-t", "working:", "@copilot_busy_c", "1"]);
		const env = {
			...process.env,
			TMUX: `${socket},${tmux(["display-message", "-p", "#{pid}"])},0`,
			TMUX_COPILOT_SESSIONX_PATH: `${stubDirectory}:${process.env.PATH}`,
		};
		delete env.TMUX_COPILOT_SESSIONX_DECORATED;
		execFileSync(script("tmux-session-activity"), [], { env });

		const dots = {
			asking: "\x1b[38;2;220;50;47m●\x1b[0m\x1b[0m",
			done: "\x1b[34m●\x1b[0m\x1b[0m",
			working: "\x1b[95m●\x1b[0m\x1b[0m",
		};
		const decorated = [
			"/some/dir",
			"idle",
			`asking  ${dots.asking}`,
			`done  ${dots.done}`,
			`working  ${dots.working}`,
			"missing",
		].join("\n") + "\n";
		const backBind = "ctrl-b:reload(echo -e \"idle\nasking\")+change-preview(preview.sh {1})";
		const args = [
			"--ansi",
			"--bind", backBind,
			"--bind", "alt-bspace:execute-silent(tmux kill-session -t {1})+reload(printf 'done\\nidle\\n')",
			"--bind", "ctrl-r:reload(bash -c 'echo (x)')",
		];
		execFileSync(script("sessionx-shims/fzf-tmux"), args, {
			env,
			input: "/some/dir\nidle\nasking\ndone\nworking\nmissing\n",
		});
		assert.equal(readFileSync(join(directory, "stdin"), "utf8"), decorated);
		const passed = readFileSync(join(directory, "args"), "utf8").split("\0").slice(0, -1);
		const pipe = ` | '${script("sessionx-decorate")}'`;
		assert.deepEqual(passed, [
			"--ansi",
			"--bind", `ctrl-b:reload(echo -e "idle\nasking"${pipe})+change-preview(preview.sh {1})`,
			"--bind", `alt-bspace:execute-silent(tmux kill-session -t {1})+reload(printf 'done\\nidle\\n'${pipe})`,
			"--bind", "ctrl-r:reload(bash -c 'echo (x)')",
		]);
		const reload = passed[4].slice(passed[4].indexOf("reload(") + 7, -1);
		assert.equal(execFileSync("/bin/sh", ["-c", reload], { encoding: "utf8", env }), `done  ${dots.done}\nidle\n`);

		execFileSync(script("sessionx-shims/fzf-tmux"), args, {
			env: { ...env, TMUX_COPILOT_SESSIONX_DECORATED: "1" },
			input: "asking\n",
		});
		assert.equal(readFileSync(join(directory, "stdin"), "utf8"), "asking\n");
		assert.deepEqual(readFileSync(join(directory, "args"), "utf8").split("\0").slice(0, -1), args);
	} finally {
		try {
			tmux(["kill-server"]);
		} catch {}
		rmSync(directory, { recursive: true, force: true });
	}
});
