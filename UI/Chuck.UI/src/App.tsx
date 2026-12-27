import { useState, useEffect, useCallback } from "react";
import {
	ThemeProvider,
	createTheme,
	CssBaseline,
	Container,
	Box,
	Typography,
	IconButton,
	Tooltip,
	Chip,
	Snackbar,
	Alert,
} from "@mui/material";
import MenuIcon from "@mui/icons-material/Menu";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import HubIcon from "@mui/icons-material/Hub";
import LinkOffIcon from "@mui/icons-material/LinkOff";
import chuckIcon from "./assets/chuck_icon.png";
import { TransferHub } from "./components/TransferHub";
import { type CatchQueueItem } from "./components/CatchQueueSection";
import { type InFlightDropItem } from "./components/InFlightDropsSection";
import { NavigationDrawer } from "./components/NavigationDrawer";
import { PasscodeLockModal } from "./components/PasscodeLockModal";
import { JoinNetworkModal } from "./components/JoinNetworkModal";
import { ConfirmLeaveNetworkModal } from "./components/ConfirmLeaveNetworkModal";
import { OfflineCard } from "./components/OfflineCard";
import { RateLimitCard } from "./components/RateLimitCard";
import { NetworkRestrictedCard } from "./components/NetworkRestrictedCard";
import { getStoredPasscode, clearStoredPasscode } from "./utils/passcodeUtils";
import {
	getStoredDispatchSession,
	clearStoredDispatchSession,
	getStoredDeviceRoster,
	type DispatchSession,
} from "./utils/dispatchStorage";
import {
	type TargetedDropSummary,
	syncRoster,
	type RosterSyncEnvelopeItem,
} from "./services/dispatchApi";
import {
	encryptRosterPayload,
	type RosterDeviceEntry,
} from "./utils/cryptoUtils";
import { useDispatchWebSocket } from "./hooks/useDispatchWebSocket";

const darkTheme = createTheme({
	palette: {
		mode: "dark",
		primary: {
			main: "#ff9800",
		},
		background: {
			default: "#121212",
			paper: "#1e1e1e",
		},
	},
	typography: {
		fontFamily: '"Roboto", "Helvetica", "Arial", sans-serif',
	},
});

// Mirrors the server default (ChuckSettings:MaxPayloadSizeBytes) until /api/config reports the instance's real limit
const DEFAULT_MAX_PAYLOAD_SIZE_BYTES = 524288000;
const DEFAULT_DOCUMENT_TITLE = "Chuck — The Ephemeral Transfer Hub";

export default function App() {
	const [drawerOpen, setDrawerOpen] = useState(false);
	const [isPasscodeProtected, setIsPasscodeProtected] = useState(false);
	const [isUnlocked, setIsUnlocked] = useState(true);
	const [isConfigLoaded, setIsConfigLoaded] = useState(false);
	const [hasLoadedConfig, setHasLoadedConfig] = useState(false);
	const [capabilities, setCapabilities] = useState<string[]>([]);
	const [lockModalOpen, setLockModalOpen] = useState(false);
	const [joinModalOpen, setJoinModalOpen] = useState(false);
	const [leaveModalOpen, setLeaveModalOpen] = useState(false);
	const [isLeavingNetwork, setIsLeavingNetwork] = useState(false);
	const [dispatchSession, setDispatchSession] =
		useState<DispatchSession | null>(() => getStoredDispatchSession());
	const [catchQueue, setCatchQueue] = useState<CatchQueueItem[]>([]);
	const [inFlightDrops, setInFlightDrops] = useState<InFlightDropItem[]>([]);
	const [arrivalToastMsg, setArrivalToastMsg] = useState<string | null>(null);
	const [isServerUnreachable, setIsServerUnreachable] = useState(false);
	const [isRateLimited, setIsRateLimited] = useState(false);
	const [isNetworkRestricted, setIsNetworkRestricted] = useState(false);
	const [maxPayloadSizeBytes, setMaxPayloadSizeBytes] = useState(
		DEFAULT_MAX_PAYLOAD_SIZE_BYTES,
	);
	const [isRetrying, setIsRetrying] = useState(false);

	const checkConnection = useCallback(async (isManualRetry = false) => {
		if (isManualRetry) {
			setIsRetrying(true);
		}
		try {
			const res = await fetch("/api/v1/config");
			if (res.status === 429) {
				setIsRateLimited(true);
				setIsNetworkRestricted(false);
				setIsServerUnreachable(false);
				setLockModalOpen(false);
				return;
			}
			if (res.status === 403) {
				// ChuckSettings:AllowedNetworks rejected this visitor's network
				setIsNetworkRestricted(true);
				setIsRateLimited(false);
				setIsServerUnreachable(false);
				setLockModalOpen(false);
				return;
			}
			if (!res.ok) {
				throw new Error(`Server returned ${res.status}`);
			}
			const data = await res.json();
			setIsServerUnreachable(false);
			setIsRateLimited(false);
			setIsNetworkRestricted(false);
			setCapabilities(
				Array.isArray(data?.capabilities)
					? data.capabilities.filter(
							(c: unknown): c is string => typeof c === "string",
						)
					: [],
			);
			setHasLoadedConfig(true);

			if (
				data &&
				typeof data.maxPayloadSizeBytes === "number" &&
				data.maxPayloadSizeBytes > 0
			) {
				setMaxPayloadSizeBytes(data.maxPayloadSizeBytes);
			}

			if (data && data.isPasscodeProtected) {
				setIsPasscodeProtected(true);
				const stored = getStoredPasscode();
				if (!stored) {
					setIsUnlocked(false);
					setLockModalOpen(true);
				} else {
					setIsUnlocked(true);
					setLockModalOpen(false);
				}
			} else {
				setIsPasscodeProtected(false);
				setIsUnlocked(true);
				setLockModalOpen(false);
			}
		} catch {
			setIsRateLimited(false);
			setIsNetworkRestricted(false);
			setIsServerUnreachable(true);
			setLockModalOpen(false);
		} finally {
			setIsConfigLoaded(true);
			if (isManualRetry) {
				setIsRetrying(false);
			}
		}
	}, []);

	useEffect(() => {
		checkConnection();
	}, [checkConnection]);

	// Auto-retry connection every 5 seconds if server is unreachable (do not poll when rate limited)
	useEffect(() => {
		if (!isServerUnreachable || isRateLimited || isNetworkRestricted) return;
		const interval = setInterval(() => {
			checkConnection();
		}, 5000);
		return () => clearInterval(interval);
	}, [isServerUnreachable, isRateLimited, isNetworkRestricted, checkConnection]);

	const handleLockInstance = () => {
		clearStoredPasscode();
		setIsUnlocked(false);
		setLockModalOpen(true);
	};

	const handleImmediateUnlink = useCallback(() => {
		clearStoredDispatchSession();
		setDispatchSession(null);
		setCatchQueue([]);
		setInFlightDrops([]);
		setArrivalToastMsg(null);
		setLeaveModalOpen(false);
	}, []);

	const handleChannelRekeyed = useCallback(() => {
		const updatedSession = getStoredDispatchSession();
		setDispatchSession(updatedSession);
		setArrivalToastMsg("Dispatch Network key rotated. Device successfully migrated.");
	}, []);

	const handleDeviceRevoked = useCallback(() => {
		handleImmediateUnlink();
		setArrivalToastMsg("This device has been removed from the Dispatch Network.");
	}, [handleImmediateUnlink]);

	const handleRequestLeaveNetwork = useCallback(() => {
		setDrawerOpen(false);
		setLeaveModalOpen(true);
	}, []);

	const isDispatchSupported =
		hasLoadedConfig &&
		capabilities.some((c) => c.toLowerCase() === "dispatch");
	const effectiveDispatchSession = isDispatchSupported
		? dispatchSession
		: null;
	const effectiveCatchQueue = isDispatchSupported ? catchQueue : [];
	const effectiveInFlightDrops = isDispatchSupported ? inFlightDrops : [];
	const isConnectionBlocked =
		isServerUnreachable || isRateLimited || isNetworkRestricted;

	const handleConfirmLeaveNetwork = useCallback(async () => {
		if (!effectiveDispatchSession) {
			setLeaveModalOpen(false);
			return;
		}

		setIsLeavingNetwork(true);

		try {
			const currentRoster = getStoredDeviceRoster();
			const selfId =
				effectiveDispatchSession.deviceId ||
				effectiveDispatchSession.deviceName;
			const selfName = effectiveDispatchSession.deviceName
				.trim()
				.toLowerCase();

			const updatedRoster: RosterDeviceEntry[] = currentRoster.map((entry) => {
				const idMatch =
					Boolean(entry.deviceId) &&
					entry.deviceId.trim().toLowerCase() === selfId.toLowerCase();
				const nameMatch = entry.name.trim().toLowerCase() === selfName;
				if (idMatch || nameMatch) {
					return {
						...entry,
						status: "revoked" as const,
						updatedAt: Date.now(),
					};
				}
				return entry;
			});

			const hasSelf = updatedRoster.some(
				(entry) =>
					(Boolean(entry.deviceId) &&
						entry.deviceId.trim().toLowerCase() === selfId.toLowerCase()) ||
					entry.name.trim().toLowerCase() === selfName,
			);
			if (!hasSelf) {
				updatedRoster.push({
					deviceId: selfId,
					name: effectiveDispatchSession.deviceName,
					status: "revoked",
					updatedAt: Date.now(),
					platform: "browser",
				});
			}

			const activePeers = updatedRoster.filter(
				(entry) =>
					entry.status === "active" &&
					entry.name.trim().toLowerCase() !== selfName &&
					(!entry.deviceId ||
						entry.deviceId.trim().toLowerCase() !== selfId.toLowerCase()),
			);

			if (activePeers.length > 0) {
				const encryptedPayload = await encryptRosterPayload(
					updatedRoster,
					effectiveDispatchSession.channelHash,
				);
				const peerEnvelopes: RosterSyncEnvelopeItem[] = activePeers.map(
					(peer) => ({
						targetDeviceId: peer.deviceId,
						targetDeviceName: peer.name,
						encryptedPayload,
					}),
				);

				await syncRoster(
					effectiveDispatchSession.channelHash,
					peerEnvelopes,
					3000,
				);
			}
		} catch {
			// Best-effort departure broadcast; always unlink locally even if network fails
		} finally {
			handleImmediateUnlink();
			setIsLeavingNetwork(false);
		}
	}, [effectiveDispatchSession, handleImmediateUnlink]);

	const handleRateLimited = useCallback(() => {
		setIsRateLimited(true);
		setIsServerUnreachable(false);
		setLockModalOpen(false);
	}, []);

	const handleNetworkRestricted = useCallback(() => {
		setIsNetworkRestricted(true);
		setIsServerUnreachable(false);
		setLockModalOpen(false);
	}, []);

	const handleMissedMessagesSynced = useCallback(
		(drops: TargetedDropSummary[]) => {
			setCatchQueue((prev) => {
				const prevByPin = new Map(prev.map((item) => [item.drop.pin, item]));
				const next: CatchQueueItem[] = drops.map((drop) => {
					const existing = prevByPin.get(drop.pin);
					return {
						drop,
						status:
							existing?.status === "downloaded" ? "downloaded" : "active",
					};
				});
				return next;
			});
		},
		[],
	);

	const handleDropArrived = useCallback((drop: TargetedDropSummary) => {
		setCatchQueue((prev) => {
			const exists = prev.some((item) => item.drop.pin === drop.pin);
			if (exists) {
				return prev.map((item) =>
					item.drop.pin === drop.pin ? { ...item, drop } : item,
				);
			}
			return [...prev, { drop, status: "active" }];
		});
		const senderLabel = drop.senderDevice?.trim()
			? ` from "${drop.senderDevice.trim()}"`
			: "";
		setArrivalToastMsg(
			`Incoming Drop${senderLabel} — Added to Catch Queue`,
		);
	}, []);

	const handleDropCancelled = useCallback((pin: number) => {
		setCatchQueue((prev) =>
			prev.map((item) =>
				item.drop.pin === pin ? { ...item, status: "cancelled" } : item,
			),
		);
	}, []);

	const handleDropCaught = useCallback((pin: number) => {
		setInFlightDrops((prev) =>
			prev.map((item) =>
				item.pin === pin ? { ...item, status: "caught" } : item,
			),
		);
	}, []);

	const {
		isConnected: isDispatchConnected,
		connectedDevices,
		targetableDevices,
	} = useDispatchWebSocket({
		channelHash: effectiveDispatchSession?.channelHash ?? null,
		deviceName: effectiveDispatchSession?.deviceName ?? null,
		enabled:
			isDispatchSupported &&
			isConfigLoaded &&
			isUnlocked &&
			!isConnectionBlocked,
		onMissedMessagesSynced: handleMissedMessagesSynced,
		onDropArrived: handleDropArrived,
		onDropCancelled: handleDropCancelled,
		onDropCaught: handleDropCaught,
		onChannelRekeyed: handleChannelRekeyed,
		onDeviceRevoked: handleDeviceRevoked,
	});

	// Update document title when uncollected targeted drops are waiting in the Catch Queue
	useEffect(() => {
		const activeCount = effectiveCatchQueue.filter(
			(item) => item.status !== "cancelled",
		).length;
		if (activeCount > 0) {
			document.title = `(${activeCount}) Chuck — Incoming Dispatch`;
		} else {
			document.title = DEFAULT_DOCUMENT_TITLE;
		}
	}, [effectiveCatchQueue]);

	const handleMarkCatchQueueDownloaded = useCallback((pin: number) => {
		setCatchQueue((prev) =>
			prev.map((item) =>
				item.drop.pin === pin && item.status === "active"
					? { ...item, status: "downloaded" }
					: item,
			),
		);
	}, []);

	const handleRemoveCatchQueueItem = useCallback((pin: number) => {
		setCatchQueue((prev) => prev.filter((item) => item.drop.pin !== pin));
	}, []);

	const handleAddInFlightDrop = useCallback((item: InFlightDropItem) => {
		setInFlightDrops((prev) => [
			...prev.filter((existing) => existing.pin !== item.pin),
			item,
		]);
	}, []);

	const handleRemoveInFlightDrop = useCallback((pin: number) => {
		setInFlightDrops((prev) => prev.filter((item) => item.pin !== pin));
	}, []);

	return (
		<ThemeProvider theme={darkTheme}>
			<CssBaseline />

			{/* Top Bar with Hamburger Menu, Dispatch Status & Quick Lock */}
			<Box
				component="header"
				sx={{
					position: "absolute",
					top: 0,
					left: 0,
					right: 0,
					display: "flex",
					justifyContent: "space-between",
					alignItems: "center",
					p: { xs: 1.5, sm: 2.5 },
					zIndex: 10,
				}}
			>
				<Tooltip title="Menu & Info">
					<IconButton
						onClick={() => setDrawerOpen(true)}
						aria-label="open navigation menu"
						sx={{
							color: "text.secondary",
							"&:hover": {
								color: "primary.main",
								bgcolor: "rgba(255, 152, 0, 0.08)",
							},
						}}
					>
						<MenuIcon fontSize="medium" />
					</IconButton>
				</Tooltip>

				<Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
					{effectiveDispatchSession && !isConnectionBlocked && (
						<>
							<Chip
								icon={<HubIcon fontSize="small" />}
								label={`Paired • ${effectiveDispatchSession.deviceName}`}
								size="small"
								color={isDispatchConnected ? "success" : "warning"}
								variant="outlined"
								sx={{ fontWeight: 600 }}
							/>
							<Tooltip title="Leave Dispatch Network">
								<IconButton
									onClick={handleRequestLeaveNetwork}
									aria-label="leave dispatch network"
									size="small"
									sx={{
										color: "text.secondary",
										"&:hover": {
											color: "error.main",
											bgcolor: "rgba(244, 67, 54, 0.08)",
										},
									}}
								>
									<LinkOffIcon fontSize="small" />
								</IconButton>
							</Tooltip>
						</>
					)}

					{isPasscodeProtected && isUnlocked && !isServerUnreachable && (
						<Tooltip title="Lock Instance (Clear Session)">
							<IconButton
								onClick={handleLockInstance}
								aria-label="lock instance"
								sx={{
									color: "text.secondary",
									"&:hover": {
										color: "warning.main",
										bgcolor: "rgba(255, 152, 0, 0.08)",
									},
								}}
							>
								<LockOutlinedIcon fontSize="medium" />
							</IconButton>
						</Tooltip>
					)}
				</Box>
			</Box>

			{/* Main Content */}
			<Container
				maxWidth={false}
				sx={{
					position: "relative",
					pt: { xs: 6, sm: 8 },
					pb: 6,
					maxWidth: { xs: "100%", sm: 640, md: 740 },
					mx: "auto",
				}}
			>
				<Box sx={{ mb: 4, textAlign: "center" }}>
					<Box
						sx={{
							display: "inline-flex",
							alignItems: "center",
							justifyContent: "center",
							gap: 1.5,
							mb: 0.5,
						}}
					>
						<Box
							component="img"
							src={chuckIcon}
							alt="Chuck Logo"
							sx={{
								width: { xs: 44, sm: 52 },
								height: { xs: 44, sm: 52 },
								userSelect: "none",
								display: "block",
							}}
						/>
						<Typography
							variant="h3"
							color="primary"
							sx={{
								fontWeight: "bold",
								letterSpacing: 2,
								lineHeight: 1,
							}}
						>
							CHUCK
						</Typography>
					</Box>
					<Typography variant="subtitle1" color="text.secondary">
						The ephemeral transfer hub.
					</Typography>
				</Box>

				{isRateLimited ? (
					<RateLimitCard
						onRetry={() => checkConnection(true)}
						isRetrying={isRetrying}
					/>
				) : isNetworkRestricted ? (
					<NetworkRestrictedCard
						onRetry={() => checkConnection(true)}
						isRetrying={isRetrying}
					/>
				) : isServerUnreachable ? (
					<OfflineCard
						onRetry={() => checkConnection(true)}
						isRetrying={isRetrying}
					/>
				) : (
					<TransferHub
						onUnauthorized={handleLockInstance}
						onRateLimited={handleRateLimited}
						onNetworkRestricted={handleNetworkRestricted}
						maxPayloadSizeBytes={maxPayloadSizeBytes}
						isUnlocked={isConfigLoaded && isUnlocked}
						dispatchSession={effectiveDispatchSession}
						targetableDevices={isDispatchSupported ? targetableDevices : []}
						catchQueue={effectiveCatchQueue}
						onMarkCatchQueueDownloaded={handleMarkCatchQueueDownloaded}
						onBurnCatchQueueItem={handleRemoveCatchQueueItem}
						onDismissCancelledCatchQueueItem={handleRemoveCatchQueueItem}
						inFlightDrops={effectiveInFlightDrops}
						onAddInFlightDrop={handleAddInFlightDrop}
						onCancelInFlightDrop={handleRemoveInFlightDrop}
						onDismissInFlightDrop={handleRemoveInFlightDrop}
					/>
				)}
			</Container>

			{/* Slide-out Navigation Drawer & Modals */}
			<NavigationDrawer
				open={drawerOpen}
				onClose={() => setDrawerOpen(false)}
				isPasscodeProtected={isPasscodeProtected}
				onLockInstance={handleLockInstance}
				isDispatchSupported={isDispatchSupported}
				dispatchSession={effectiveDispatchSession}
				isDispatchConnected={isDispatchSupported && isDispatchConnected}
				connectedDevices={isDispatchSupported ? connectedDevices : []}
				onOpenJoinNetwork={
					isDispatchSupported && !isConnectionBlocked
						? () => setJoinModalOpen(true)
						: undefined
				}
				onLeaveNetwork={
					effectiveDispatchSession ? handleRequestLeaveNetwork : undefined
				}
			/>

			{/* Join Dispatch Network Modal (Join-Only Browser Client) */}
			<JoinNetworkModal
				open={joinModalOpen}
				onClose={() => setJoinModalOpen(false)}
				onJoined={(session) => setDispatchSession(session)}
				onRateLimited={handleRateLimited}
				onUnauthorised={handleLockInstance}
				isConfigLoaded={hasLoadedConfig}
				isDispatchSupported={isDispatchSupported}
			/>

			{/* Confirmation Modal before Leaving the Dispatch Network */}
			<ConfirmLeaveNetworkModal
				open={leaveModalOpen && Boolean(effectiveDispatchSession)}
				deviceName={effectiveDispatchSession?.deviceName}
				isLeaving={isLeavingNetwork}
				onConfirm={handleConfirmLeaveNetwork}
				onCancel={() => setLeaveModalOpen(false)}
			/>

			{/* Instance Passcode Lock Modal */}
			<PasscodeLockModal
				open={lockModalOpen}
				onUnlocked={() => {
					setIsUnlocked(true);
					setLockModalOpen(false);
				}}
				onRateLimited={handleRateLimited}
			/>

			{/* Non-intrusive arrival toast for incoming Dispatch Network drops */}
			<Snackbar
				open={Boolean(arrivalToastMsg)}
				autoHideDuration={5000}
				onClose={(_event, reason) => {
					if (reason === "clickaway") return;
					setArrivalToastMsg(null);
				}}
				anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
			>
				<Alert
					onClose={() => setArrivalToastMsg(null)}
					severity="info"
					variant="filled"
					icon={<HubIcon fontSize="small" />}
					sx={{
						fontWeight: 600,
						bgcolor: "primary.main",
						color: "#000",
						"& .MuiAlert-icon": { color: "#000" },
						"& .MuiAlert-action": { color: "#000" },
					}}
				>
					{arrivalToastMsg}
				</Alert>
			</Snackbar>
		</ThemeProvider>
	);
}
