import React, { useState } from "react";
import {
	Alert,
	Box,
	Button,
	Chip,
	CircularProgress,
	Paper,
	Stack,
	Tooltip,
	Typography,
} from "@mui/material";
import CheckIcon from "@mui/icons-material/Check";
import LocalFireDepartmentIcon from "@mui/icons-material/LocalFireDepartment";
import OutboxIcon from "@mui/icons-material/Outbox";
import { getStoredPasscode } from "../utils/passcodeUtils";

export interface InFlightDropItem {
	pin: number;
	targetDevice: string;
	burnToken: string;
	summaryLabel: string;
	dispatchedAt?: number;
	status: "waiting" | "caught";
}

export interface InFlightDropsSectionProps {
	items: InFlightDropItem[];
	onCancelled: (pin: number) => void;
	onDismissCaught: (pin: number) => void;
	onUnauthorised?: () => void;
	onRateLimited?: () => void;
}

export const InFlightDropsSection: React.FC<InFlightDropsSectionProps> = ({
	items,
	onCancelled,
	onDismissCaught,
	onUnauthorised,
	onRateLimited,
}) => {
	const [cancellingPin, setCancellingPin] = useState<number | null>(null);
	const [cancelError, setCancelError] = useState<string | null>(null);

	if (items.length === 0) {
		return null;
	}

	const handleCancelInFlight = async (item: InFlightDropItem) => {
		setCancellingPin(item.pin);
		setCancelError(null);
		try {
			const passcode = getStoredPasscode();
			const headers: Record<string, string> = {};
			if (passcode) {
				headers["X-Instance-Passcode"] = passcode;
			}

			const url = `/api/v1/drops/${item.pin}?token=${encodeURIComponent(item.burnToken)}`;
			const response = await fetch(url, {
				method: "DELETE",
				headers,
			});

			if (!response.ok && response.status !== 404) {
				if (response.status === 401) {
					onUnauthorised?.();
				}
				if (response.status === 429) {
					onRateLimited?.();
				}
				const errBody = await response.json().catch(() => null);
				throw new Error(
					errBody?.message || "Failed to cancel in-flight drop.",
				);
			}

			onCancelled(item.pin);
		} catch (err) {
			setCancelError(
				err instanceof Error ? err.message : "Failed to cancel drop.",
			);
		} finally {
			setCancellingPin(null);
		}
	};

	return (
		<Box
			aria-label="In-Flight Targeted Drops"
			sx={{
				mt: 1,
				pt: 2,
				borderTop: "1px solid",
				borderColor: "divider",
			}}
		>
			<Box
				sx={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					mb: 1.5,
				}}
			>
				<Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
					<OutboxIcon color="primary" fontSize="small" />
					<Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
						In-Flight Dispatches
					</Typography>
				</Box>
				<Typography variant="caption" color="text.secondary">
					Sent from this session
				</Typography>
			</Box>

			{cancelError && (
				<Alert
					severity="error"
					sx={{ mb: 1.5 }}
					onClose={() => setCancelError(null)}
				>
					{cancelError}
				</Alert>
			)}

			<Stack spacing={1.5}>
				{items.map((item) => {
					if (item.status === "caught") {
						return (
							<Alert
								key={item.pin}
								severity="success"
								icon={<CheckIcon fontSize="inherit" />}
								onClose={() => onDismissCaught(item.pin)}
							>
								<strong>Caught by {item.targetDevice}!</strong> (#
								{item.pin} • {item.summaryLabel})
							</Alert>
						);
					}

					const isCancelling = cancellingPin === item.pin;

					return (
						<Paper
							key={item.pin}
							variant="outlined"
							sx={{
								p: 1.5,
								borderRadius: 2,
								bgcolor: "background.default",
								display: "flex",
								alignItems: "center",
								justifyContent: "space-between",
								flexWrap: "wrap",
								gap: 1.5,
							}}
						>
							<Box>
								<Box
									sx={{
										display: "flex",
										alignItems: "center",
										gap: 1,
										mb: 0.5,
									}}
								>
									<Chip
										label={`To ${item.targetDevice}`}
										size="small"
										color="primary"
										sx={{ fontWeight: 600 }}
									/>
									<Chip
										label={`#${item.pin}`}
										size="small"
										variant="outlined"
									/>
									{item.dispatchedAt && (() => {
										const dispDate = new Date(item.dispatchedAt);
										if (Number.isNaN(dispDate.getTime())) return null;
										const timeStr = `${String(dispDate.getHours()).padStart(2, "0")}:${String(dispDate.getMinutes()).padStart(2, "0")}`;
										const fullDate = dispDate.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
										const fullTime = dispDate.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
										return (
											<Tooltip title={`Dispatched on ${fullDate} at ${fullTime}`}>
												<Chip
													label={`Dispatched ${timeStr}`}
													size="small"
													variant="outlined"
												/>
											</Tooltip>
										);
									})()}
								</Box>
								<Typography
									variant="caption"
									color="text.secondary"
									sx={{
										display: "block",
										textOverflow: "ellipsis",
										overflow: "hidden",
										whiteSpace: "nowrap",
										maxWidth: { xs: "240px", sm: "420px" },
									}}
								>
									{item.summaryLabel} • Waiting for {item.targetDevice} to
									collect
								</Typography>
							</Box>

							<Button
								size="small"
								variant="outlined"
								color="error"
								startIcon={
									isCancelling ? (
										<CircularProgress size={14} color="inherit" />
									) : (
										<LocalFireDepartmentIcon fontSize="small" />
									)
								}
								onClick={() => void handleCancelInFlight(item)}
								disabled={isCancelling}
							>
								Cancel Drop
							</Button>
						</Paper>
					);
				})}
			</Stack>
		</Box>
	);
};
