import React, { useState } from "react";
import {
	Dialog,
	DialogTitle,
	DialogContent,
	DialogActions,
	Typography,
	TextField,
	Button,
	FormControlLabel,
	Checkbox,
	Alert,
	Box,
	IconButton,
	InputAdornment,
	Tooltip,
	CircularProgress,
	Stack,
} from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import HubIcon from "@mui/icons-material/Hub";
import ContentPasteIcon from "@mui/icons-material/ContentPaste";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import {
	decryptRosterPayload,
	encryptRosterPayload,
	generateDeviceEcdhKeyPair,
	type RosterDeviceEntry,
	formatPairCode,
	sanitisePairCode,
} from "../utils/cryptoUtils";
import {
	applyIncomingRosterUpdate,
	getDefaultDeviceName,
	getStoredDispatchDeviceKey,
	saveDispatchDeviceKey,
	saveDispatchSession,
	type DispatchSession,
} from "../utils/dispatchStorage";
import { claimPairCode, syncRoster } from "../services/dispatchApi";


export interface JoinNetworkModalProps {
	open: boolean;
	onClose: () => void;
	onJoined: (session: DispatchSession) => void;
	onRateLimited?: () => void;
	onUnauthorised?: () => void;
	isConfigLoaded?: boolean;
	isDispatchSupported?: boolean;
}

export const JoinNetworkModal: React.FC<JoinNetworkModalProps> = ({
	open,
	onClose,
	onJoined,
	onRateLimited,
	onUnauthorised,
	isConfigLoaded = true,
	isDispatchSupported = true,
}) => {
	const [pairCodeDigits, setPairCodeDigits] = useState("");
	const [deviceName, setDeviceName] = useState(() => getDefaultDeviceName());
	const [remember, setRemember] = useState(false);
	const [isSubmitting, setIsSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const resetAndClose = () => {
		setPairCodeDigits("");
		setDeviceName((prev) => prev.trim() || getDefaultDeviceName());
		setRemember(false);
		setError(null);
		onClose();
	};

	const handleCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		const digits = sanitisePairCode(e.target.value);
		setPairCodeDigits(digits);
		if (error) {
			setError(null);
		}
	};

	const handlePasteCode = async () => {
		if (!navigator.clipboard?.readText) {
			setError("Clipboard access is not available in this browser.");
			return;
		}

		try {
			const text = await navigator.clipboard.readText();
			const match =
				text.match(/\b(\d{3})[-\s]?(\d{3})\b/) || text.match(/(\d{6})/);
			const extracted = match
				? match[1] + (match[2] ?? "")
				: sanitisePairCode(text);

			if (extracted.length === 6) {
				setPairCodeDigits(extracted);
				setError(null);
			} else {
				setError("No valid 6-digit pairing code found on the clipboard.");
			}
		} catch {
			setError("Unable to read from clipboard. Please enter the code manually.");
		}
	};

	const handleSubmit = async (e?: React.FormEvent) => {
		if (e) {
			e.preventDefault();
		}

		if (
			pairCodeDigits.length !== 6 ||
			!deviceName.trim() ||
			isSubmitting
		) {
			return;
		}

		setIsSubmitting(true);
		setError(null);

		try {
			const uniqueDeviceId =
				typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
					? crypto.randomUUID()
					: `browser_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

			let deviceKey = getStoredDispatchDeviceKey();
			if (!deviceKey && typeof crypto !== "undefined" && Boolean(crypto.subtle)) {
				try {
					const generated = await generateDeviceEcdhKeyPair();
					deviceKey = {
						publicKeyBase64: generated.publicKeySpkiBase64,
						privateKeyPkcs8Base64: generated.privateKeyPkcs8Base64,
					};
				} catch {
					// Proceed without an asymmetric device key when Web Crypto is unavailable
				}
			}

			if (deviceKey) {
				saveDispatchDeviceKey(
					deviceKey.publicKeyBase64,
					deviceKey.privateKeyPkcs8Base64,
					remember,
				);
			}

			const result = await claimPairCode(pairCodeDigits, {
				deviceId: uniqueDeviceId,
				deviceName: deviceName.trim(),
				...(deviceKey?.publicKeyBase64
					? { devicePublicKey: deviceKey.publicKeyBase64 }
					: {}),
				platform: "browser",
			});

			if (result.ok) {
				const session = saveDispatchSession(
					result.channelHash,
					deviceName,
					remember,
					uniqueDeviceId,
				);
				const selfEntry: RosterDeviceEntry = {
					deviceId: uniqueDeviceId,
					name: deviceName.trim(),
					status: "active",
					updatedAt: Date.now(),
					platform: "browser",
					isTransient: !remember,
					...(deviceKey?.publicKeyBase64
						? { publicKey: deviceKey.publicKeyBase64 }
						: {}),
				};
				let bootstrappedRoster: RosterDeviceEntry[] = [selfEntry];
				if (result.encryptedPayload) {
					try {
						const initialRoster = await decryptRosterPayload(
							result.encryptedPayload,
							result.channelHash,
						);
						bootstrappedRoster = [...initialRoster, selfEntry];
					} catch {
						// Ignore malformed or undecryptable optional bootstrap payload
					}
				}
				applyIncomingRosterUpdate(bootstrappedRoster);
				if (bootstrappedRoster.length > 1) {
					void (async () => {
						try {
							const encrypted = await encryptRosterPayload(
								bootstrappedRoster,
								result.channelHash,
							);
							const targets = bootstrappedRoster
								.filter((entry) => entry.deviceId !== uniqueDeviceId && entry.status === "active")
								.map((entry) => ({
									targetDeviceId: entry.deviceId,
									targetDeviceName: entry.name,
									encryptedPayload: encrypted,
								}));
							if (targets.length > 0) {
								await syncRoster(result.channelHash, targets);
							}
						} catch {
							// Best-effort initial roster broadcast
						}
					})();
				}
				onJoined(session);
				resetAndClose();
				return;
			}

			if (result.status === 401) {
				onUnauthorised?.();
				resetAndClose();
				return;
			}

			if (result.status === 429) {
				onRateLimited?.();
			}

			setError(result.message);
		} catch {
			setError("An unexpected error occurred while joining the Dispatch Network.");
		} finally {
			setIsSubmitting(false);
		}
	};

	const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
		if (e.nativeEvent.isComposing || e.keyCode === 229) {
			return;
		}
		if (e.key === "Enter" && pairCodeDigits.length === 6 && deviceName.trim() && !isSubmitting) {
			e.preventDefault();
			void handleSubmit();
		}
	};

	return (
		<Dialog
			open={open}
			onClose={isSubmitting ? undefined : resetAndClose}
			maxWidth="xs"
			fullWidth
			slotProps={{
				paper: {
					sx: { bgcolor: "background.paper" },
				},
			}}
		>
			{!isConfigLoaded ? (
				<>
					<DialogTitle
						sx={{
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
							pb: 1,
						}}
					>
						<Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
							<HubIcon color="primary" />
							<Typography variant="h6" component="span" sx={{ fontWeight: 700 }}>
								Join Dispatch Network
							</Typography>
						</Box>
						<IconButton
							onClick={resetAndClose}
							size="small"
							aria-label="close"
						>
							<CloseIcon fontSize="small" />
						</IconButton>
					</DialogTitle>
					<DialogContent dividers sx={{ borderColor: "divider" }}>
						<Box
							sx={{
								display: "flex",
								flexDirection: "column",
								alignItems: "center",
								justifyContent: "center",
								py: 3,
								gap: 1.5,
							}}
						>
							<CircularProgress size={28} />
							<Typography variant="body2" color="text.secondary">
								Checking server capabilities...
							</Typography>
						</Box>
					</DialogContent>
					<DialogActions sx={{ p: 2 }}>
						<Button onClick={resetAndClose} color="inherit">
							Close
						</Button>
					</DialogActions>
				</>
			) : !isDispatchSupported ? (
				<>
					<DialogTitle
						sx={{
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
							pb: 1,
						}}
					>
						<Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
							<HubIcon color="primary" />
							<Typography variant="h6" component="span" sx={{ fontWeight: 700 }}>
								Dispatch Network
							</Typography>
						</Box>
						<IconButton
							onClick={resetAndClose}
							size="small"
							aria-label="close"
						>
							<CloseIcon fontSize="small" />
						</IconButton>
					</DialogTitle>
					<DialogContent dividers sx={{ borderColor: "divider" }}>
						<Stack spacing={2}>
							<Typography variant="body2" color="text.secondary">
								The <strong>Dispatch Network</strong> is not enabled on this
								Chuck server. Upgrade to <strong>Chuck Pro</strong> to link
								your personal devices with a 6-digit pairing code and route
								drops directly into a chosen device&apos;s Catch Queue in real
								time—without typing a PIN.
							</Typography>
							<Typography variant="body2" color="text.secondary">
								Standard 4-digit PIN, QR code, and Quick-Catch transfers remain
								fully available on this instance.
							</Typography>
						</Stack>
					</DialogContent>
					<DialogActions sx={{ p: 2, gap: 1 }}>
						<Button onClick={resetAndClose} color="inherit">
							Close
						</Button>
						<Button
							component="a"
							href="https://chuck.thorroldfox.com"
							target="_blank"
							rel="noopener noreferrer"
							variant="contained"
							color="primary"
							endIcon={<OpenInNewIcon fontSize="small" />}
							sx={{ fontWeight: 700 }}
						>
							Learn about Chuck Pro
						</Button>
					</DialogActions>
				</>
			) : (
				<form onSubmit={handleSubmit} noValidate>
				<DialogTitle
					sx={{
						display: "flex",
						alignItems: "center",
						justifyContent: "space-between",
						pb: 1,
					}}
				>
					<Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
						<HubIcon color="primary" />
						<Typography variant="h6" component="span" sx={{ fontWeight: 700 }}>
							Join Dispatch Network
						</Typography>
					</Box>
					<IconButton
						onClick={resetAndClose}
						size="small"
						disabled={isSubmitting}
						aria-label="close"
					>
						<CloseIcon fontSize="small" />
					</IconButton>
				</DialogTitle>

				<DialogContent dividers sx={{ borderColor: "divider" }}>
					<Stack spacing={2.5}>
						<Typography variant="body2" color="text.secondary">
							Enter the ephemeral 6-digit pairing code displayed on your
							companion app to link this browser to your personal Dispatch
							Network.
						</Typography>

						{error && (
							<Alert severity="error" role="alert">
								{error}
							</Alert>
						)}

						<TextField
							fullWidth
							autoFocus
							required
							id="dispatch-pair-code"
							name="pairCode"
							label="6-Digit Pairing Code"
							placeholder="000-000"
							value={formatPairCode(pairCodeDigits)}
							onChange={handleCodeChange}
							onKeyDown={handleKeyDown}
							disabled={isSubmitting}
							slotProps={{
								htmlInput: {
									inputMode: "numeric",
									pattern: "[0-9\\-]*",
									maxLength: 7,
									autoComplete: "one-time-code",
									autoCorrect: "off",
									autoCapitalize: "off",
									spellCheck: false,
									enterKeyHint: "go",
									style: {
										textAlign: "center",
										fontSize: "1.35rem",
										letterSpacing: "0.3rem",
										fontWeight: 700,
									},
								},
								input: {
									endAdornment: (
										<InputAdornment position="end">
											<Tooltip title="Paste 6-digit code from clipboard">
												<span>
													<IconButton
														onClick={handlePasteCode}
														edge="end"
														size="small"
														disabled={isSubmitting}
														aria-label="paste pairing code from clipboard"
													>
														<ContentPasteIcon fontSize="small" />
													</IconButton>
												</span>
											</Tooltip>
										</InputAdornment>
									),
								},
							}}
						/>

						<TextField
							fullWidth
							required
							id="dispatch-device-name"
							name="deviceName"
							label="Device Name"
							helperText="Identifies this browser when sending or receiving targeted drops."
							value={deviceName}
							onChange={(e) => setDeviceName(e.target.value.slice(0, 64))}
							disabled={isSubmitting}
							slotProps={{
								htmlInput: {
									maxLength: 64,
									autoCorrect: "off",
									autoCapitalize: "words",
									spellCheck: false,
									enterKeyHint: "done",
								},
							}}
						/>

						<Box>
							<FormControlLabel
								control={
									<Checkbox
										checked={remember}
										onChange={(e) => setRemember(e.target.checked)}
										color="primary"
										size="small"
										disabled={isSubmitting}
									/>
								}
								label={
									<Typography variant="body2" sx={{ fontWeight: 500 }}>
										Stay paired on this device
									</Typography>
								}
							/>
							<Typography
								variant="caption"
								color="text.secondary"
								sx={{ display: "block", pl: 3.5, mt: -0.5 }}
							>
								By default, closing this browser tab automatically unlinks your
								session.
							</Typography>

							{remember && (
								<Alert
									severity="error"
									variant="outlined"
									sx={{ mt: 1.5, fontWeight: 600 }}
								>
									<strong>Security Warning:</strong> Do not enable persistent
									pairing on public, school, or shared computers. Anyone using
									this browser will remain linked to your Dispatch Network.
								</Alert>
							)}
						</Box>
					</Stack>
				</DialogContent>

				<DialogActions sx={{ p: 2, gap: 1 }}>
					<Button
						onClick={resetAndClose}
						color="inherit"
						disabled={isSubmitting}
					>
						Cancel
					</Button>
					<Button
						type="submit"
						variant="contained"
						color="primary"
						disabled={
							pairCodeDigits.length !== 6 ||
							!deviceName.trim() ||
							isSubmitting
						}
						startIcon={
							isSubmitting ? (
								<CircularProgress size={18} color="inherit" />
							) : null
						}
						sx={{ fontWeight: 700, px: 3 }}
					>
						{isSubmitting ? "Joining..." : "Join Network"}
					</Button>
				</DialogActions>
			</form>
			)}
		</Dialog>
	);
};
