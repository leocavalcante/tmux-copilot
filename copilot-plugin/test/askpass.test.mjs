import test from "node:test";
import assert from "node:assert/strict";
import { hasPendingAskpass } from "../src/askpass.mjs";

const runtime = "/Users/me/.copilot/pkg/darwin-arm64/1.0.129/prebuilds/darwin-arm64/copilot-runtime";

test("detects an askpass helper spawned below the Copilot process", () => {
	const ps = [
		"  100     1 copilot --yolo",
		"  200   100 sudo -A python3 script.py",
		`  300   200 ${runtime} Password:`,
	].join("\n");
	assert.equal(hasPendingAskpass(ps, 100), true);
});

test("ignores runtime helpers outside the session or started directly by Copilot", () => {
	const ps = [
		"  100     1 copilot --yolo",
		`  150   100 ${runtime} --serve`,
		"  200   100 sudo -A python3 script.py",
		"  400     1 sudo -A other",
		`  500   400 ${runtime} Password:`,
	].join("\n");
	assert.equal(hasPendingAskpass(ps, 100), false);
});
