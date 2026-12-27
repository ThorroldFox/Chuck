/**
 * Storage utilities for managing Dispatch Network browser pairing sessions and client-owned CRDT device rosters.
 *
 * By default, credentials and rosters live strictly in volatile `sessionStorage` so closing the browser tab
 * unlinks the workstation automatically. Users on trusted personal hardware can opt into
 * `localStorage` persistence ("Stay paired on this device").
 */

import {
	isValidChannelHash,
	mergeDeviceRoster,
	type RosterDeviceEntry,
} from "./cryptoUtils";

const SESSION_KEY = "chuck_dispatch_session";
const LOCAL_KEY = "chuck_dispatch_session";
const ROSTER_SESSION_KEY = "chuck_dispatch_roster";
const ROSTER_LOCAL_KEY = "chuck_dispatch_roster";
const DEVICE_KEY_SESSION_KEY = "chuck_dispatch_device_key";
const DEVICE_KEY_LOCAL_KEY = "chuck_dispatch_device_key";
const MAX_DEVICE_NAME_LENGTH = 64;

export interface DispatchSession {
	channelHash: string;
	deviceName: string;
	deviceId: string;
	remembered: boolean;
	devicePublicKey?: string;
	devicePrivateKeyPkcs8?: string;
}

/**
 * Infers a friendly default device name from the browser user agent string.
 */
export function getDefaultDeviceName(): string {
	if (typeof navigator === "undefined" || !navigator.userAgent) {
		return "Web Browser";
	}

	const ua = navigator.userAgent;

	let browser = "Browser";
	if (/Edg\//i.test(ua)) {
		browser = "Edge";
	} else if (/OPR\/|Opera/i.test(ua)) {
		browser = "Opera";
	} else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) {
		browser = "Chrome";
	} else if (/Firefox\//i.test(ua)) {
		browser = "Firefox";
	} else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) {
		browser = "Safari";
	}

	let os = "";
	if (/Windows/i.test(ua)) {
		os = "Windows";
	} else if (/Android/i.test(ua)) {
		os = "Android";
	} else if (/iPhone|iPad|iPod/i.test(ua)) {
		os = "iOS";
	} else if (/Mac OS X|Macintosh/i.test(ua)) {
		os = "macOS";
	} else if (/Linux/i.test(ua)) {
		os = "Linux";
	}

	return os ? `${browser} on ${os}` : `Web ${browser}`;
}

/**
 * Sanitises and trims a user-supplied device name, stripping control characters and clamping length.
 *
 * @param rawName - The raw device name input.
 */
export function sanitiseDeviceName(rawName: string): string {
	const cleaned = Array.from(rawName.trim())
		.filter((ch) => {
			const code = ch.charCodeAt(0);
			return code > 31 && code !== 127;
		})
		.join("")
		.trim();

	if (!cleaned) {
		return getDefaultDeviceName();
	}

	return cleaned.slice(0, MAX_DEVICE_NAME_LENGTH);
}

function parseStoredPayload(
	rawJson: string | null,
	remembered: boolean,
): DispatchSession | null {
	if (!rawJson) {
		return null;
	}

	try {
		const parsed = JSON.parse(rawJson) as Partial<DispatchSession>;
		if (
			typeof parsed.channelHash === "string" &&
			isValidChannelHash(parsed.channelHash) &&
			typeof parsed.deviceName === "string" &&
			parsed.deviceName.trim().length > 0 &&
			typeof parsed.deviceId === "string" &&
			parsed.deviceId.trim().length > 0
		) {
			const cleanedName = sanitiseDeviceName(parsed.deviceName);
			return {
				channelHash: parsed.channelHash.trim().toLowerCase(),
				deviceName: cleanedName,
				deviceId: parsed.deviceId.trim(),
				remembered,
			};
		}
	} catch {
		// Corrupted storage payload; ignore and treat as unlinked
	}

	return null;
}

/**
 * Retrieves any active Dispatch Network session from `sessionStorage`, falling back to `localStorage`.
 */
export function getStoredDispatchSession(): DispatchSession | null {
	const sessionEntry = parseStoredPayload(
		sessionStorage.getItem(SESSION_KEY),
		Boolean(localStorage.getItem(LOCAL_KEY)),
	);
	if (sessionEntry) {
		return sessionEntry;
	}

	const localEntry = parseStoredPayload(localStorage.getItem(LOCAL_KEY), true);
	if (localEntry) {
		// Re-hydrate active tab sessionStorage so subsequent reads are uniform
		sessionStorage.setItem(
			SESSION_KEY,
			JSON.stringify({
				channelHash: localEntry.channelHash,
				deviceName: localEntry.deviceName,
				deviceId: localEntry.deviceId,
			}),
		);
		return localEntry;
	}

	return null;
}

/**
 * Determines whether the Dispatch Network session is persisted in `localStorage` ("Stay paired on this device").
 */
export function isDispatchRemembered(): boolean {
	return parseStoredPayload(localStorage.getItem(LOCAL_KEY), true) !== null;
}

/**
 * Saves the Dispatch Network session in `sessionStorage` and optionally persists it to `localStorage`.
 *
 * @param channelHash - The 64-character hex SHA-256 channel hash.
 * @param deviceName - The display name identifying this browser on the channel.
 * @param remember - Whether to persist the pairing across browser restarts.
 * @param deviceId - Optional unique immutable identifier for this browser instance.
 */
export function saveDispatchSession(
	channelHash: string,
	deviceName: string,
	remember: boolean,
	deviceId?: string,
): DispatchSession {
	if (!isValidChannelHash(channelHash)) {
		throw new Error("Invalid Dispatch Network channel hash.");
	}

	const normalisedHash = channelHash.trim().toLowerCase();
	const cleanedName = sanitiseDeviceName(deviceName);
	const resolvedDeviceId =
		deviceId && deviceId.trim().length > 0
			? deviceId.trim()
			: typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
				? crypto.randomUUID()
				: "dev-" + Date.now().toString();

	const serialised = JSON.stringify({
		channelHash: normalisedHash,
		deviceName: cleanedName,
		deviceId: resolvedDeviceId,
	});

	sessionStorage.setItem(SESSION_KEY, serialised);
	if (remember) {
		localStorage.setItem(LOCAL_KEY, serialised);
	} else {
		localStorage.removeItem(LOCAL_KEY);
	}

	return {
		channelHash: normalisedHash,
		deviceName: cleanedName,
		deviceId: resolvedDeviceId,
		remembered: remember,
	};
}

/**
 * Retrieves the locally cached CRDT device roster from `sessionStorage` or `localStorage`.
 */
export function getStoredDeviceRoster(): RosterDeviceEntry[] {
	const raw =
		sessionStorage.getItem(ROSTER_SESSION_KEY) ??
		localStorage.getItem(ROSTER_LOCAL_KEY);
	if (!raw) {
		return [];
	}

	try {
		const parsed = JSON.parse(raw) as unknown;
		if (Array.isArray(parsed)) {
			return mergeDeviceRoster([], parsed as RosterDeviceEntry[]);
		}
	} catch {
		// Ignore corrupted roster storage
	}

	return [];
}

/**
 * Persists a CRDT device roster to `sessionStorage` (and `localStorage` if the session is remembered).
 */
export function saveStoredDeviceRoster(
	roster: RosterDeviceEntry[],
): RosterDeviceEntry[] {
	const normalised = mergeDeviceRoster([], roster);
	const serialised = JSON.stringify(normalised);
	sessionStorage.setItem(ROSTER_SESSION_KEY, serialised);
	if (isDispatchRemembered()) {
		localStorage.setItem(ROSTER_LOCAL_KEY, serialised);
	} else {
		localStorage.removeItem(ROSTER_LOCAL_KEY);
	}
	return normalised;
}

/**
 * Merges an incoming CRDT device roster into the locally stored roster and persists the result.
 */
export function applyIncomingRosterUpdate(
	incomingRoster: RosterDeviceEntry[],
): RosterDeviceEntry[] {
	const current = getStoredDeviceRoster();
	const merged = mergeDeviceRoster(current, incomingRoster);
	return saveStoredDeviceRoster(merged);
}

/**
 * Completely removes all stored Dispatch Network credentials, device keys, and device rosters from both `sessionStorage` and `localStorage`.
 */
export function clearStoredDispatchSession(): void {
	sessionStorage.removeItem(SESSION_KEY);
	localStorage.removeItem(LOCAL_KEY);
	sessionStorage.removeItem(ROSTER_SESSION_KEY);
	localStorage.removeItem(ROSTER_LOCAL_KEY);
	sessionStorage.removeItem(DEVICE_KEY_SESSION_KEY);
	localStorage.removeItem(DEVICE_KEY_LOCAL_KEY);
}

export interface StoredDeviceKey {
	publicKeyBase64: string;
	privateKeyPkcs8Base64: string;
}

/**
 * Persists the device's NIST P-256 ECDH asymmetric keypair in `sessionStorage` (and `localStorage` if remembered).
 */
export function saveDispatchDeviceKey(
	publicKeyBase64: string,
	privateKeyPkcs8Base64: string,
	remember: boolean,
): void {
	const serialised = JSON.stringify({
		publicKeyBase64,
		privateKeyPkcs8Base64,
	});
	sessionStorage.setItem(DEVICE_KEY_SESSION_KEY, serialised);
	if (remember) {
		localStorage.setItem(DEVICE_KEY_LOCAL_KEY, serialised);
	} else {
		localStorage.removeItem(DEVICE_KEY_LOCAL_KEY);
	}
}

/**
 * Retrieves the stored NIST P-256 ECDH asymmetric keypair from `sessionStorage` or `localStorage`.
 */
export function getStoredDispatchDeviceKey(): StoredDeviceKey | null {
	const raw =
		sessionStorage.getItem(DEVICE_KEY_SESSION_KEY) ??
		localStorage.getItem(DEVICE_KEY_LOCAL_KEY);
	if (!raw) {
		return null;
	}

	try {
		const parsed = JSON.parse(raw) as Partial<StoredDeviceKey>;
		if (
			typeof parsed.publicKeyBase64 === "string" &&
			parsed.publicKeyBase64.length > 0 &&
			typeof parsed.privateKeyPkcs8Base64 === "string" &&
			parsed.privateKeyPkcs8Base64.length > 0
		) {
			return {
				publicKeyBase64: parsed.publicKeyBase64,
				privateKeyPkcs8Base64: parsed.privateKeyPkcs8Base64,
			};
		}
	} catch {
		// Ignore corrupted key storage
	}

	return null;
}
