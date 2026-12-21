import { execFile } from "node:child_process";

const askpassHelper = /^\S*\/copilot-runtime(\s|$)/;

// Copilot answers SUDO_ASKPASS, SSH_ASKPASS, and GIT_ASKPASS prompts in its own UI without
// emitting a session event; the prompt is open while its askpass helper process is alive.
export function hasPendingAskpass(psOutput, rootPid) {
	const processes = psOutput
		.split("\n")
		.map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
		.filter(Boolean)
		.map(([, pid, ppid, args]) => ({ pid: Number(pid), ppid: Number(ppid), args }));
	const descendants = new Set([Number(rootPid)]);
	let grew = true;
	while (grew) {
		grew = false;
		for (const { pid, ppid } of processes) {
			if (descendants.has(ppid) && !descendants.has(pid)) {
				descendants.add(pid);
				grew = true;
			}
		}
	}
	return processes.some(({ ppid, args }) =>
		ppid !== Number(rootPid) && descendants.has(ppid) && askpassHelper.test(args));
}

export function checkPendingAskpass(rootPid = process.ppid) {
	return new Promise((resolve) => {
		execFile("ps", ["-A", "-o", "pid=,ppid=,args="], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
			resolve(error ? false : hasPendingAskpass(stdout, rootPid));
		});
	});
}
