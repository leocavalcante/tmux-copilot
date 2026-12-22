import { execFileSync } from "node:child_process";
import { joinSession } from "@microsoft/copilot-sdk/extension";
import { checkPendingAskpass } from "../../src/askpass.mjs";
import {
	clearCopilotActivityOptions,
	clearCopilotSessionPane,
	createWindow,
	getTmuxContext,
	listCopilotPanes,
	listTmuxSessions,
	readPaneActivity,
	requireDirectory,
	refreshCopilotWindowActivity,
	run,
	safeWindowName,
	setCopilotActivity,
	setCopilotSessionPane,
	shellQuote,
} from "../../src/tmux.mjs";

const copilotCommand = process.env.COPILOT_COMMAND || "copilot";
const tmuxCommand = process.env.TMUX_COMMAND || "tmux";
let session;
let sessionWorkingDirectory = process.cwd();
let warnedAboutTmux = false;
const pendingRequests = new Set();
const userRequestEvents = [
	"user_input",
	"elicitation",
	"permission",
	"exit_plan_mode",
	"session_limits_exhausted",
	"auto_mode_recovery_consent",
	"auto_mode_switch",
];
let turnActive = false;
let compacting = false;
let askpassPending = false;
let askpassTimer;
const askpassPollInterval = 1000;

function failure(message) {
	return { textResultForLlm: message, resultType: "failure" };
}

function childInstructions(prompt, mainSessionId) {
	return `${prompt}\n\nYou are an interactive child session. Main Copilot session ID: ${mainSessionId}. Send progress, completion, blockers, and requests for user input to that session using peer-session messaging. Include your Copilot session ID in completion reports and report before asking the user whenever possible. When your task is complete and you are not needed immediately, send the completion report and wait idle for the parent to close this session so its history can be resumed later.`;
}

function readSavedSessions(cwd) {
	const result = run(copilotCommand, ["sessions", "list", "--json", "--limit", "100"], { cwd });
	const parsed = JSON.parse(result);
	if (!Array.isArray(parsed.sessions)) {
		throw new Error("Copilot returned an unexpected saved-session list.");
	}
	return parsed.sessions;
}

function displayName(value) {
	const name = String(value ?? "").replace(/\s+/g, " ").trim();
	return name.length > 80 ? `${name.slice(0, 77)}...` : name;
}

function listPaneActivity(sessionId) {
	const panes = runTmux(tmuxCommand, [
		"list-panes",
		"-s",
		"-t",
		sessionId,
		"-F",
		"#{pane_id}",
	]);
	return panes.split("\n").filter(Boolean).some((paneId) => {
		const options = runTmux(tmuxCommand, ["show-options", "-pq", "-t", paneId]);
		const activity = readPaneActivity(options);
		return Boolean(activity && activity !== "ready");
	});
}

function paneIsBusy(paneId, sessionId) {
	const activity = runTmux(tmuxCommand, [
		"show-options",
		"-pqv",
		"-t",
		paneId,
		`@copilot_busy_${sessionId}`,
	]);
	return activity === "1" || activity === "waiting" || activity === "compacting";
}

function runTmux(command, args) {
	return execFileSync(command, args, {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
}

async function updateActivity(sessionId, activity) {
	try {
		setCopilotActivity(sessionId, activity, process.env, (_command, args) => runTmux(tmuxCommand, args));
		refreshCopilotWindowActivity(process.env, (_command, args) => runTmux(tmuxCommand, args));
	} catch (error) {
		await reportTmuxWarning(`could not update the activity indicator: ${error.message}`);
	}
}

function currentActivity() {
	if (pendingRequests.size || askpassPending) {
		return "waiting";
	}
	if (compacting) {
		return "compacting";
	}
	return turnActive;
}

async function refreshActivity(sessionId) {
	await updateActivity(sessionId, currentActivity());
}

async function pollAskpass(sessionId) {
	const pending = await checkPendingAskpass();
	if (askpassTimer && pending !== askpassPending) {
		askpassPending = pending;
		await refreshActivity(sessionId);
	}
}

function startAskpassPolling(sessionId) {
	if (!askpassTimer) {
		askpassTimer = setInterval(() => void pollAskpass(sessionId), askpassPollInterval);
		askpassTimer.unref();
	}
}

function stopAskpassPolling() {
	clearInterval(askpassTimer);
	askpassTimer = undefined;
	askpassPending = false;
}

async function resetActivity(sessionId) {
	pendingRequests.clear();
	stopAskpassPolling();
	turnActive = false;
	await refreshActivity(sessionId);
}

async function finishTurn(sessionId) {
	if (!turnActive) {
		try {
			// A reload loses in-memory turn state, but retains the pane's marker.
			if (!process.env.TMUX || !/^%\d+$/.test(process.env.TMUX_PANE ?? "")
				|| !paneIsBusy(process.env.TMUX_PANE, sessionId)) {
				return;
			}
		} catch (error) {
			await reportTmuxWarning(`could not recover the turn activity: ${error.message}`);
			return;
		}
	}
	pendingRequests.clear();
	stopAskpassPolling();
	turnActive = false;
	compacting = false;
	await updateActivity(sessionId, "ready");
}

async function reportTmuxWarning(message) {
	if (!warnedAboutTmux && session) {
		warnedAboutTmux = true;
		await session.log(`tmux-copilot ${message}`, { level: "warning" });
	}
}

function foregroundOnly(handler) {
	return async (input) => {
		if (!session || input.sessionId === session.sessionId) {
			return handler(input);
		}
	};
}

session = await joinSession({
	hooks: {
		handlers: {
			onSessionStart: foregroundOnly(async (input) => {
				sessionWorkingDirectory = input.workingDirectory || sessionWorkingDirectory;
				try {
					clearCopilotActivityOptions(process.env, (_command, args) => runTmux(tmuxCommand, args));
				} catch (error) {
					await reportTmuxWarning(`could not clear stale activity markers: ${error.message}`);
				}
				try {
					refreshCopilotWindowActivity(process.env, (_command, args) => runTmux(tmuxCommand, args));
				} catch (error) {
					await reportTmuxWarning(`could not refresh the window activity indicator: ${error.message}`);
				}
				try {
					setCopilotSessionPane(input.sessionId, process.env, (_command, args) => runTmux(tmuxCommand, args));
				} catch (error) {
					await reportTmuxWarning(`could not mark the Copilot pane: ${error.message}`);
				}
				return undefined;
			}),
			onUserPromptSubmitted: foregroundOnly(async (input) => {
				turnActive = true;
				startAskpassPolling(input.sessionId);
				await refreshActivity(input.sessionId);
				return undefined;
			}),
			onAgentStop: foregroundOnly(async (input) => {
				await finishTurn(input.sessionId);
				return undefined;
			}),
			onSessionEnd: foregroundOnly(async (input) => {
				compacting = false;
				await resetActivity(input.sessionId);
				try {
					clearCopilotSessionPane(input.sessionId, process.env, (_command, args) => runTmux(tmuxCommand, args));
					refreshCopilotWindowActivity(process.env, (_command, args) => runTmux(tmuxCommand, args));
				} catch (error) {
					await reportTmuxWarning(`could not clear the session marker: ${error.message}`);
				}
				return undefined;
			}),
		},
	},
	tools: {
		definitions: [
			{
				name: "copilot_tmux_list_sessions",
				description: "List tmux sessions and recent saved Copilot CLI sessions, including their IDs and working directories.",
				parameters: { type: "object", properties: {} },
				handler: async () => {
					try {
						const context = getTmuxContext(process.env, (_command, args) => runTmux(tmuxCommand, args));
						const tmuxSessions = listTmuxSessions((command, args) => runTmux(tmuxCommand, args)).map((item) => ({
							...item,
							copilotBusy: listPaneActivity(item.id),
						}));
						const copilotSessions = readSavedSessions(sessionWorkingDirectory).map((item) => ({
							id: item.resumeId,
							name: displayName(item.name),
							cwd: item.cwd,
							repository: item.repository,
							branch: item.branch,
							modifiedAt: item.modifiedAt,
						}));
						return JSON.stringify({ currentTmuxSession: context.sessionId, tmuxSessions, copilotSessions }, null, 2);
					} catch (error) {
						return failure(`Could not list sessions: ${error.message}`);
					}
				},
			},
			{
				name: "copilot_tmux_start_session",
				description: "Start a steerable interactive Copilot CLI session in a new window of the current tmux session.",
				parameters: {
					type: "object",
					properties: {
						prompt: { type: "string", description: "The task for the new interactive Copilot session." },
						name: { type: "string", description: "Optional tmux window name." },
						workingDirectory: { type: "string", description: "Optional absolute working directory; defaults to this session's working directory." },
					},
					required: ["prompt"],
				},
				handler: async (args, invocation) => {
					try {
						if (typeof args.prompt !== "string" || !args.prompt.trim()) {
							return failure("A non-empty prompt is required.");
						}
						const context = getTmuxContext(process.env, (_command, tmuxArgs) => runTmux(tmuxCommand, tmuxArgs));
						const cwd = requireDirectory(args.workingDirectory || sessionWorkingDirectory);
						const prompt = childInstructions(args.prompt.trim(), invocation.sessionId);
						const command = `exec ${shellQuote(copilotCommand)} --experimental -i ${shellQuote(prompt)}`;
						const paneId = createWindow({
							sessionId: context.sessionId,
							name: safeWindowName(args.name),
							cwd,
							command,
							execute: (tmux, args) => runTmux(tmuxCommand, args),
						});
						return `Started interactive Copilot session in tmux window "${safeWindowName(args.name)}" (pane ${paneId}, directory ${cwd}).`;
					} catch (error) {
						return failure(`Could not start session: ${error.message}`);
					}
				},
			},
			{
				name: "copilot_tmux_resume_session",
				description: "Resume a saved Copilot CLI session in a new window of the current tmux session.",
				parameters: {
					type: "object",
					properties: {
						sessionId: { type: "string", description: "Saved Copilot session ID or ID prefix." },
						name: { type: "string", description: "Optional tmux window name." },
					},
					required: ["sessionId"],
				},
				handler: async (args) => {
					try {
						if (typeof args.sessionId !== "string" || !/^[A-Za-z0-9_-]{4,}$/.test(args.sessionId)) {
							return failure("Provide a valid Copilot session ID or ID prefix.");
						}
						const context = getTmuxContext(process.env, (_command, tmuxArgs) => runTmux(tmuxCommand, tmuxArgs));
						const sessions = readSavedSessions(sessionWorkingDirectory);
						const matches = sessions.filter((item) => item.resumeId === args.sessionId || item.resumeId?.startsWith(args.sessionId));
						if (matches.length !== 1) {
							return failure(matches.length
								? "That ID prefix matches multiple saved sessions; provide a longer ID."
								: "No matching saved local Copilot session was found.");
						}
						const saved = matches[0];
						const cwd = requireDirectory(saved.cwd);
						const name = safeWindowName(args.name || saved.name || `resume-${saved.resumeId.slice(0, 8)}`);
						const command = `exec ${shellQuote(copilotCommand)} --experimental --resume ${shellQuote(saved.resumeId)}`;
						const paneId = createWindow({
							sessionId: context.sessionId,
							name,
							cwd,
							command,
							execute: (tmux, args) => runTmux(tmuxCommand, args),
						});
						return `Resumed "${saved.name || saved.resumeId}" in tmux window "${name}" (pane ${paneId}, directory ${cwd}).`;
					} catch (error) {
						return failure(`Could not resume session: ${error.message}`);
					}
				},
			},
			{
				name: "copilot_tmux_close_session",
				description: "Close a completed, idle Copilot child session in tmux. It sends the documented /exit command, saves the conversation, and refuses while a foreground turn is active.",
				parameters: {
					type: "object",
					properties: {
						sessionId: { type: "string", description: "Exact Copilot session ID to close." },
						confirm: { type: "boolean", description: "Set true only after confirming the child is finished and should be closed." },
					},
					required: ["sessionId", "confirm"],
				},
				handler: async (args) => {
					try {
						if (args.confirm !== true || typeof args.sessionId !== "string") {
							return failure("Closing a session requires an exact session ID and explicit confirmation.");
						}
						const context = getTmuxContext(process.env, (_command, tmuxArgs) => runTmux(tmuxCommand, tmuxArgs));
						const panes = listCopilotPanes(
							args.sessionId,
							(_command, tmuxArgs) => runTmux(tmuxCommand, tmuxArgs),
							context.sessionId,
						);
						if (panes.length !== 1) {
							return failure(panes.length
								? "More than one tmux pane is marked with that Copilot session ID; refusing to close."
								: "No tracked Copilot pane with that session ID was found in this tmux server.");
						}
						const { paneId } = panes[0];
						if (paneIsBusy(paneId, args.sessionId)) {
							return failure("That Copilot session has an active foreground turn; refusing to close it.");
						}
						runTmux(tmuxCommand, ["send-keys", "-t", paneId, "/exit", "Enter"]);
						const deadline = Date.now() + 4000;
						while (Date.now() < deadline) {
							const paneIds = runTmux(tmuxCommand, ["list-panes", "-a", "-F", "#{pane_id}"])
								.split("\n")
								.filter(Boolean);
							if (!paneIds.includes(paneId)) {
								return `Closed idle Copilot session ${args.sessionId}; its saved history can be resumed later.`;
							}
							await new Promise((resolve) => setTimeout(resolve, 200));
						}
						return failure("The Copilot pane did not close after /exit; it was left running.");
					} catch (error) {
						return failure(`Could not close session: ${error.message}`);
					}
				},
			},
		],
	},
});

session.on("session.title_changed", async ({ agentId, data }) => {
	if (agentId || typeof data.title !== "string" || !data.title.trim()
		|| !process.env.TMUX || !/^%\d+$/.test(process.env.TMUX_PANE ?? "")) {
		return;
	}
	try {
		const windowId = runTmux(tmuxCommand, [
			"display-message", "-p", "-t", process.env.TMUX_PANE, "#{window_id}",
		]);
		if (!/^@\d+$/.test(windowId)) {
			throw new Error("Could not determine the current tmux window.");
		}
		runTmux(tmuxCommand, ["rename-window", "-t", windowId, "--", data.title]);
	} catch (error) {
		await reportTmuxWarning(`could not rename the tmux window: ${error.message}`);
	}
});

session.on("tool.execution_start", async ({ data }) => {
	if (data.toolName === "ask_user") {
		pendingRequests.add(`tool:${data.toolCallId}`);
		await refreshActivity(session.sessionId);
	}
});

session.on("tool.execution_complete", async ({ data }) => {
	if (pendingRequests.delete(`tool:${data.toolCallId}`)) {
		await refreshActivity(session.sessionId);
	}
});

for (const name of userRequestEvents) {
	session.on(`${name}.requested`, async ({ data }) => {
		if (name === "permission" && data.resolvedByHook) {
			return;
		}
		pendingRequests.add(`${name}:${data.requestId}`);
		await refreshActivity(session.sessionId);
	});
	session.on(`${name}.completed`, async ({ data }) => {
		if (pendingRequests.delete(`${name}:${data.requestId}`)) {
			await refreshActivity(session.sessionId);
		}
	});
}

session.on("session.compaction_start", async () => {
	compacting = true;
	await refreshActivity(session.sessionId);
});

session.on("session.compaction_complete", async () => {
	compacting = false;
	await refreshActivity(session.sessionId);
});

session.on("session.shutdown", async () => {
	try {
		clearCopilotActivityOptions(process.env, (_command, args) => runTmux(tmuxCommand, args));
		clearCopilotSessionPane(session.sessionId, process.env, (_command, args) => runTmux(tmuxCommand, args));
		refreshCopilotWindowActivity(process.env, (_command, args) => runTmux(tmuxCommand, args));
	} catch (error) {
		await reportTmuxWarning(`could not clean up its activity indicator: ${error.message}`);
	}
});

session.on("session.idle", async () => {
	await finishTurn(session.sessionId);
});
