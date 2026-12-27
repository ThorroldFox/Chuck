import React, { useEffect, useState } from "react";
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
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import DownloadIcon from "@mui/icons-material/Download";
import HubIcon from "@mui/icons-material/Hub";
import LocalFireDepartmentIcon from "@mui/icons-material/LocalFireDepartment";
import TimerOutlinedIcon from "@mui/icons-material/TimerOutlined";
import VisibilityIcon from "@mui/icons-material/Visibility";
import { type TargetedDropSummary } from "../services/dispatchApi";
import { formatBytes, formatCountdown } from "../utils/formatUtils";
import { getStoredPasscode } from "../utils/passcodeUtils";

const parseDropExpiryMs = (rawExpiresAt: unknown): number | null => {
	if (typeof rawExpiresAt === "string" && rawExpiresAt.trim()) {
		const normalised =
			rawExpiresAt.endsWith("Z") || /[+-]\d{2}:\d{2}$/.test(rawExpiresAt)
				? rawExpiresAt
				: `${rawExpiresAt}Z`;
		const parsed = Date.parse(normalised);
		if (!Number.isNaN(parsed) && parsed > Date.UTC(2000, 0, 1)) {
			return parsed;
		}
	}
	return null;
};

export interface CatchQueueItem {
	drop: TargetedDropSummary;
	status: "active" | "downloaded" | "cancelled";
}

export interface CatchQueueSectionProps {
	items: CatchQueueItem[];
	onInspectDrop: (pin: string) => void;
	onMarkDownloaded: (pin: number) => void;
	onBurned: (pin: number) => void;
	onDismissCancelled: (pin: number) => void;
	onUnauthorised?: () => void;
	onRateLimited?: () => void;
}

export const CatchQueueSection: React.FC<CatchQueueSectionProps> = ({
	items,
	onInspectDrop,
	onMarkDownloaded,
	onBurned,
	onDismissCancelled,
	onUnauthorised,
	onRateLimited,
}) => {
	const [burningPin, setBurningPin] = useState<number | null>(null);
	const [copiedPin, setCopiedPin] = useState<number | null>(null);
	const [burnError, setBurnError] = useState<string | null>(null);
	const [nowMs, setNowMs] = useState<number>(() => Date.now());

	useEffect(() => {
		if (items.length === 0) {
			return;
		}
		const intervalId = window.setInterval(() => {
			setNowMs(Date.now());
		}, 1000);
		return () => {
			window.clearInterval(intervalId);
		};
	}, [items.length]);

	if (items.length === 0) {
		return null;
	}

	const triggerFileDownload = (drop: TargetedDropSummary) => {
		const passcode = getStoredPasscode();
		let targetUrl = drop.zipUrl;
		let downloadName = `Chuck-${drop.pin}.zip`;

		if (drop.files.length === 1) {
			targetUrl = drop.files[0].downloadUrl;
			downloadName = drop.files[0].originalName;
		}

		const connector = targetUrl.includes("?") ? "&" : "?";
		const passcodeParam = passcode
			? `${connector}passcode=${encodeURIComponent(passcode)}`
			: "";

		const link = document.createElement("a");
		link.href = `${targetUrl}${passcodeParam}`;
		link.download = downloadName;
		document.body.appendChild(link);
		link.click();
		document.body.removeChild(link);

		onMarkDownloaded(drop.pin);
	};

	const handleCopyText = async (drop: TargetedDropSummary) => {
		if (!drop.textPreview) {
			return;
		}
		try {
			await navigator.clipboard.writeText(drop.textPreview);
			setCopiedPin(drop.pin);
			onMarkDownloaded(drop.pin);
			setTimeout(() => {
				setCopiedPin((prev) => (prev === drop.pin ? null : prev));
			}, 2000);
		} catch {
			// Ignore clipboard write errors
		}
	};

	const handleBurnNow = async (drop: TargetedDropSummary) => {
		setBurningPin(drop.pin);
		setBurnError(null);
		try {
			const passcode = getStoredPasscode();
			const headers: Record<string, string> = {};
			if (passcode) {
				headers["X-Instance-Passcode"] = passcode;
			}

			const response = await fetch(
				drop.burnUrl || `/api/v1/drops/${drop.pin}`,
				{
					method: "DELETE",
					headers,
				},
			);

			if (!response.ok && response.status !== 404) {
				if (response.status === 401) {
					onUnauthorised?.();
				}
				if (response.status === 429) {
					onRateLimited?.();
				}
				throw new Error("Failed to burn targeted drop from server.");
			}

			onBurned(drop.pin);
		} catch (err) {
			setBurnError(
				err instanceof Error
					? err.message
					: "Failed to burn drop from server.",
			);
		} finally {
			setBurningPin(null);
		}
	};

	const activeCount = items.filter((i) => {
		if (i.status === "cancelled") {
			return false;
		}
		const expiresAtMs = parseDropExpiryMs(i.drop.expiresAt);
		if (expiresAtMs !== null && Math.ceil((expiresAtMs - nowMs) / 1000) <= 0) {
			return false;
		}
		return true;
	}).length;

	return (
		<Box
			aria-label="Catch Queue"
			sx={{
				mb: 2,
				pb: 2.5,
				borderBottom: "1px solid",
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
					<HubIcon color="primary" fontSize="small" />
					<Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
						Catch Queue
					</Typography>
					{activeCount > 0 && (
						<Chip
							label={activeCount}
							size="small"
							color="primary"
							sx={{ fontWeight: 700, height: 22 }}
						/>
					)}
				</Box>
				<Typography variant="caption" color="text.secondary">
					Targeted to this device
				</Typography>
			</Box>

			{burnError && (
				<Alert
					severity="error"
					sx={{ mb: 1.5 }}
					onClose={() => setBurnError(null)}
				>
					{burnError}
				</Alert>
			)}

			<Stack spacing={1.5}>
				{items.map((item) => {
					const { drop, status } = item;

					if (status === "cancelled") {
						return (
							<Alert
								key={drop.pin}
								severity="warning"
								onClose={() => onDismissCancelled(drop.pin)}
							>
								Drop <strong>#{drop.pin}</strong> was cancelled and burnt by the
								sender.
							</Alert>
						);
					}

					const expiresAtMs = parseDropExpiryMs(drop.expiresAt);
					const remainingSeconds =
						expiresAtMs !== null
							? Math.ceil((expiresAtMs - nowMs) / 1000)
							: null;

					if (remainingSeconds !== null && remainingSeconds <= 0) {
						return (
							<Alert
								key={drop.pin}
								severity="warning"
								onClose={() => onDismissCancelled(drop.pin)}
							>
								Drop <strong>#{drop.pin}</strong> expired and was automatically
								purged from the server.
							</Alert>
						);
					}

					const isDownloaded = status === "downloaded";
					const hasFiles = drop.fileCount > 0;
					const hasText = Boolean(drop.textPreview && drop.textPreview.trim());
					const isBurning = burningPin === drop.pin;

					const textLineCount = hasText
						? drop.textPreview.split(/\r\n|\r|\n/).length
						: 0;

					const singleFile =
						hasFiles && drop.files.length === 1 ? drop.files[0] : null;

					return (
						<Paper
							key={drop.pin}
							variant="outlined"
							sx={{
								p: 2,
								borderRadius: 2,
								bgcolor: "background.default",
								borderColor: isDownloaded ? "success.main" : "divider",
							}}
						>
							<Box
								sx={{
									display: "flex",
									alignItems: "center",
									justifyContent: "space-between",
									flexWrap: "wrap",
									gap: 1,
									mb: 1,
								}}
							>
								<Box
									sx={{
										display: "flex",
										alignItems: "center",
										flexWrap: "wrap",
										gap: 1,
									}}
								>
									<Chip
										label={
											drop.senderDevice
												? `From ${drop.senderDevice}`
												: "Dispatch Drop"
										}
										size="small"
										color="primary"
										variant="outlined"
										sx={{ fontWeight: 600 }}
									/>
									<Chip
										label={`#${drop.pin}`}
										size="small"
										variant="outlined"
									/>
									{drop.createdAt && (() => {
										const sentDate = new Date(drop.createdAt);
										if (Number.isNaN(sentDate.getTime())) return null;
										const timeStr = `${String(sentDate.getHours()).padStart(2, "0")}:${String(sentDate.getMinutes()).padStart(2, "0")}`;
										const fullDate = sentDate.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
										const fullTime = sentDate.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
										return (
											<Tooltip title={`Dispatched on ${fullDate} at ${fullTime}`}>
												<Chip
													label={`Sent ${timeStr}`}
													size="small"
													variant="outlined"
												/>
											</Tooltip>
										);
									})()}
									{remainingSeconds !== null ? (
										<Chip
											icon={<TimerOutlinedIcon />}
											label={`Expires in ${formatCountdown(remainingSeconds)}`}
											size="small"
											color={remainingSeconds <= 60 ? "warning" : "default"}
											variant="outlined"
										/>
									) : (
										<Chip
											icon={<TimerOutlinedIcon />}
											label="Until Caught"
											size="small"
											color="default"
											variant="outlined"
										/>
									)}
									{hasText && textLineCount > 1 && (
										<Chip
											label={`${textLineCount} lines`}
											size="small"
											variant="outlined"
											sx={{ fontSize: "0.75rem", height: 24 }}
										/>
									)}
								</Box>
								{hasFiles && (
									<Typography variant="caption" color="text.secondary">
										{singleFile
											? `${singleFile.originalName} • ${formatBytes(drop.totalSizeBytes)}`
											: `${drop.fileCount} files • ${formatBytes(drop.totalSizeBytes)}`}
									</Typography>
								)}
							</Box>

							{hasText && (
								<Typography
									variant="body2"
									color="text.secondary"
									sx={{
										mb: 1.5,
										p: 1.25,
										bgcolor: "background.paper",
										borderRadius: 1,
										fontFamily: 'Consolas, Monaco, "Courier New", monospace',
										fontSize: "0.8rem",
										lineHeight: 1.5,
										whiteSpace: "pre-wrap",
										wordBreak: "break-word",
										overflow: "hidden",
										display: "-webkit-box",
										WebkitLineClamp: 3,
										WebkitBoxOrient: "vertical",
										maxHeight: "4.5em",
									}}
								>
									{drop.textPreview}
								</Typography>
							)}

							<Box
								sx={{
									display: "flex",
									alignItems: "center",
									justifyContent: "flex-end",
									flexWrap: "wrap",
									gap: 1,
								}}
							>
								<Button
									size="small"
									variant="outlined"
									color="primary"
									startIcon={<VisibilityIcon fontSize="small" />}
									onClick={() => onInspectDrop(String(drop.pin))}
									disabled={isBurning}
								>
									View
								</Button>

								{hasText && (
									<Button
										size="small"
										variant={isDownloaded && !hasFiles ? "outlined" : "contained"}
										color={copiedPin === drop.pin ? "success" : "primary"}
										startIcon={
											copiedPin === drop.pin ? (
												<CheckIcon fontSize="small" />
											) : (
												<ContentCopyIcon fontSize="small" />
											)
										}
										onClick={() => void handleCopyText(drop)}
										disabled={isBurning}
									>
										{copiedPin === drop.pin ? "Copied!" : "Copy Text"}
									</Button>
								)}

								{hasFiles && (
									<Button
										size="small"
										variant={isDownloaded ? "outlined" : "contained"}
										color="primary"
										startIcon={<DownloadIcon fontSize="small" />}
										onClick={() => triggerFileDownload(drop)}
										disabled={isBurning}
									>
										Download
									</Button>
								)}

								{true && (
									<Button
										size="small"
										variant="contained"
										color="error"
										startIcon={
											isBurning ? (
												<CircularProgress size={14} color="inherit" />
											) : (
												<LocalFireDepartmentIcon fontSize="small" />
											)
										}
										onClick={() => void handleBurnNow(drop)}
										disabled={isBurning}
									>
										Burn Now
									</Button>
								)}
							</Box>
						</Paper>
					);
				})}
			</Stack>
		</Box>
	);
};
