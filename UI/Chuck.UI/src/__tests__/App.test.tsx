import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, act } from "@testing-library/react";
import App from "../App";
import {
	saveDispatchSession,
	getStoredDispatchSession,
	clearStoredDispatchSession,
} from "../utils/dispatchStorage";

const SAMPLE_HASH =
	"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

class FakeWebSocket {
	static OPEN = 1;
	static CLOSED = 3;
	static instances: FakeWebSocket[] = [];

	url: string;
	readyState = FakeWebSocket.OPEN;
	onopen: (() => void) | null = null;
	onmessage: ((event: MessageEvent) => void) | null = null;
	onclose: ((event: CloseEvent) => void) | null = null;
	onerror: (() => void) | null = null;

	constructor(url: string) {
		this.url = url;
		FakeWebSocket.instances.push(this);
	}

	send() {}

	close(code = 1000, reason = "") {
		this.readyState = FakeWebSocket.CLOSED;
		this.onclose?.({ code, reason } as CloseEvent);
	}
}

const mockConfigResponse = (status: number, body: unknown = {}) =>
	vi.fn().mockResolvedValue({
		ok: status >= 200 && status < 300,
		status,
		json: async () => body,
	} as Response);

describe("App network policy and instance configuration handling", () => {
	const originalFetch = globalThis.fetch;
	const originalWebSocket = globalThis.WebSocket;

	beforeEach(() => {
		vi.clearAllMocks();
		FakeWebSocket.instances = [];
		clearStoredDispatchSession();
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
		globalThis.WebSocket = originalWebSocket;
		clearStoredDispatchSession();
	});

	it("shows the Access Restricted card when /api/v1/config responds with HTTP 403", async () => {
		globalThis.fetch = mockConfigResponse(403, {
			code: "network_restricted",
		});

		render(<App />);

		expect(await screen.findByText("Access Restricted")).toBeInTheDocument();
		// The transfer hub must not render behind the restriction screen
		expect(screen.queryByRole("tab", { name: /drop/i })).not.toBeInTheDocument();
		// 403 is a policy decision, not an outage
		expect(screen.queryByText(/chuck is offline/i)).not.toBeInTheDocument();
	});

	it("re-checks the instance when Try Again is clicked and recovers once the network is permitted", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce({
				ok: false,
				status: 403,
				json: async () => ({ code: "network_restricted" }),
			} as Response)
			.mockResolvedValue({
				ok: true,
				status: 200,
				json: async () => ({
					isPasscodeProtected: false,
					maxPayloadSizeBytes: 524288000,
				}),
			} as Response);
		globalThis.fetch = fetchMock;

		render(<App />);
		await screen.findByText("Access Restricted");

		fireEvent.click(screen.getByRole("button", { name: /try again/i }));

		await waitFor(() => {
			expect(screen.queryByText("Access Restricted")).not.toBeInTheDocument();
			expect(screen.getByRole("tab", { name: /drop/i })).toBeInTheDocument();
		});
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("renders the transfer hub when /api/v1/config succeeds", async () => {
		globalThis.fetch = mockConfigResponse(200, {
			isPasscodeProtected: false,
			maxPayloadSizeBytes: 1073741824,
		});

		render(<App />);

		expect(
			await screen.findByRole("tab", { name: /drop/i }),
		).toBeInTheDocument();
		expect(screen.queryByText("Access Restricted")).not.toBeInTheDocument();
	});

	it("displays a non-intrusive arrival toast when a targeted drop arrives over WebSocket", async () => {
		saveDispatchSession(SAMPLE_HASH, "Work PC", false);
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
			if (url.includes("/api/v1/dispatch/missed-messages")) {
				return {
					ok: true,
					status: 200,
					json: async () => ({ drops: [] }),
				} as Response;
			}
			return {
				ok: true,
				status: 200,
				json: async () => ({
					isPasscodeProtected: false,
					maxPayloadSizeBytes: 524288000,
					capabilities: ["dispatch"],
				}),
			} as Response;
		});

		render(<App />);

		expect(
			await screen.findByRole("tab", { name: /drop/i }),
		).toBeInTheDocument();

		await waitFor(() => {
			expect(FakeWebSocket.instances.length).toBe(1);
		});

		const socket = FakeWebSocket.instances[0];
		act(() => {
			socket.onopen?.();
			socket.onmessage?.({
				data: JSON.stringify({
					type: "drop_arrived",
					targetDevice: "Work PC",
					drop: {
						pin: 4321,
						targetDevice: "Work PC",
						senderDevice: "Android Phone",
						textPreview: "Report",
						fileCount: 1,
						totalSizeBytes: 1024,
						files: [],
						zipUrl: "/api/v1/drops/4321/zip",
						burnUrl: "/api/v1/drops/4321",
						createdAt: "2026-10-26T10:00:00Z",
						expiresAt: "2026-10-27T10:00:00Z",
					},
				}),
			} as MessageEvent);
		});

		expect(
			await screen.findByText(
				'Incoming Drop from "Android Phone" — Added to Catch Queue',
			),
		).toBeInTheDocument();
	});

	it("prompts for confirmation when clicking Leave Dispatch Network and unlinks upon confirmation", async () => {
		saveDispatchSession(SAMPLE_HASH, "Work PC", false);
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
			if (url.includes("/api/v1/dispatch/missed-messages")) {
				return {
					ok: true,
					status: 200,
					json: async () => ({ drops: [] }),
				} as Response;
			}
			if (url.includes("/api/v1/dispatch/roster-sync")) {
				return {
					ok: true,
					status: 200,
					json: async () => ({ message: "Roster synchronised." }),
				} as Response;
			}
			return {
				ok: true,
				status: 200,
				json: async () => ({
					isPasscodeProtected: false,
					maxPayloadSizeBytes: 524288000,
					capabilities: ["dispatch"],
				}),
			} as Response;
		});

		render(<App />);

		const leaveIconButton = await screen.findByRole("button", {
			name: /leave dispatch network/i,
		});
		fireEvent.click(leaveIconButton);

		expect(await screen.findByText("Leave Dispatch Network?")).toBeInTheDocument();
		expect(screen.getByText("Work PC")).toBeInTheDocument();

		const confirmBtn = screen.getByRole("button", { name: "Leave Network" });
		fireEvent.click(confirmBtn);

		await waitFor(() => {
			expect(screen.queryByText(/Paired • Work PC/i)).not.toBeInTheDocument();
		});
	});

	it.each([
		{ label: "empty capabilities array", configBody: { isPasscodeProtected: false, maxPayloadSizeBytes: 524288000, capabilities: [] } },
		{ label: "omitted capabilities field", configBody: { isPasscodeProtected: false, maxPayloadSizeBytes: 524288000 } },
	])(
		"suppresses Dispatch UI and background traffic without wiping stored session when server returns $label",
		async ({ configBody }) => {
			saveDispatchSession(SAMPLE_HASH, "Work PC", false);
			globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
			const fetchMock = vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				json: async () => configBody,
			} as Response);
			globalThis.fetch = fetchMock;

			render(<App />);

			expect(
				await screen.findByRole("tab", { name: /drop/i }),
			).toBeInTheDocument();

			// Zero WebSocket connections and zero missed-messages calls
			expect(FakeWebSocket.instances).toHaveLength(0);
			const requestedUrls = fetchMock.mock.calls.map(([url]) => String(url));
			expect(requestedUrls).toEqual(["/api/v1/config"]);
			expect(
				requestedUrls.some((url) => url.includes("/api/v1/dispatch/missed-messages")),
			).toBe(false);

			// Clean default document title and suppressed paired UI across top bar & TransferHub
			expect(document.title).toBe("Chuck — The Ephemeral Transfer Hub");
			expect(screen.queryByText(/Paired • Work PC/i)).not.toBeInTheDocument();
			expect(
				screen.queryByRole("button", { name: /leave dispatch network/i }),
			).not.toBeInTheDocument();
			expect(screen.queryByText("Send to:")).not.toBeInTheDocument();
			expect(
				screen.queryByText("Leave Dispatch Network?"),
			).not.toBeInTheDocument();

			// Drawer hides Dispatch Network controls cleanly on Community instances (zero paywalled buttons)
			fireEvent.click(
				screen.getByRole("button", { name: /open navigation menu/i }),
			);
			expect(screen.queryByText(/Active device:/i)).not.toBeInTheDocument();
			expect(
				screen.queryByText("Join Dispatch Network"),
			).not.toBeInTheDocument();

			// Stored session remains intact in browser storage
			const stored = getStoredDispatchSession();
			expect(stored).not.toBeNull();
			expect(stored?.deviceName).toBe("Work PC");
		},
	);

	it.each([
		{
			label: "server unreachable",
			setupFetch: () => vi.fn().mockRejectedValue(new Error("Network down")),
			expectedText: /chuck is offline/i,
		},
		{
			label: "HTTP 403 network restricted",
			setupFetch: () => mockConfigResponse(403, { code: "network_restricted" }),
			expectedText: /access restricted/i,
		},
		{
			label: "HTTP 429 rate limited",
			setupFetch: () => mockConfigResponse(429, {}),
			expectedText: "Too Many Requests",
		},
	])(
		"hides Join Dispatch Network in NavigationDrawer when $label",
		async ({ setupFetch, expectedText }) => {
			globalThis.fetch = setupFetch();

			render(<App />);

			expect(await screen.findByText(expectedText)).toBeInTheDocument();

			fireEvent.click(
				screen.getByRole("button", { name: /open navigation menu/i }),
			);
			expect(await screen.findByText("How It Works")).toBeInTheDocument();
			expect(
				screen.queryByText("Join Dispatch Network"),
			).not.toBeInTheDocument();
		},
	);
});
