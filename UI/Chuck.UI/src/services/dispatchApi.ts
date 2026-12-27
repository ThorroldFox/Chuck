/**
 * HTTP REST client and contract types for Dispatch Network pairing, ACK-gated roster synchronisation, and Catch Queue lookup.
 */

import { getStoredPasscode } from "../utils/passcodeUtils";
import { sanitisePairCode } from "../utils/cryptoUtils";

export interface TargetedDropFile {
	id: string;
	originalName: string;
	sizeBytes: number;
	contentType: string;
	downloadUrl: string;
	burnUrl: string;
}

export interface TargetedDropSummary {
	pin: number;
	targetDeviceId: string;
	targetDevice: string;
	senderDeviceId?: string;
	senderDevice?: string;
	textPreview: string;
	fileCount: number;
	totalSizeBytes: number;
	files: TargetedDropFile[];
	zipUrl: string;
	burnUrl: string;
	createdAt: string;
	expiresAt: string | null;
}

export interface RosterUpdateEnvelope {
	messageId: string;
	targetDeviceId: string;
	targetDeviceName: string;
	encryptedPayload: string;
	updatedAtUtc: string;
}

export interface DispatchEventMessage {
	type:
		| "devices_list"
		| "device_joined"
		| "device_left"
		| "drop_arrived"
		| "drop_caught"
		| "drop_cancelled"
		| "roster_update"
		| "channel_rekeyed"
		| "pong"
		| string;
	pin?: number;
	targetDevice?: string;
	senderDevice?: string;
	deviceName?: string;
	deviceId?: string;
	publicKey?: string;
	platform?: string;
	devices?: string[];
	targetDeviceId?: string;
	senderDeviceId?: string;
	deviceDetails?: Array<{
		deviceName: string;
		deviceId: string;
		platform?: string;
		publicKey?: string;
	}>;
	drop?: TargetedDropSummary;
	rosterUpdate?: RosterUpdateEnvelope;
	channelHash?: string;
	encryptedPayload?: string;
	senderPublicKey?: string;
}

export type ClaimPairCodeResult =
	| { ok: true; channelHash: string; encryptedPayload?: string }
	| { ok: false; status: number; message: string };

export type FetchMissedMessagesResult =
	| {
			ok: true;
			drops: TargetedDropSummary[];
			rosterUpdate?: RosterUpdateEnvelope | null;
	  }
	| { ok: false; status: number; message: string };

function buildAuthHeaders(includeJsonContentType = false): Record<string, string> {
	const headers: Record<string, string> = {};
	if (includeJsonContentType) {
		headers["Content-Type"] = "application/json";
	}

	const passcode = getStoredPasscode();
	if (passcode) {
		headers["X-Instance-Passcode"] = passcode;
	}

	return headers;
}

/**
 * Claims an ephemeral 6-digit pairing code to resolve the Dispatch Network channel hash.
 *
 * @param pairCode - The 6-digit pairing code (e.g. "845-219" or "845219").
 * @param deviceMetadata - Claiming device metadata (required deviceId and deviceName, plus optional devicePublicKey and platform).
 */
export async function claimPairCode(
	pairCode: string,
	deviceMetadata: {
		deviceId: string;
		deviceName: string;
		devicePublicKey?: string;
		platform?: string;
	},
): Promise<ClaimPairCodeResult> {
	const digits = sanitisePairCode(pairCode);
	if (digits.length !== 6) {
		return {
			ok: false,
			status: 400,
			message: "Pairing code must be a 6-digit number.",
		};
	}

	const deviceId = deviceMetadata.deviceId.trim();
	const deviceName = deviceMetadata.deviceName.trim();
	if (!deviceId || !deviceName) {
		return {
			ok: false,
			status: 400,
			message: "Device identifier and device name are required.",
		};
	}

	try {
		const response = await fetch("/api/v1/dispatch/pair-claim", {
			method: "POST",
			headers: buildAuthHeaders(true),
			body: JSON.stringify({
				code: digits,
				deviceId,
				deviceName,
				...(deviceMetadata.devicePublicKey ? { devicePublicKey: deviceMetadata.devicePublicKey } : {}),
				...(deviceMetadata.platform ? { platform: deviceMetadata.platform } : {}),
			}),
		});

		if (response.ok) {
			const data = (await response.json()) as {
				channelHash?: string;
				encryptedPayload?: string;
			};
			if (data && typeof data.channelHash === "string" && data.channelHash.trim()) {
				return {
					ok: true,
					channelHash: data.channelHash.trim().toLowerCase(),
					...(typeof data.encryptedPayload === "string" &&
					data.encryptedPayload.trim()
						? { encryptedPayload: data.encryptedPayload.trim() }
						: {}),
				};
			}
			return {
				ok: false,
				status: 500,
				message: "Server returned an incomplete pairing response.",
			};
		}

		let serverMessage = "";
		try {
			const errBody = (await response.json()) as { message?: string };
			if (errBody && typeof errBody.message === "string") {
				serverMessage = errBody.message;
			}
		} catch {
			// Ignore non-JSON error responses
		}

		if (response.status === 404) {
			return {
				ok: false,
				status: 404,
				message:
					serverMessage ||
					"Pairing code not found, expired, or locked after too many attempts.",
			};
		}

		if (response.status === 429) {
			return {
				ok: false,
				status: 429,
				message:
					"Too many pairing attempts. Rate limit reached. Please wait a moment before trying again.",
			};
		}

		if (response.status === 401) {
			return {
				ok: false,
				status: 401,
				message: "Instance passcode required or invalid.",
			};
		}

		return {
			ok: false,
			status: response.status,
			message: serverMessage || "Failed to claim pairing code.",
		};
	} catch {
		return {
			ok: false,
			status: 0,
			message: "Network error while contacting the Chuck server.",
		};
	}
}

/**
 * Queries the server for active uncollected targeted drops and any pending encrypted roster update waiting on the channel.
 *
 * @param channelHash - The 64-character hex SHA-256 channel hash.
 * @param deviceName - Optional target device name filter.
 */
export async function fetchMissedMessages(
	channelHash: string,
	deviceId: string,
): Promise<FetchMissedMessagesResult> {
	const params = new URLSearchParams({
		channel: channelHash.trim().toLowerCase(),
		deviceId: deviceId.trim(),
	});

	try {
		const response = await fetch(
			`/api/v1/dispatch/missed-messages?${params.toString()}`,
			{
				method: "GET",
				headers: buildAuthHeaders(false),
			},
		);

		if (response.ok) {
			const data = (await response.json()) as {
				drops?: TargetedDropSummary[];
				rosterUpdate?: RosterUpdateEnvelope | null;
			};
			return {
				ok: true,
				drops: Array.isArray(data?.drops) ? data.drops : [],
				...(data?.rosterUpdate ? { rosterUpdate: data.rosterUpdate } : {}),
			};
		}

		let serverMessage = "";
		try {
			const errBody = (await response.json()) as { message?: string };
			if (errBody && typeof errBody.message === "string") {
				serverMessage = errBody.message;
			}
		} catch {
			// Ignore non-JSON error bodies
		}

		return {
			ok: false,
			status: response.status,
			message: serverMessage || "Failed to retrieve missed messages.",
		};
	} catch {
		return {
			ok: false,
			status: 0,
			message: "Network error while fetching missed messages.",
		};
	}
}

/**
 * Sends an explicit client acknowledgement (`POST /api/v1/dispatch/roster-ack`) after decrypting and persisting
 * a pending roster update envelope so the server permanently shreds the envelope from RAM and disk.
 */
export async function acknowledgeRosterUpdate(
	channelHash: string,
	deviceId: string,
	messageId: string,
): Promise<boolean> {
	try {
		const response = await fetch("/api/v1/dispatch/roster-ack", {
			method: "POST",
			headers: buildAuthHeaders(true),
			body: JSON.stringify({
				channelHash: channelHash.trim().toLowerCase(),
				deviceId: deviceId.trim(),
				messageId: messageId.trim(),
			}),
		});
		return response.ok;
	} catch {
		return false;
	}
}

export interface RosterSyncEnvelopeItem {
	targetDeviceId: string;
	targetDeviceName: string;
	encryptedPayload: string;
}

/**
 * Synchronises encrypted CRDT roster update envelopes to peer devices on the channel.
 *
 * @param channelHash - The 64-character hex SHA-256 channel hash.
 * @param envelopes - List of target devices and their encrypted payloads.
 * @param timeoutMs - Maximum milliseconds to wait before aborting (defaults to 3000ms).
 */
export async function syncRoster(
	channelHash: string,
	envelopes: RosterSyncEnvelopeItem[],
	timeoutMs = 3000,
): Promise<boolean> {
	if (!channelHash || envelopes.length === 0) {
		return false;
	}

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);

	try {
		const response = await fetch("/api/v1/dispatch/roster-sync", {
			method: "POST",
			headers: buildAuthHeaders(true),
			body: JSON.stringify({
				channelHash: channelHash.trim().toLowerCase(),
				envelopes,
			}),
			signal: controller.signal,
		});
		return response.ok;
	} catch {
		return false;
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Acknowledges receipt of a channel migration envelope and marks migration complete on the server.
 */
export async function acknowledgeRekey(
	oldChannelHash: string,
	deviceId: string,
	deviceName: string,
): Promise<boolean> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 10000);

	try {
		const response = await fetch("/api/v1/dispatch/rekey/ack", {
			method: "POST",
			headers: buildAuthHeaders(true),
			body: JSON.stringify({
				oldChannelHash: oldChannelHash.trim().toLowerCase(),
				deviceId: deviceId.trim(),
				deviceName: deviceName.trim(),
			}),
			signal: controller.signal,
		});
		return response.ok;
	} catch {
		return false;
	} finally {
		clearTimeout(timer);
	}
}
