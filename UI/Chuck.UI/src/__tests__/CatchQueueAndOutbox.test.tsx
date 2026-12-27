import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
	CatchQueueSection,
	type CatchQueueItem,
} from "../components/CatchQueueSection";
import {
	InFlightDropsSection,
	type InFlightDropItem,
} from "../components/InFlightDropsSection";
import { TransferHub } from "../components/TransferHub";

const SAMPLE_HASH =
	"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

describe("CatchQueueSection & InFlightDropsSection", () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it("renders incoming Catch Queue drops, transitions to downloaded state, and burns on click", async () => {
		const onInspectDrop = vi.fn();
		const onMarkDownloaded = vi.fn();
		const onBurned = vi.fn();
		const onDismissCancelled = vi.fn();

		vi.spyOn(globalThis, "fetch").mockResolvedValue(
			new Response(JSON.stringify({ message: "Burnt" }), { status: 200 }),
		);

		const futureExpiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

		const items: CatchQueueItem[] = [
			{
				status: "downloaded",
				drop: {
					pin: 4321,
					targetDeviceId: "dev-work-browser",
					targetDevice: "Work Browser",
					senderDevice: "Home PC",
					textPreview: "Secret deployment snippet",
					fileCount: 1,
					totalSizeBytes: 2048,
					files: [
						{
							id: "f1",
							originalName: "notes.txt",
							sizeBytes: 2048,
							contentType: "text/plain",
							downloadUrl: "/api/v1/drops/4321/files/f1",
							burnUrl: "/api/v1/drops/4321/files/f1",
						},
					],
					zipUrl: "/api/v1/drops/4321/zip",
					burnUrl: "/api/v1/drops/4321",
					createdAt: "2026-10-26T12:00:00Z",
					expiresAt: futureExpiresAt,
				},
			},
			{
				status: "cancelled",
				drop: {
					pin: 9999,
					targetDeviceId: "dev-work-browser",
					targetDevice: "Work Browser",
					senderDevice: "Home PC",
					textPreview: "",
					fileCount: 1,
					totalSizeBytes: 1024,
					files: [],
					zipUrl: "/api/v1/drops/9999/zip",
					burnUrl: "/api/v1/drops/9999",
					createdAt: "2026-10-26T12:00:00Z",
					expiresAt: futureExpiresAt,
				},
			},
		];

		render(
			<CatchQueueSection
				items={items}
				onInspectDrop={onInspectDrop}
				onMarkDownloaded={onMarkDownloaded}
				onBurned={onBurned}
				onDismissCancelled={onDismissCancelled}
			/>,
		);

		expect(screen.getByText("From Home PC")).toBeInTheDocument();
		expect(screen.getByText("#4321")).toBeInTheDocument();
		expect(screen.getByText(/Expires in/i)).toBeInTheDocument();
		expect(screen.getByText("Secret deployment snippet")).toBeInTheDocument();
		expect(
			screen.getByText(/was cancelled and burnt by the sender/i),
		).toBeInTheDocument();

		const burnButton = screen.getByRole("button", { name: /burn now/i });
		fireEvent.click(burnButton);

		await waitFor(() => {
			expect(onBurned).toHaveBeenCalledWith(4321);
		});
	});

	it("renders Until Caught badge for non-expiring drops and expired alert when countdown reaches zero", () => {
		const onInspectDrop = vi.fn();
		const onMarkDownloaded = vi.fn();
		const onBurned = vi.fn();
		const onDismissCancelled = vi.fn();

		const pastExpiresAt = new Date(Date.now() - 5000).toISOString();

		const items: CatchQueueItem[] = [
			{
				status: "active",
				drop: {
					pin: 1111,
					targetDeviceId: "dev-work-browser",
					targetDevice: "Work Browser",
					senderDevice: "Home PC",
					textPreview: "Infinite drop",
					fileCount: 0,
					totalSizeBytes: 0,
					files: [],
					zipUrl: "/api/v1/drops/1111/zip",
					burnUrl: "/api/v1/drops/1111",
					createdAt: "2026-10-26T12:00:00Z",
					expiresAt: null,
				},
			},
			{
				status: "active",
				drop: {
					pin: 2222,
					targetDeviceId: "dev-work-browser",
					targetDevice: "Work Browser",
					senderDevice: "Home PC",
					textPreview: "Expired drop",
					fileCount: 0,
					totalSizeBytes: 0,
					files: [],
					zipUrl: "/api/v1/drops/2222/zip",
					burnUrl: "/api/v1/drops/2222",
					createdAt: "2026-10-26T12:00:00Z",
					expiresAt: pastExpiresAt,
				},
			},
		];

		render(
			<CatchQueueSection
				items={items}
				onInspectDrop={onInspectDrop}
				onMarkDownloaded={onMarkDownloaded}
				onBurned={onBurned}
				onDismissCancelled={onDismissCancelled}
			/>,
		);

		expect(screen.getByText("Until Caught")).toBeInTheDocument();
		expect(
			screen.getByText(/expired and was automatically purged from the server/i),
		).toBeInTheDocument();
	});

	it("renders InFlightDropsSection waiting and caught states and cancels drop with token", async () => {
		const onCancelled = vi.fn();
		const onDismissCaught = vi.fn();

		const fetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValue(
				new Response(JSON.stringify({ message: "Cancelled" }), { status: 200 }),
			);

		const items: InFlightDropItem[] = [
			{
				pin: 1234,
				targetDevice: "Home PC",
				burnToken: "tok_secret_123",
				summaryLabel: "2 files",
				status: "waiting",
			},
			{
				pin: 5678,
				targetDevice: "Android Phone",
				burnToken: "tok_secret_456",
				summaryLabel: "text snippet",
				status: "caught",
			},
		];

		render(
			<InFlightDropsSection
				items={items}
				onCancelled={onCancelled}
				onDismissCaught={onDismissCaught}
			/>,
		);

		expect(screen.getByText("To Home PC")).toBeInTheDocument();
		expect(screen.getByText(/Caught by Android Phone!/i)).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: /cancel drop/i }));

		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"/api/v1/drops/1234?token=tok_secret_123",
				expect.objectContaining({ method: "DELETE" }),
			);
			expect(onCancelled).toHaveBeenCalledWith(1234);
		});
	});

	it("renders Target Device Picker and RETRIEVE (N) badge in TransferHub when paired", () => {
		const catchQueue: CatchQueueItem[] = [
			{
				status: "active",
				drop: {
					pin: 7777,
					targetDeviceId: "dev-work-browser",
					targetDevice: "Work Browser",
					senderDevice: "Home PC",
					textPreview: "Hello",
					fileCount: 0,
					totalSizeBytes: 0,
					files: [],
					zipUrl: "/api/v1/drops/7777/zip",
					burnUrl: "/api/v1/drops/7777",
					createdAt: "2026-10-26T12:00:00Z",
					expiresAt: null,
				},
			},
		];

		render(
			<TransferHub
				dispatchSession={{
					channelHash: SAMPLE_HASH,
					deviceName: "Work Browser",
					deviceId: "dev-work-browser",
					remembered: false,
				}}
				targetableDevices={["Home PC", "Pixel Phone"]}
				catchQueue={catchQueue}
			/>,
		);

		expect(screen.getByRole("tab", { name: /RETRIEVE \(1\)/i })).toBeInTheDocument();
		expect(screen.getByText("Send to:")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Anyone with PIN" })).toBeInTheDocument();

		const homePcChip = screen.getByRole("button", { name: "Home PC" });
		fireEvent.click(homePcChip);

		expect(
			screen.getByRole("button", { name: /Dispatch to Home PC/i }),
		).toBeInTheDocument();
	});

	it("renders multiline text preview with line count and triggers inspect without marking downloaded", async () => {
		const onInspectDrop = vi.fn();
		const onMarkDownloaded = vi.fn();
		const onBurned = vi.fn();
		const onDismissCancelled = vi.fn();

		const items: CatchQueueItem[] = [
			{
				status: "active",
				drop: {
					pin: 5555,
					targetDeviceId: "dev-work-browser",
					targetDevice: "Work Browser",
					senderDevice: "Home PC",
					textPreview: "Line 1\nLine 2\nLine 3\nLine 4",
					fileCount: 0,
					totalSizeBytes: 0,
					files: [],
					zipUrl: "/api/v1/drops/5555/zip",
					burnUrl: "/api/v1/drops/5555",
					createdAt: "2026-10-26T12:00:00Z",
					expiresAt: null,
				},
			},
		];

		render(
			<CatchQueueSection
				items={items}
				onInspectDrop={onInspectDrop}
				onMarkDownloaded={onMarkDownloaded}
				onBurned={onBurned}
				onDismissCancelled={onDismissCancelled}
			/>,
		);

		expect(screen.getByText("4 lines")).toBeInTheDocument();
		expect(screen.getByText(/Line 1/i)).toBeInTheDocument();

		const viewBtn = screen.getByRole("button", { name: /view/i });
		fireEvent.click(viewBtn);

		expect(onInspectDrop).toHaveBeenCalledWith("5555");
		expect(onMarkDownloaded).not.toHaveBeenCalled();
	});

	it("renders single file name and triggers inspect without marking downloaded", async () => {
		const onInspectDrop = vi.fn();
		const onMarkDownloaded = vi.fn();
		const onBurned = vi.fn();
		const onDismissCancelled = vi.fn();

		const items: CatchQueueItem[] = [
			{
				status: "active",
				drop: {
					pin: 6666,
					targetDeviceId: "dev-work-browser",
					targetDevice: "Work Browser",
					senderDevice: "Home PC",
					textPreview: "",
					fileCount: 1,
					totalSizeBytes: 4096,
					files: [
						{
							id: "f1",
							originalName: "screenshot.png",
							sizeBytes: 4096,
							contentType: "image/png",
							downloadUrl: "/api/v1/drops/6666/files/f1",
							burnUrl: "/api/v1/drops/6666/files/f1",
						},
					],
					zipUrl: "/api/v1/drops/6666/zip",
					burnUrl: "/api/v1/drops/6666",
					createdAt: "2026-10-26T12:00:00Z",
					expiresAt: null,
				},
			},
		];

		render(
			<CatchQueueSection
				items={items}
				onInspectDrop={onInspectDrop}
				onMarkDownloaded={onMarkDownloaded}
				onBurned={onBurned}
				onDismissCancelled={onDismissCancelled}
			/>,
		);

		expect(screen.getByText(/screenshot\.png • 4 KB/i)).toBeInTheDocument();

		const viewBtn = screen.getByRole("button", { name: /view/i });
		fireEvent.click(viewBtn);

		expect(onInspectDrop).toHaveBeenCalledWith("6666");
		expect(onMarkDownloaded).not.toHaveBeenCalled();
	});
});
