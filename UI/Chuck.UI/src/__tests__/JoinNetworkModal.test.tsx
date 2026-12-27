import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { JoinNetworkModal } from "../components/JoinNetworkModal";
import { clearStoredDispatchSession } from "../utils/dispatchStorage";

const SAMPLE_HASH =
	"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

describe("JoinNetworkModal", () => {
	const originalFetch = globalThis.fetch;

	beforeEach(() => {
		vi.clearAllMocks();
		clearStoredDispatchSession();
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
		clearStoredDispatchSession();
	});

	it("renders pairing code input, device name input, and persistence warning when checked", async () => {
		const user = userEvent.setup();
		render(
			<JoinNetworkModal
				open={true}
				onClose={vi.fn()}
				onJoined={vi.fn()}
			/>,
		);

		expect(screen.getByText("Join Dispatch Network")).toBeInTheDocument();
		expect(screen.getByLabelText(/6-digit pairing code/i)).toBeInTheDocument();
		expect(screen.getByLabelText(/device name/i)).toBeInTheDocument();
		expect(screen.queryByText(/security warning:/i)).not.toBeInTheDocument();

		const rememberCheckbox = screen.getByRole("checkbox", {
			name: /stay paired on this device/i,
		});
		await user.click(rememberCheckbox);

		expect(screen.getByText(/security warning:/i)).toBeInTheDocument();
		expect(
			screen.getByText(/do not enable persistent pairing on public/i),
		).toBeInTheDocument();
	});

	it("formats typed digits, claims pairing code, and invokes onJoined", async () => {
		const user = userEvent.setup();
		const onClose = vi.fn();
		const onJoined = vi.fn();

		globalThis.fetch = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => ({ channelHash: SAMPLE_HASH }),
		} as Response);

		render(
			<JoinNetworkModal
				open={true}
				onClose={onClose}
				onJoined={onJoined}
			/>,
		);

		const codeInput = screen.getByLabelText(/6-digit pairing code/i);
		const deviceInput = screen.getByLabelText(/device name/i);

		await user.clear(deviceInput);
		await user.type(deviceInput, "Work Laptop");
		await user.type(codeInput, "845219");

		expect(codeInput).toHaveValue("845-219");

		const joinBtn = screen.getByRole("button", { name: /join network/i });
		expect(joinBtn).not.toBeDisabled();
		await user.click(joinBtn);

		await waitFor(() => {
			expect(onJoined).toHaveBeenCalledWith(
				expect.objectContaining({
					channelHash: SAMPLE_HASH,
					deviceName: "Work Laptop",
					remembered: false,
				}),
			);
			expect(onClose).toHaveBeenCalled();
		});
	});

	it("displays error alert when pairing code is invalid or expired (404)", async () => {
		const user = userEvent.setup();
		globalThis.fetch = vi.fn().mockResolvedValue({
			ok: false,
			status: 404,
			json: async () => ({ message: "Pairing code expired or invalid." }),
		} as Response);

		render(
			<JoinNetworkModal
				open={true}
				onClose={vi.fn()}
				onJoined={vi.fn()}
			/>,
		);

		await user.type(screen.getByLabelText(/6-digit pairing code/i), "999999");
		await user.click(screen.getByRole("button", { name: /join network/i }));

		expect(
			await screen.findByText("Pairing code expired or invalid."),
		).toBeInTheDocument();
	});

	it("renders a brief loading state without flashing upgrade copy while instance config is loading", () => {
		render(
			<JoinNetworkModal
				open={true}
				onClose={vi.fn()}
				onJoined={vi.fn()}
				isConfigLoaded={false}
				isDispatchSupported={false}
			/>,
		);

		expect(
			screen.getByText(/checking server capabilities/i),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("link", { name: /learn about chuck pro/i }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByLabelText(/6-digit pairing code/i),
		).not.toBeInTheDocument();
	});

	it("displays Chuck Pro guidance link and hides pairing controls when dispatch capability is not supported", () => {
		render(
			<JoinNetworkModal
				open={true}
				onClose={vi.fn()}
				onJoined={vi.fn()}
				isConfigLoaded={true}
				isDispatchSupported={false}
			/>,
		);

		expect(
			screen.getByText(/is not enabled on this chuck server/i),
		).toBeInTheDocument();
		const learnMoreLink = screen.getByRole("link", {
			name: /learn about chuck pro/i,
		});
		expect(learnMoreLink).toHaveAttribute(
			"href",
			"https://chuck.thorroldfox.com",
		);
		expect(learnMoreLink).toHaveAttribute("target", "_blank");
		expect(learnMoreLink).toHaveAttribute("rel", "noopener noreferrer");

		expect(
			screen.queryByLabelText(/6-digit pairing code/i),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: /join network/i }),
		).not.toBeInTheDocument();
	});

	it("still pairs cleanly when crypto.subtle is unavailable on a non-HTTPS origin", async () => {
		const user = userEvent.setup();
		const onClose = vi.fn();
		const onJoined = vi.fn();
		const subtleDescriptor = Object.getOwnPropertyDescriptor(
			globalThis.crypto,
			"subtle",
		);
		const subtleProtoDescriptor = Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(globalThis.crypto),
			"subtle",
		);

		Object.defineProperty(globalThis.crypto, "subtle", {
			value: undefined,
			configurable: true,
		});

		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => ({ channelHash: SAMPLE_HASH }),
		} as Response);
		globalThis.fetch = fetchMock;

		try {
			render(
				<JoinNetworkModal
					open={true}
					onClose={onClose}
					onJoined={onJoined}
				/>,
			);

			const codeInput = screen.getByLabelText(/6-digit pairing code/i);
			const deviceInput = screen.getByLabelText(/device name/i);

			await user.clear(deviceInput);
			await user.type(deviceInput, "LAN Browser");
			await user.type(codeInput, "123456");
			await user.click(screen.getByRole("button", { name: /join network/i }));

			await waitFor(() => {
				expect(onJoined).toHaveBeenCalledWith(
					expect.objectContaining({
						channelHash: SAMPLE_HASH,
						deviceName: "LAN Browser",
						remembered: false,
					}),
				);
				expect(onClose).toHaveBeenCalled();
			});

			const [, requestInit] = fetchMock.mock.calls[0] as [string, RequestInit];
			const body = JSON.parse(String(requestInit.body)) as Record<string, unknown>;
			expect(body.code).toBe("123456");
			expect(body.deviceName).toBe("LAN Browser");
			expect(body.devicePublicKey).toBeUndefined();
		} finally {
			if (subtleDescriptor) {
				Object.defineProperty(globalThis.crypto, "subtle", subtleDescriptor);
			} else if (subtleProtoDescriptor) {
				delete (globalThis.crypto as unknown as Record<string, unknown>).subtle;
			}
		}
	});
});
