import React from "react";
import {
	Dialog,
	DialogTitle,
	DialogContent,
	DialogActions,
	Typography,
	Button,
	Box,
	CircularProgress,
} from "@mui/material";
import LinkOffIcon from "@mui/icons-material/LinkOff";

export interface ConfirmLeaveNetworkModalProps {
	open: boolean;
	deviceName?: string;
	isLeaving?: boolean;
	onConfirm: () => void;
	onCancel: () => void;
}

/**
 * Confirmation dialog presented to the user before voluntary unlinking from the Dispatch Network.
 * Explains that the browser session credentials will be cleared and peer devices notified.
 */
export const ConfirmLeaveNetworkModal: React.FC<ConfirmLeaveNetworkModalProps> = ({
	open,
	deviceName,
	isLeaving = false,
	onConfirm,
	onCancel,
}) => {
	return (
		<Dialog
			open={open}
			onClose={isLeaving ? undefined : onCancel}
			maxWidth="xs"
			fullWidth
			slotProps={{
				paper: {
					sx: {
						borderRadius: 2,
						p: 1,
					},
				},
			}}
		>
			<DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1.5, pb: 1 }}>
				<LinkOffIcon color="error" />
				<Typography variant="h6" component="span" sx={{ fontWeight: 700 }}>
					Leave Dispatch Network?
				</Typography>
			</DialogTitle>

			<DialogContent sx={{ pt: 1 }}>
				<Typography variant="body2" sx={{ mb: 1.5 }}>
					Are you sure you want to unlink this browser from your Dispatch Network?
				</Typography>
				<Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 2 }}>
					This will de-register this device from your network and clear local pairing credentials.
					You will need a new pairing code from a companion app to rejoin.
				</Typography>

				{deviceName && (
					<Box
						sx={{
							p: 1.5,
							borderRadius: 1.5,
							bgcolor: "action.hover",
							border: "1px solid",
							borderColor: "divider",
						}}
					>
						<Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
							Active device: <strong>{deviceName}</strong>
						</Typography>
					</Box>
				)}
			</DialogContent>

			<DialogActions sx={{ px: 3, pb: 2 }}>
				<Button
					onClick={onCancel}
					disabled={isLeaving}
					color="inherit"
					variant="text"
				>
					Cancel
				</Button>
				<Button
					onClick={onConfirm}
					disabled={isLeaving}
					color="error"
					variant="contained"
					autoFocus
				>
					{isLeaving ? (
						<>
							<CircularProgress size={16} sx={{ mr: 1, color: "inherit" }} />
							Leaving...
						</>
					) : (
						"Leave Network"
					)}
				</Button>
			</DialogActions>
		</Dialog>
	);
};
