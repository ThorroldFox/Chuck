import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useDispatchWebSocket } from "../hooks/useDispatchWebSocket";
import { clearStoredPasscode, savePasscode } from "../utils/passcodeUtils";
import {
	clearStoredDispatchSession,
	saveDispatchSession,
} from "../utils/dispatchStorage";
import { encryptRosterPayload } from "../utils/cryptoUtils";

const SAMPLE_HASH =
	"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

class FakeWebSocket {
	static OPEN = 1;
	static CLOSED = 3;
	static instances: FakeWebSocket[] = [];

	url: string;
	readyState = FakeWebSocket.OPEN;
	sentMessages: string[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((event: MessageEvent) => void) | null = null;
	onclose: ((event: CloseEvent) => void) | null = null;
	onerror: (() => void) | null = null;

	constructor(url: string) {
		this.url = url;
		FakeWebSocket.instances.push(this);
	}

	send(data: string) {
		this.sentMessages.push(data);
	}

	close(code = 1000, reason = "") {
		this.readyState = FakeWebSocket.CLOSED;
		this.onclose?.({ code, reason } as CloseEvent);
	}
}

describe("useDispatchWebSocket", () => {
	const originalWebSocket = globalThis.WebSocket;
	const originalFetch = globalThis.fetch;

	beforeEach(() => {
		vi.useFakeTimers();
		FakeWebSocket.instances = [];
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		globalThis.fetch = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => ({ drops: [] }),
		} as Response);
		clearStoredPasscode();
		clearStoredDispatchSession();
	});

	afterEach(() => {
		vi.useRealTimers();
		globalThis.WebSocket = originalWebSocket;
		globalThis.fetch = originalFetch;
		clearStoredPasscode();
		clearStoredDispatchSession();
	});

	it("connects to /ws/v1/dispatch, syncs missed messages on open, and processes events", async () => {
		savePasscode("SecretPass", false);

		const onDropArrived = vi.fn();
		const onDropCaught = vi.fn();
		const onDropCancelled = vi.fn();
		const onMissedMessagesSynced = vi.fn();

		const { result } = renderHook(() =>
			useDispatchWebSocket({
				channelHash: SAMPLE_HASH,
				deviceName: "Work PC",
				enabled: true,
				onDropArrived,
				onDropCaught,
				onDropCancelled,
				onMissedMessagesSynced,
			}),
		);

		expect(FakeWebSocket.instances.length).toBe(1);
		const socket = FakeWebSocket.instances[0];
		expect(socket.url).toContain(`/ws/v1/dispatch?channel=${SAMPLE_HASH}`);
		expect(socket.url).toContain("deviceId=Work+PC");
		expect(socket.url).toContain("deviceName=Work+PC");
		expect(socket.url).toContain("passcode=SecretPass");

		await act(async () => {
			socket.onopen?.();
		});

		expect(result.current.isConnected).toBe(true);
		expect(onMissedMessagesSynced).toHaveBeenCalledWith([]);

		act(() => {
			socket.onmessage?.({
				data: JSON.stringify({
					type: "devices_list",
					deviceDetails: [
						{
							deviceId: "dev-android-1",
							deviceName: "Android Phone",
							platform: "android",
							publicKey: "pub-android",
						},
						{
							deviceId: "dev-work-pc",
							deviceName: "Work PC",
							platform: "browser",
						},
					],
				}),
			} as MessageEvent);
		});

		expect(result.current.connectedDevices).toEqual([
			"Android Phone",
			"Work PC",
		]);
		expect(result.current.targetableDevices).toEqual(["Android Phone"]);

		const sampleDrop = {
			pin: 9876,
			targetDevice: "Work PC",
			senderDevice: "Android Phone",
			textPreview: "Report",
			fileCount: 1,
			totalSizeBytes: 512,
			files: [],
			zipUrl: "/api/v1/drops/9876/zip",
			burnUrl: "/api/v1/drops/9876",
			createdAt: "2026-10-25T10:00:00Z",
			expiresAt: "2026-10-26T10:00:00Z",
		};

		act(() => {
			socket.onmessage?.({
				data: JSON.stringify({ type: "drop_arrived", drop: sampleDrop }),
			} as MessageEvent);
			socket.onmessage?.({
				data: JSON.stringify({
					type: "drop_caught",
					pin: 9876,
					targetDevice: "Work PC",
				}),
			} as MessageEvent);
			socket.onmessage?.({
				data: JSON.stringify({
					type: "drop_cancelled",
					pin: 9876,
					targetDevice: "Work PC",
				}),
			} as MessageEvent);
		});

		expect(onDropArrived).toHaveBeenCalledWith(sampleDrop);
		expect(onDropCaught).toHaveBeenCalledWith(9876, "Work PC");
		expect(onDropCancelled).toHaveBeenCalledWith(9876, "Work PC");
	});

	it("invokes onChannelRekeyed and stops reconnecting when closed with code 1008", async () => {
		const onChannelRekeyed = vi.fn();

		const { result } = renderHook(() =>
			useDispatchWebSocket({
				channelHash: SAMPLE_HASH,
				deviceName: "Work PC",
				enabled: true,
				onChannelRekeyed,
			}),
		);

		const socket = FakeWebSocket.instances[0];
		act(() => {
			socket.onopen?.();
		});
		expect(result.current.isConnected).toBe(true);

		act(() => {
			socket.close(1008, "Channel rekeyed");
		});

		expect(result.current.isConnected).toBe(false);
		expect(onChannelRekeyed).toHaveBeenCalledTimes(1);

		// Advance timers to verify no reconnect attempt is scheduled
		act(() => {
			vi.advanceTimersByTime(60000);
		});
		expect(FakeWebSocket.instances.length).toBe(1);
	});

	it("schedules exponential backoff reconnection on unexpected socket drop", () => {
		renderHook(() =>
			useDispatchWebSocket({
				channelHash: SAMPLE_HASH,
				deviceName: "Work PC",
				enabled: true,
			}),
		);

		expect(FakeWebSocket.instances.length).toBe(1);

		act(() => {
			FakeWebSocket.instances[0].close(1006, "Abnormal closure");
		});

		// First backoff is 1000ms
		act(() => {
			vi.advanceTimersByTime(999);
		});
		expect(FakeWebSocket.instances.length).toBe(1);

		act(() => {
			vi.advanceTimersByTime(1);
		});
		expect(FakeWebSocket.instances.length).toBe(2);
	});

	it("invokes onDeviceRevoked without firing onChannelRekeyed when closed with code 1008", () => {
		const onDeviceRevoked = vi.fn();
		const onChannelRekeyed = vi.fn();

		renderHook(() =>
			useDispatchWebSocket({
				channelHash: SAMPLE_HASH,
				deviceName: "Work PC",
				enabled: true,
				onDeviceRevoked,
				onChannelRekeyed,
			}),
		);

		const socket = FakeWebSocket.instances[0];
		act(() => {
			socket.onopen?.();
			socket.close(1008, "Device revoked");
		});

		expect(onDeviceRevoked).toHaveBeenCalledTimes(1);
		expect(onChannelRekeyed).not.toHaveBeenCalled();
	});

	it("does not revoke the active browser when an incoming roster has a revoked entry with the same name but a different deviceId", async () => {
		vi.useRealTimers();
		saveDispatchSession(SAMPLE_HASH, "Chrome on Windows", false, "dev-browser-new");

		const onDeviceRevoked = vi.fn();
		const encryptedRoster = await encryptRosterPayload(
			[
				{
					deviceId: "dev-browser-old",
					name: "Chrome on Windows",
					status: "revoked",
					updatedAt: Date.now() - 1000,
					platform: "browser",
				},
				{
					deviceId: "dev-browser-new",
					name: "Chrome on Windows",
					status: "active",
					updatedAt: Date.now(),
					platform: "browser",
				},
				{
					deviceId: "dev-windows-1",
					name: "Desktop PC",
					status: "active",
					updatedAt: Date.now(),
					platform: "windows",
				},
			],
			SAMPLE_HASH,
		);

		const { result } = renderHook(() =>
			useDispatchWebSocket({
				channelHash: SAMPLE_HASH,
				deviceName: "Chrome on Windows",
				enabled: true,
				onDeviceRevoked,
			}),
		);

		const socket = FakeWebSocket.instances[0];
		await act(async () => {
			socket.onopen?.();
			socket.onmessage?.({
				data: JSON.stringify({
					type: "roster_update",
					rosterUpdate: {
						messageId: "msg_1",
						targetDeviceId: "dev-browser-new",
						targetDeviceName: "Chrome on Windows",
						encryptedPayload: encryptedRoster,
						updatedAtUtc: new Date().toISOString(),
					},
				}),
			} as MessageEvent);
			await new Promise((resolve) => setTimeout(resolve, 25));
		});

		expect(onDeviceRevoked).not.toHaveBeenCalled();
		expect(result.current.targetableDevices).toEqual(["Desktop PC"]);
	});
});
