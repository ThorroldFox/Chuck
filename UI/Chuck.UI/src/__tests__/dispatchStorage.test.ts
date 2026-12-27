import { describe, it, expect, beforeEach } from "vitest";
import {
	getDefaultDeviceName,
	sanitiseDeviceName,
	saveDispatchSession,
	getStoredDispatchSession,
	isDispatchRemembered,
	getStoredDeviceRoster,
	applyIncomingRosterUpdate,
	clearStoredDispatchSession,
} from "../utils/dispatchStorage";

const SAMPLE_HASH =
	"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

describe("dispatchStorage", () => {
	beforeEach(() => {
		sessionStorage.clear();
		localStorage.clear();
	});

	it("returns a non-empty default device name", () => {
		const name = getDefaultDeviceName();
		expect(name.length).toBeGreaterThan(0);
	});

	it("sanitises device names by removing control characters and clamping length", () => {
		expect(sanitiseDeviceName("  Work\u0000 Laptop\n ")).toBe("Work Laptop");
		expect(sanitiseDeviceName("A".repeat(100)).length).toBe(64);
		expect(sanitiseDeviceName("   ")).toBe(getDefaultDeviceName());
	});

	it("stores session in sessionStorage only when remember is false", () => {
		const saved = saveDispatchSession(SAMPLE_HASH.toUpperCase(), "Work PC", false, "dev-test-1");

		expect(saved).toEqual({
			channelHash: SAMPLE_HASH,
			deviceName: "Work PC",
			deviceId: "dev-test-1",
			remembered: false,
		});
		expect(isDispatchRemembered()).toBe(false);
		expect(localStorage.getItem("chuck_dispatch_session")).toBeNull();
		expect(getStoredDispatchSession()).toEqual({
			channelHash: SAMPLE_HASH,
			deviceName: "Work PC",
			deviceId: "dev-test-1",
			remembered: false,
		});
	});

	it("persists session to localStorage and re-hydrates sessionStorage when remember is true", () => {
		saveDispatchSession(SAMPLE_HASH, "Home Desktop", true, "dev-test-2");
		expect(isDispatchRemembered()).toBe(true);

		// Simulate closing and reopening tab (sessionStorage cleared, localStorage intact)
		sessionStorage.clear();

		const restored = getStoredDispatchSession();
		expect(restored).toEqual({
			channelHash: SAMPLE_HASH,
			deviceName: "Home Desktop",
			deviceId: "dev-test-2",
			remembered: true,
		});
		expect(sessionStorage.getItem("chuck_dispatch_session")).not.toBeNull();
	});

	it("merges and persists CRDT device rosters and clears them on clearStoredDispatchSession", () => {
		saveDispatchSession(SAMPLE_HASH, "Home Desktop", true, "dev-test-2");
		applyIncomingRosterUpdate([
			{
				deviceId: "d1",
				name: "Home Desktop",
				status: "active",
				updatedAt: 100,
			},
			{
				deviceId: "d2",
				name: "Work Browser",
				status: "active",
				updatedAt: 200,
			},
		]);

		expect(getStoredDeviceRoster()).toHaveLength(2);
		expect(localStorage.getItem("chuck_dispatch_roster")).not.toBeNull();

		clearStoredDispatchSession();

		expect(getStoredDispatchSession()).toBeNull();
		expect(getStoredDeviceRoster()).toEqual([]);
		expect(isDispatchRemembered()).toBe(false);
		expect(sessionStorage.getItem("chuck_dispatch_session")).toBeNull();
		expect(localStorage.getItem("chuck_dispatch_session")).toBeNull();
		expect(sessionStorage.getItem("chuck_dispatch_roster")).toBeNull();
		expect(localStorage.getItem("chuck_dispatch_roster")).toBeNull();
	});

	it("throws when attempting to save an invalid channel hash", () => {
		expect(() => saveDispatchSession("not-a-valid-hash", "PC", false)).toThrow(
			/invalid dispatch network channel hash/i,
		);
	});
});
