import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NavigationDrawer } from "../components/NavigationDrawer";

describe("NavigationDrawer", () => {
	it("renders brand elements and version info when open", () => {
		const onClose = vi.fn();
		render(<NavigationDrawer open={true} onClose={onClose} />);

		expect(screen.getByText("CHUCK")).toBeInTheDocument();
		expect(screen.getByText(/the ephemeral transfer hub/i)).toBeInTheDocument();
		expect(
			screen.getByText("Chuck v2.0.0 • Dispatch Courier"),
		).toBeInTheDocument();
		expect(screen.getByText("How It Works")).toBeInTheDocument();
		expect(screen.getByText("About Chuck")).toBeInTheDocument();
		expect(screen.getByText("Privacy & Security")).toBeInTheDocument();

		const docsLink = screen.getByRole("link", { name: /documentation/i });
		expect(docsLink).toHaveAttribute(
			"href",
			"https://docs.thorroldfox.com/chuck",
		);
		expect(docsLink).toHaveAttribute("target", "_blank");
		expect(docsLink).toHaveAttribute("rel", "noopener noreferrer");
	});

	it("opens the 'How It Works' modal and displays Dispatch Network details when dispatch is supported", async () => {
		const user = userEvent.setup();
		const onClose = vi.fn();
		render(
			<NavigationDrawer
				open={true}
				onClose={onClose}
				isDispatchSupported={true}
			/>,
		);

		const helpButton = screen.getByRole("button", { name: /how it works/i });
		await user.click(helpButton);

		expect(onClose).toHaveBeenCalled();
		expect(
			screen.getByText(/2\. share pin, scan qr, or dispatch/i),
		).toBeInTheDocument();
		expect(
			screen.getByText(/on chuck pro servers, you can also link your dispatch network/i),
		).toBeInTheDocument();
		expect(
			screen.getByText(/dispatch network \(chuck pro\):/i),
		).toBeInTheDocument();
		expect(
			screen.getByText(/push targeted drops straight into a recipient/i),
		).toBeInTheDocument();
	});

	it("opens the 'About Chuck' modal and calls onClose when clicked", async () => {
		const user = userEvent.setup();
		const onClose = vi.fn();
		render(
			<NavigationDrawer
				open={true}
				onClose={onClose}
				isDispatchSupported={true}
			/>,
		);

		const aboutButton = screen.getByRole("button", { name: /about chuck/i });
		await user.click(aboutButton);

		expect(onClose).toHaveBeenCalled();
		expect(screen.getByText(/lightning-fast, zero-database/i)).toBeInTheDocument();
		expect(
			screen.getByText("The Dispatch Network (Chuck Pro)"),
		).toBeInTheDocument();
		expect(
			screen.getByText(/offline queuing and pre-retrieval cancellation/i),
		).toBeInTheDocument();

		// Close modal using Dialog's close button
		const closeDialogBtn = screen.getAllByRole("button", { name: /^close$/i })[0];
		await user.click(closeDialogBtn);

		// Wait for MUI Dialog exit transition to unmount the dialog
		await waitFor(() => {
			expect(screen.queryByText(/lightning-fast, zero-database/i)).not.toBeInTheDocument();
		});
	});

	it("opens the 'Privacy & Security' modal when clicked", async () => {
		const user = userEvent.setup();
		const onClose = vi.fn();
		render(
			<NavigationDrawer
				open={true}
				onClose={onClose}
				isDispatchSupported={true}
			/>,
		);

		const privacyButton = screen.getByRole("button", {
			name: /privacy & security/i,
		});
		await user.click(privacyButton);

		expect(onClose).toHaveBeenCalled();
		expect(screen.getByText(/stateless & cookie-free/i)).toBeInTheDocument();
		expect(
			screen.getByText("Blind Cryptographic Relay (Chuck Pro)"),
		).toBeInTheDocument();
		expect(
			screen.getByText(/one-way cryptographic channel hash/i),
		).toBeInTheDocument();
	});

	it("renders 'Join Dispatch Network' when unlinked and triggers callback", async () => {
		const user = userEvent.setup();
		const onClose = vi.fn();
		const onOpenJoinNetwork = vi.fn();

		render(
			<NavigationDrawer
				open={true}
				onClose={onClose}
				onOpenJoinNetwork={onOpenJoinNetwork}
			/>,
		);

		const joinBtn = screen.getByRole("button", {
			name: /join dispatch network/i,
		});
		await user.click(joinBtn);

		expect(onClose).toHaveBeenCalled();
		expect(onOpenJoinNetwork).toHaveBeenCalled();
	});

	it("renders paired status and 'Leave Dispatch Network' when linked", async () => {
		const user = userEvent.setup();
		const onClose = vi.fn();
		const onLeaveNetwork = vi.fn();

		render(
			<NavigationDrawer
				open={true}
				onClose={onClose}
				dispatchSession={{
					channelHash:
						"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
					deviceName: "Work PC",
					deviceId: "dev-work-pc",
					remembered: false,
				}}
				isDispatchConnected={true}
				connectedDevices={["Android Phone", "Work PC"]}
				onLeaveNetwork={onLeaveNetwork}
			/>,
		);

		expect(screen.getByText("Paired")).toBeInTheDocument();
		expect(screen.getByText("Work PC")).toBeInTheDocument();
		expect(screen.getByText(/online devices: 2/i)).toBeInTheDocument();

		const leaveBtn = screen.getByRole("button", {
			name: /leave dispatch network/i,
		});
		await user.click(leaveBtn);

		expect(onClose).toHaveBeenCalled();
		expect(onLeaveNetwork).toHaveBeenCalled();
	});

	it("omits Dispatch Network and Chuck Pro sections across help, about, and privacy modals when dispatch is unsupported", async () => {
		const user = userEvent.setup();
		const onClose = vi.fn();
		render(
			<NavigationDrawer
				open={true}
				onClose={onClose}
				isDispatchSupported={false}
			/>,
		);

		expect(
			screen.queryByRole("button", { name: /join dispatch network/i }),
		).not.toBeInTheDocument();

		// How It Works modal
		await user.click(screen.getByRole("button", { name: /how it works/i }));
		expect(screen.getByText(/2\. share pin or scan qr/i)).toBeInTheDocument();
		expect(screen.queryByText(/chuck pro/i)).not.toBeInTheDocument();
		expect(screen.queryByText(/dispatch network/i)).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: /got it/i }));
		await waitFor(() => {
			expect(
				screen.queryByText(/2\. share pin or scan qr/i),
			).not.toBeInTheDocument();
		});

		// About Chuck modal
		await user.click(screen.getByRole("button", { name: /about chuck/i }));
		expect(
			screen.getByText(/lightning-fast, zero-database/i),
		).toBeInTheDocument();
		expect(screen.queryByText(/chuck pro/i)).not.toBeInTheDocument();
		expect(screen.queryByText(/dispatch network/i)).not.toBeInTheDocument();
		await user.click(screen.getAllByRole("button", { name: /^close$/i })[0]);
		await waitFor(() => {
			expect(
				screen.queryByText(/lightning-fast, zero-database/i),
			).not.toBeInTheDocument();
		});

		// Privacy & Security modal
		await user.click(
			screen.getByRole("button", { name: /privacy & security/i }),
		);
		expect(screen.getByText(/stateless & cookie-free/i)).toBeInTheDocument();
		expect(screen.queryByText(/chuck pro/i)).not.toBeInTheDocument();
		expect(screen.queryByText(/dispatch network/i)).not.toBeInTheDocument();
	});
});
