import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ConfirmLeaveNetworkModal } from "../components/ConfirmLeaveNetworkModal";

describe("ConfirmLeaveNetworkModal", () => {
	const onConfirm = vi.fn();
	const onCancel = vi.fn();

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("renders dialog elements, active device name, and buttons when open", () => {
		render(
			<ConfirmLeaveNetworkModal
				open={true}
				deviceName="Work Laptop (Chrome)"
				onConfirm={onConfirm}
				onCancel={onCancel}
			/>,
		);

		expect(screen.getByText("Leave Dispatch Network?")).toBeInTheDocument();
		expect(
			screen.getByText(/Are you sure you want to unlink this browser/i),
		).toBeInTheDocument();
		expect(screen.getByText("Work Laptop (Chrome)")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Leave Network" }),
		).toBeInTheDocument();
	});

	it("invokes onCancel when the Cancel button is clicked", () => {
		render(
			<ConfirmLeaveNetworkModal
				open={true}
				deviceName="Work Laptop (Chrome)"
				onConfirm={onConfirm}
				onCancel={onCancel}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(onCancel).toHaveBeenCalledTimes(1);
		expect(onConfirm).not.toHaveBeenCalled();
	});

	it("invokes onConfirm when the Leave Network button is clicked", () => {
		render(
			<ConfirmLeaveNetworkModal
				open={true}
				deviceName="Work Laptop (Chrome)"
				onConfirm={onConfirm}
				onCancel={onCancel}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Leave Network" }));
		expect(onConfirm).toHaveBeenCalledTimes(1);
		expect(onCancel).not.toHaveBeenCalled();
	});

	it("disables buttons and shows progress spinner when isLeaving is true", () => {
		render(
			<ConfirmLeaveNetworkModal
				open={true}
				deviceName="Work Laptop (Chrome)"
				isLeaving={true}
				onConfirm={onConfirm}
				onCancel={onCancel}
			/>,
		);

		const cancelButton = screen.getByRole("button", { name: "Cancel" });
		const leaveButton = screen.getByRole("button", { name: /Leaving/i });

		expect(cancelButton).toBeDisabled();
		expect(leaveButton).toBeDisabled();
		expect(screen.getByText(/Leaving\.\.\./i)).toBeInTheDocument();
	});
});
