import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
	acknowledgeRekey,
	acknowledgeRosterUpdate,
	claimPairCode,
	fetchMissedMessages,
	syncRoster,
} from "../services/dispatchApi";
import { savePasscode, clearStoredPasscode } from "../utils/passcodeUtils";

const SAMPLE_HASH =
	"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

describe("dispatchApi", () => {
	const originalFetch = globalThis.fetch;

	beforeEach(() => {
		vi.clearAllMocks();
		clearStoredPasscode();
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
		clearStoredPasscode();
	});

	describe("claimPairCode", () => {
		it("rejects incomplete pairing codes locally without dispatching a network request", async () => {
			const fetchMock = vi.fn();
			globalThis.fetch = fetchMock;

			const res = await claimPairCode("123", {
				deviceId: "dev-123",
				deviceName: "Work PC",
			});
			expect(res.ok).toBe(false);
			if (!res.ok) {
				expect(res.status).toBe(400);
			}
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("rejects missing device metadata locally without dispatching a network request", async () => {
			const fetchMock = vi.fn();
			globalThis.fetch = fetchMock;

			const res = await claimPairCode("845-219", {
				deviceId: "   ",
				deviceName: "Work PC",
			});
			expect(res.ok).toBe(false);
			if (!res.ok) {
				expect(res.status).toBe(400);
			}
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("claims a 6-digit code and forwards X-Instance-Passcode when stored", async () => {
			savePasscode("MyInstancePasscode", false);

			const fetchMock = vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				json: async () => ({ channelHash: SAMPLE_HASH.toUpperCase() }),
			} as Response);
			globalThis.fetch = fetchMock;

			const res = await claimPairCode("845-219", {
				deviceId: "dev-123",
				deviceName: "Work PC",
			});
			expect(res).toEqual({
				ok: true,
				channelHash: SAMPLE_HASH,
			});

			expect(fetchMock).toHaveBeenCalledWith("/api/v1/dispatch/pair-claim", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-Instance-Passcode": "MyInstancePasscode",
				},
				body: JSON.stringify({
					code: "845219",
					deviceId: "dev-123",
					deviceName: "Work PC",
				}),
			});
		});

		it("handles 404 expired or locked pairing codes", async () => {
			globalThis.fetch = vi.fn().mockResolvedValue({
				ok: false,
				status: 404,
				json: async () => ({ message: "Pairing code expired." }),
			} as Response);

			const res = await claimPairCode("845219", {
				deviceId: "dev-123",
				deviceName: "Work PC",
			});
			expect(res).toEqual({
				ok: false,
				status: 404,
				message: "Pairing code expired.",
			});
		});

		it("handles 429 rate-limited responses", async () => {
			globalThis.fetch = vi.fn().mockResolvedValue({
				ok: false,
				status: 429,
				json: async () => ({}),
			} as Response);

			const res = await claimPairCode("845219", {
				deviceId: "dev-123",
				deviceName: "Work PC",
			});
			expect(res.ok).toBe(false);
			if (!res.ok) {
				expect(res.status).toBe(429);
				expect(res.message).toMatch(/rate limit/i);
			}
		});
	});

	describe("fetchMissedMessages & acknowledgeRosterUpdate", () => {
		it("queries missed messages for the channel and optional target device", async () => {
			const mockDrop = {
				pin: 4321,
				targetDevice: "Work PC",
				senderDevice: "Android Phone",
				textPreview: "Hello",
				fileCount: 1,
				totalSizeBytes: 1024,
				files: [],
				zipUrl: "/api/v1/drops/4321/zip",
				burnUrl: "/api/v1/drops/4321",
				createdAt: "2026-10-25T12:00:00Z",
				expiresAt: "2026-10-26T12:00:00Z",
			};

			const fetchMock = vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				json: async () => ({ drops: [mockDrop] }),
			} as Response);
			globalThis.fetch = fetchMock;

			const res = await fetchMissedMessages(SAMPLE_HASH, "Work PC");
			expect(res).toEqual({
				ok: true,
				drops: [mockDrop],
			});

			expect(fetchMock).toHaveBeenCalledWith(
				`/api/v1/dispatch/missed-messages?channel=${SAMPLE_HASH}&deviceId=Work+PC`,
				expect.objectContaining({ method: "GET" }),
			);
		});

		it("acknowledges a pending roster update envelope via POST /api/v1/dispatch/roster-ack", async () => {
			const fetchMock = vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
			} as Response);
			globalThis.fetch = fetchMock;

			const ok = await acknowledgeRosterUpdate(
				SAMPLE_HASH.toUpperCase(),
				"Work PC",
				"msg_123",
			);
			expect(ok).toBe(true);
			expect(fetchMock).toHaveBeenCalledWith("/api/v1/dispatch/roster-ack", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					channelHash: SAMPLE_HASH,
					deviceId: "Work PC",
					messageId: "msg_123",
				}),
			});
		});

		it("dispatches encrypted roster envelopes via POST /api/v1/dispatch/roster-sync", async () => {
			const fetchMock = vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
			} as Response);
			globalThis.fetch = fetchMock;

			const ok = await syncRoster(
				SAMPLE_HASH.toUpperCase(),
				[
					{
						targetDeviceId: "dev-1",
						targetDeviceName: "Work PC",
						encryptedPayload: "iv.cipher",
					},
				],
				1000,
			);

			expect(ok).toBe(true);
			expect(fetchMock).toHaveBeenCalledWith(
				"/api/v1/dispatch/roster-sync",
				expect.objectContaining({
					method: "POST",
					headers: {
						"Content-Type": "application/json",
					},
					body: JSON.stringify({
						channelHash: SAMPLE_HASH,
						envelopes: [
							{
								targetDeviceId: "dev-1",
								targetDeviceName: "Work PC",
								encryptedPayload: "iv.cipher",
							},
						],
					}),
				}),
			);
		});

		it("returns false early if envelopes array is empty", async () => {
			const fetchMock = vi.fn();
			globalThis.fetch = fetchMock;

			const ok = await syncRoster(SAMPLE_HASH, []);
			expect(ok).toBe(false);
			expect(fetchMock).not.toHaveBeenCalled();
		});
	});

	describe("acknowledgeRekey", () => {
		it("acknowledges channel migration via POST /api/v1/dispatch/rekey/ack with deviceId and deviceName", async () => {
			const fetchMock = vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
			} as Response);
			globalThis.fetch = fetchMock;

			const ok = await acknowledgeRekey(
				SAMPLE_HASH.toUpperCase(),
				"dev-guid-456",
				"My Laptop",
			);
			expect(ok).toBe(true);
			expect(fetchMock).toHaveBeenCalledWith(
				"/api/v1/dispatch/rekey/ack",
				expect.objectContaining({
					method: "POST",
					headers: {
						"Content-Type": "application/json",
					},
					body: JSON.stringify({
						oldChannelHash: SAMPLE_HASH,
						deviceId: "dev-guid-456",
						deviceName: "My Laptop",
					}),
				}),
			);
		});
	});
});
