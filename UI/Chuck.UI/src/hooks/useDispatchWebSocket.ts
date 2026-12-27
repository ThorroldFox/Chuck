/**
 * React hook managing the real-time WebSocket relay connection to `/ws/v1/dispatch`.
 * Handles automatic exponential backoff reconnection, periodic heartbeat pings,
 * ACK-gated encrypted device roster synchronisation, and missed drop synchronisation upon connection establishment.
 */

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
	acknowledgeRekey,
	acknowledgeRosterUpdate,
	fetchMissedMessages,
	type DispatchEventMessage,
	type RosterUpdateEnvelope,
	type TargetedDropSummary,
} from "../services/dispatchApi";
import {
	decryptPairwisePayload,
	decryptRosterPayload,
	getActiveTargetDevices,
	importPrivateKeyPkcs8,
	type RosterDeviceEntry,
} from "../utils/cryptoUtils";
import {
	applyIncomingRosterUpdate,
	clearStoredDispatchSession,
	getStoredDeviceRoster,
	getStoredDispatchDeviceKey,
	getStoredDispatchSession,
	isDispatchRemembered,
	saveDispatchSession,
} from "../utils/dispatchStorage";
import { getStoredPasscode } from "../utils/passcodeUtils";

const HEARTBEAT_INTERVAL_MS = 30000;
const BASE_RECONNECT_DELAY_MS = 1000;
const MAX_RECONNECT_DELAY_MS = 30000;
const POLICY_VIOLATION_CLOSE_CODE = 1008;

export interface UseDispatchWebSocketOptions {
	channelHash: string | null;
	deviceName: string | null;
	enabled?: boolean;
	onDropArrived?: (drop: TargetedDropSummary) => void;
	onDropCaught?: (pin: number, targetDevice?: string) => void;
	onDropCancelled?: (pin: number, targetDevice?: string) => void;
	onMissedMessagesSynced?: (drops: TargetedDropSummary[]) => void;
	onChannelRekeyed?: () => void;
	onDeviceRevoked?: () => void;
}

export interface UseDispatchWebSocketResult {
	isConnected: boolean;
	connectedDevices: string[];
	targetableDevices: string[];
	disconnect: () => void;
}

export function buildDispatchWebSocketUrl(
	channelHash: string,
	deviceName: string,
	deviceId?: string | null,
	publicKey?: string | null,
	platform?: string | null,
): string {
	const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
	const params = new URLSearchParams({
		channel: channelHash.trim().toLowerCase(),
		deviceId: (deviceId || deviceName).trim(),
		deviceName: deviceName.trim(),
	});

	if (publicKey) {
		params.set("publicKey", publicKey.trim());
	}
	if (platform) {
		params.set("platform", platform.trim().toLowerCase());
	}

	const passcode = getStoredPasscode();
	if (passcode) {
		params.set("passcode", passcode);
	}

	return `${protocol}//${window.location.host}/ws/v1/dispatch?${params.toString()}`;
}

export function useDispatchWebSocket({
	channelHash,
	deviceName,
	enabled = true,
	onDropArrived,
	onDropCaught,
	onDropCancelled,
	onMissedMessagesSynced,
	onChannelRekeyed,
	onDeviceRevoked,

}: UseDispatchWebSocketOptions): UseDispatchWebSocketResult {
	const [isConnected, setIsConnected] = useState(false);
	const [connectedDevices, setConnectedDevices] = useState<string[]>([]);
	const [rosterDevices, setRosterDevices] = useState<RosterDeviceEntry[]>(() =>
		getStoredDeviceRoster(),
	);

	const wsRef = useRef<WebSocket | null>(null);
	const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const heartbeatIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
	const manualCloseRef = useRef(false);

	// Keep callback refs fresh without forcing WebSocket teardown on parent re-renders
	const callbacksRef = useRef({
		onDropArrived,
		onDropCaught,
		onDropCancelled,
		onMissedMessagesSynced,
		onChannelRekeyed,
		onDeviceRevoked,

	
	});

	useEffect(() => {
		callbacksRef.current = {
			onDropArrived,
			onDropCaught,
			onDropCancelled,
			onMissedMessagesSynced,
			onChannelRekeyed,
			onDeviceRevoked,

		
		};
	}, [
		onDropArrived,
		onDropCaught,
		onDropCancelled,
		onMissedMessagesSynced,
		onChannelRekeyed,
		onDeviceRevoked,

	
	]);

	const clearTimers = useCallback(() => {
		if (reconnectTimeoutRef.current !== null) {
			clearTimeout(reconnectTimeoutRef.current);
			reconnectTimeoutRef.current = null;
		}
		if (heartbeatIntervalRef.current !== null) {
			clearInterval(heartbeatIntervalRef.current);
			heartbeatIntervalRef.current = null;
		}
	}, []);

	const disconnect = useCallback(() => {
		manualCloseRef.current = true;
		clearTimers();
		if (wsRef.current) {
			try {
				wsRef.current.close(1000, "Client disconnected");
			} catch {
				// Ignore errors when closing socket
			}
			wsRef.current = null;
		}
		setIsConnected(false);
		setConnectedDevices([]);
	}, [clearTimers]);

	useEffect(() => {
		if (!enabled || !channelHash || !deviceName) {
			clearTimers();
			if (wsRef.current) {
				try {
					wsRef.current.close(1000, "Session inactive");
				} catch {
					// Ignore close errors
				}
				wsRef.current = null;
			}
			return;
		}

		let isUnmounted = false;
		let reconnectAttempt = 0;
		manualCloseRef.current = false;

		const handleRosterEnvelope = async (envelope: RosterUpdateEnvelope) => {
			if (
				isUnmounted ||
				manualCloseRef.current ||
				!envelope.messageId ||
				!envelope.encryptedPayload
			) {
				return;
			}

			if (
				(envelope.targetDeviceId &&
				getStoredDispatchSession()?.deviceId &&
				envelope.targetDeviceId.trim().toLowerCase() !==
					getStoredDispatchSession()?.deviceId?.trim().toLowerCase()) ||
				(envelope.targetDeviceName &&
				envelope.targetDeviceName.trim().toLowerCase() !==
					deviceName.trim().toLowerCase())
			) {
				return;
			}

			try {
				const decrypted = await decryptRosterPayload(
					envelope.encryptedPayload,
					channelHash,
				);
				if (isUnmounted || manualCloseRef.current) {
					return;
				}
				const merged = applyIncomingRosterUpdate(decrypted);
				setRosterDevices(merged);

				const currentSession = getStoredDispatchSession();
				const selfIdLower = currentSession?.deviceId?.trim().toLowerCase();
				const selfNameLower = deviceName.trim().toLowerCase();
				const selfEntry = merged.find((r) =>
					selfIdLower
						? r.deviceId.trim().toLowerCase() === selfIdLower
						: r.name.trim().toLowerCase() === selfNameLower ||
							r.deviceId.trim().toLowerCase() === selfNameLower,
				);
				if (selfEntry && selfEntry.status === "revoked") {
					clearStoredDispatchSession();
					if (callbacksRef.current.onDeviceRevoked) {
						callbacksRef.current.onDeviceRevoked();
					} else {
						callbacksRef.current.onChannelRekeyed?.();
					}
					return;
				}

				// Only after decrypting and committing to local storage do we send the ACK to shred the envelope on the server
				const ackDeviceId = currentSession?.deviceId || deviceName;
				await acknowledgeRosterUpdate(
					channelHash,
					ackDeviceId,
					envelope.messageId,
				);
			} catch {
				// Leave envelope unacknowledged if decryption fails
			}
		};

		const connect = () => {
			if (isUnmounted || manualCloseRef.current) {
				return;
			}

			clearTimers();

			let socket: WebSocket;
			try {
				const storedKey = getStoredDispatchDeviceKey();
				const session = getStoredDispatchSession();
				const url = buildDispatchWebSocketUrl(
					channelHash,
					deviceName,
					session?.deviceId,
					storedKey?.publicKeyBase64,
					"browser",
				);
				socket = new WebSocket(url);
			} catch {
				scheduleReconnect();
				return;
			}

			wsRef.current = socket;

			socket.onopen = () => {
				if (isUnmounted || manualCloseRef.current) {
					return;
				}

				reconnectAttempt = 0;
				setIsConnected(true);
				setRosterDevices(getStoredDeviceRoster());

				// Synchronise any targeted drops and pending roster update queued while offline
				const currentSession = getStoredDispatchSession();
				const targetId = currentSession?.deviceId || deviceName;
				void fetchMissedMessages(channelHash, targetId).then((res) => {
					if (!isUnmounted && !manualCloseRef.current && res.ok) {
						callbacksRef.current.onMissedMessagesSynced?.(res.drops);
						if (res.rosterUpdate) {
							void handleRosterEnvelope(res.rosterUpdate);
						}
					}
				});

				// Periodic keepalive ping
				heartbeatIntervalRef.current = setInterval(() => {
					if (socket.readyState === WebSocket.OPEN) {
						try {
							socket.send(JSON.stringify({ type: "ping" }));
						} catch {
							// Socket closure will be handled by onclose
						}
					}
				}, HEARTBEAT_INTERVAL_MS);
			};

			socket.onmessage = (event: MessageEvent) => {
				if (isUnmounted || typeof event.data !== "string") {
					return;
				}

				try {
					const message = JSON.parse(event.data) as DispatchEventMessage;
					if (!message || typeof message.type !== "string") {
						return;
					}

					switch (message.type) {
						case "devices_list":
						case "device_joined":
						case "device_left": {
							const hasDeviceDetails = Array.isArray(message.deviceDetails);
							const hasLegacyDevices = Array.isArray(message.devices);
							if (hasDeviceDetails || hasLegacyDevices) {
								const onlineNames = hasDeviceDetails
									? message.deviceDetails!
											.map((detail) => detail.deviceName?.trim())
											.filter((name): name is string => Boolean(name))
									: message.devices!
											.map((name) => name.trim())
											.filter(Boolean);

								setConnectedDevices(onlineNames);

								const currentRoster = getStoredDeviceRoster();
								const currentSession = getStoredDispatchSession();
								const storedKey = getStoredDispatchDeviceKey();
								const selfId = currentSession?.deviceId?.trim() || deviceName.trim();
								const selfIdLower = selfId.toLowerCase();
								const selfNameLower = deviceName.trim().toLowerCase();
								const newEntries: RosterDeviceEntry[] = [];
								const hasSelf = currentRoster.some((r) =>
									currentSession?.deviceId
										? r.deviceId.trim().toLowerCase() === selfIdLower
										: r.name.trim().toLowerCase() === selfNameLower ||
											r.deviceId.trim().toLowerCase() === selfNameLower,
								);
								if (!hasSelf && deviceName) {
									newEntries.push({
										deviceId: selfId,
										name: deviceName.trim(),
										status: "active",
										updatedAt: Date.now(),
										platform: "browser",
										isTransient: !isDispatchRemembered(),
										...(storedKey?.publicKeyBase64
											? { publicKey: storedKey.publicKeyBase64 }
											: {}),
									});
								}
								if (hasDeviceDetails) {
									for (const detail of message.deviceDetails!) {
										const trimmedName = detail.deviceName?.trim();
										const trimmedId = detail.deviceId?.trim();
										if (!trimmedName) {
											continue;
										}
										const detailIdLower = trimmedId?.toLowerCase();
										const detailNameLower = trimmedName.toLowerCase();
										const isSelf = currentSession?.deviceId
											? detailIdLower === selfIdLower
											: detailNameLower === selfNameLower;
										if (isSelf) {
											continue;
										}
										const existing = currentRoster.find(
											(r) =>
												(detailIdLower &&
													r.deviceId.trim().toLowerCase() === detailIdLower) ||
												(!detailIdLower &&
													r.name.trim().toLowerCase() === detailNameLower),
										);
										if (
											!existing ||
											(existing.status !== "revoked" &&
												((!existing.publicKey && detail.publicKey) ||
													existing.name.trim() !== trimmedName))
										) {
											newEntries.push({
												deviceId: trimmedId || trimmedName,
												name: trimmedName,
												status: "active",
												updatedAt: Date.now(),
												platform: detail.platform || "browser",
												...(detail.publicKey
													? { publicKey: detail.publicKey }
													: {}),
											});
										}
									}
								} else if (hasLegacyDevices) {
									for (const onlineName of onlineNames) {
										const lower = onlineName.toLowerCase();
										if (lower === selfNameLower) {
											continue;
										}
										const alreadyKnown = currentRoster.some(
											(r) =>
												r.name.trim().toLowerCase() === lower ||
												r.deviceId.trim().toLowerCase() === lower,
										);
										if (!alreadyKnown) {
											newEntries.push({
												deviceId: onlineName,
												name: onlineName,
												status: "active",
												updatedAt: Date.now(),
											});
										}
									}
								}
								if (newEntries.length > 0) {
									const merged = applyIncomingRosterUpdate(newEntries);
									setRosterDevices(merged);
								}
							}
							break;
						}

						case "drop_arrived":
							if (message.drop) {
								const currentSession = getStoredDispatchSession();
								const localDeviceId = currentSession?.deviceId?.trim().toLowerCase();
								const localDeviceName = deviceName.trim().toLowerCase();
								const targetDeviceId = message.drop.targetDeviceId?.trim().toLowerCase();
								const targetDevice = message.targetDevice?.trim().toLowerCase() || message.drop.targetDevice?.trim().toLowerCase();

								const isAddressedToSelf = targetDeviceId
									? (localDeviceId ? targetDeviceId === localDeviceId : targetDeviceId === localDeviceName)
									: (!targetDevice || targetDevice === localDeviceName);

								if (isAddressedToSelf) {
									const currentRoster = getStoredDeviceRoster();
									const senderId = message.drop.senderDeviceId?.trim().toLowerCase();
									const senderName = message.drop.senderDevice?.trim().toLowerCase();
									const isSenderRevoked = currentRoster.some(
										(r) =>
											(senderId && r.deviceId.trim().toLowerCase() === senderId && r.status === "revoked") ||
											(senderName && r.name.trim().toLowerCase() === senderName && r.status === "revoked"),
									);
									if (!isSenderRevoked) {
										callbacksRef.current.onDropArrived?.(message.drop);
									}
								}
							}
							break;

						case "drop_caught":
							if (typeof message.pin === "number") {
								callbacksRef.current.onDropCaught?.(
									message.pin,
									message.targetDevice,
								);
							}
							break;

						case "drop_cancelled":
							if (typeof message.pin === "number") {
								callbacksRef.current.onDropCancelled?.(
									message.pin,
									message.targetDevice,
								);
							}
							break;

						case "roster_update":
							if (message.rosterUpdate) {
								void handleRosterEnvelope(message.rosterUpdate);
							}
							break;

						case "channel_rekeyed": {
							const currentSession = getStoredDispatchSession();
							const localDeviceId = currentSession?.deviceId?.trim().toLowerCase();
							const localDeviceName = deviceName.trim().toLowerCase();
							const targetDeviceId = message.targetDeviceId?.trim().toLowerCase() || message.deviceId?.trim().toLowerCase();
							const targetDevice = message.targetDevice?.trim().toLowerCase() || message.deviceName?.trim().toLowerCase();

							const isAddressedToSelf = targetDeviceId
								? (localDeviceId ? targetDeviceId === localDeviceId : targetDeviceId === localDeviceName)
								: (!targetDevice || targetDevice === localDeviceName);

							if (
								message.encryptedPayload &&
								message.senderPublicKey &&
								isAddressedToSelf
							) {
								void (async () => {
									try {
										const storedKey = getStoredDispatchDeviceKey();
										if (!storedKey) {
											return;
										}
										const localPrivateKey = await importPrivateKeyPkcs8(
											storedKey.privateKeyPkcs8Base64,
										);
										interface MigrationPayload {
											newChannelHash: string;
										}
										const migration =
											await decryptPairwisePayload<MigrationPayload>(
												message.encryptedPayload!,
												localPrivateKey,
												message.senderPublicKey!,
											);
										if (migration && migration.newChannelHash) {
											const activeSession = getStoredDispatchSession();
											saveDispatchSession(
												migration.newChannelHash,
												deviceName,
												isDispatchRemembered(),
												activeSession?.deviceId,
											);
											await acknowledgeRekey(channelHash, activeSession?.deviceId || deviceName, deviceName);
											callbacksRef.current.onChannelRekeyed?.();
										}
									} catch {
										// Ignore failed rekey migration decryption
									}
								})();
							}
							break;
						}

						default:
							break;
					}
				} catch {
					// Ignore malformed non-JSON messages
				}
			};

			socket.onclose = (event: CloseEvent) => {
				if (heartbeatIntervalRef.current !== null) {
					clearInterval(heartbeatIntervalRef.current);
					heartbeatIntervalRef.current = null;
				}

				if (isUnmounted) {
					return;
				}

				setIsConnected(false);
				setConnectedDevices([]);

				// Close code 1008 (PolicyViolation) indicates this device was explicitly revoked from the network
				if (event.code === POLICY_VIOLATION_CLOSE_CODE) {
					manualCloseRef.current = true;
					clearStoredDispatchSession();
					if (callbacksRef.current.onDeviceRevoked) {
						callbacksRef.current.onDeviceRevoked();
					} else {
						callbacksRef.current.onChannelRekeyed?.();
					}
					return;
				}

				if (!manualCloseRef.current) {
					scheduleReconnect();
				}
			};

			socket.onerror = () => {
				// Browser automatically triggers onclose after onerror
			};
		};

		const scheduleReconnect = () => {
			if (isUnmounted || manualCloseRef.current) {
				return;
			}
			const delay = Math.min(
				BASE_RECONNECT_DELAY_MS * Math.pow(2, reconnectAttempt),
				MAX_RECONNECT_DELAY_MS,
			);
			reconnectAttempt += 1;
			reconnectTimeoutRef.current = setTimeout(connect, delay);
		};

		const handleBeforeUnload = () => {
			if (!isDispatchRemembered() && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
				try {
					wsRef.current.close(1000, "Browser tab closed");
				} catch {
					// Ignore close errors
				}
			}
		};

		window.addEventListener("beforeunload", handleBeforeUnload);

		connect();

		return () => {
			window.removeEventListener("beforeunload", handleBeforeUnload);
			isUnmounted = true;
			clearTimers();
			if (wsRef.current) {
				try {
					wsRef.current.close(1000, "Component unmounted");
				} catch {
					// Ignore close errors
				}
				wsRef.current = null;
			}
		};
	}, [channelHash, deviceName, enabled, clearTimers]);

	const isActive = Boolean(enabled && channelHash && deviceName);
	const activeConnectedDevices = useMemo(
		() => (isActive ? connectedDevices : []),
		[isActive, connectedDevices],
	);
	const targetableDevices = useMemo(
		() =>
			isActive
				? getActiveTargetDevices(
						rosterDevices,
						activeConnectedDevices,
						deviceName,
					)
				: [],
		[isActive, rosterDevices, activeConnectedDevices, deviceName],
	);

	return {
		isConnected: isActive ? isConnected : false,
		connectedDevices: activeConnectedDevices,
		targetableDevices,
		disconnect,
	};
}
