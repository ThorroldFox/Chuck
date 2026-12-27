/**
 * Cryptographic, CRDT roster merging, and formatting utilities for Dispatch Network pairing and channel derivation.
 */

export interface RosterDeviceEntry {
	deviceId: string;
	name: string;
	status: "active" | "revoked";
	updatedAt: number;
	platform?: "browser" | "windows" | "android" | string;
	isTransient?: boolean;
	publicKey?: string;
}

/**
 * Validates whether a string is a canonical 64-character hexadecimal SHA-256 channel hash.
 *
 * @param value - The candidate hash string to validate.
 */
export function isValidChannelHash(value: string | null | undefined): boolean {
	if (!value) {
		return false;
	}
	return /^[0-9a-f]{64}$/i.test(value.trim());
}

/**
 * Computes a lowercase 64-character hexadecimal SHA-256 channel hash from a raw Dispatch Code.
 *
 * @param dispatchCode - The shared Dispatch Code secret.
 */
export async function computeChannelHash(dispatchCode: string): Promise<string> {
	const normalised = dispatchCode.trim();
	if (!normalised) {
		throw new Error("Dispatch code cannot be empty.");
	}

	const encoder = new TextEncoder();
	const data = encoder.encode(normalised);
	const digestBuffer = await crypto.subtle.digest("SHA-256", data);
	const byteArray = Array.from(new Uint8Array(digestBuffer));
	return byteArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Strips all non-numeric characters from a pairing code input and clamps it to 6 digits.
 *
 * @param raw - The raw user input or pasted text.
 */
export function sanitisePairCode(raw: string): string {
	return raw.replace(/\D/g, "").slice(0, 6);
}

/**
 * Formats a numeric pairing code string with a central hyphen (e.g. "845-219") for readability.
 *
 * @param raw - The raw or sanitised numeric string.
 */
export function formatPairCode(raw: string): string {
	const digits = sanitisePairCode(raw);
	if (digits.length <= 3) {
		return digits;
	}
	return `${digits.slice(0, 3)}-${digits.slice(3)}`;
}

/**
 * Merges two CRDT device roster lists using Last-Write-Wins (LWW-Element-Set) semantics by `updatedAt` timestamp.
 *
 * @param localRoster - The currently stored local roster entries.
 * @param incomingRoster - The newly decrypted incoming roster entries.
 */
export function mergeDeviceRoster(
	localRoster: RosterDeviceEntry[],
	incomingRoster: RosterDeviceEntry[],
): RosterDeviceEntry[] {
	const byId = new Map<string, RosterDeviceEntry>();

	const upsert = (entry: RosterDeviceEntry) => {
		if (!entry || typeof entry.deviceId !== "string" || !entry.deviceId.trim() || typeof entry.name !== "string" || !entry.name.trim()) {
			return;
		}

		const idKey = entry.deviceId.trim().toLowerCase();
		const normalisedEntry: RosterDeviceEntry = {
			deviceId: entry.deviceId.trim(),
			name: entry.name.trim(),
			status: entry.status === "revoked" ? "revoked" : "active",
			updatedAt:
				typeof entry.updatedAt === "number" && Number.isFinite(entry.updatedAt)
					? entry.updatedAt
					: 0,
			...(entry.platform ? { platform: entry.platform.trim().toLowerCase() } : {}),
			...(typeof entry.isTransient === "boolean" ? { isTransient: entry.isTransient } : {}),
			...(entry.publicKey ? { publicKey: entry.publicKey.trim() } : {}),
		};

		const existing = byId.get(idKey);
		if (!existing || normalisedEntry.updatedAt >= existing.updatedAt) {
			if (!normalisedEntry.platform && existing?.platform) {
				normalisedEntry.platform = existing.platform;
			}
			if (!normalisedEntry.publicKey && existing?.publicKey) {
				normalisedEntry.publicKey = existing.publicKey;
			}
			byId.set(idKey, normalisedEntry);
		} else if (existing && !existing.platform && normalisedEntry.platform) {
			existing.platform = normalisedEntry.platform;
		}
		if (existing && !existing.publicKey && normalisedEntry.publicKey) {
			existing.publicKey = normalisedEntry.publicKey;
		}
	};

	for (const item of localRoster) {
		upsert(item);
	}
	for (const item of incomingRoster) {
		upsert(item);
	}

	return Array.from(byId.values()).sort((a, b) =>
		a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
	);
}

/**
 * Computes the deduplicated list of active peer device names available for targeted drops,
 * combining the persisted CRDT roster with live connected WebSocket peers while excluding
 * revoked devices and the current device itself.
 */
export function getActiveTargetDevices(
	roster: RosterDeviceEntry[],
	connectedDevices: string[],
	selfDeviceName: string | null | undefined,
): string[] {
	const selfLower = (selfDeviceName ?? "").trim().toLowerCase();
	const revokedNames = new Set<string>();
	const activeByLower = new Map<string, string>();

	// Sort by updatedAt ascending so newer entries with the same display name win
	const chronological = [...roster].sort((a, b) => a.updatedAt - b.updatedAt);
	for (const entry of chronological) {
		const nameTrimmed = entry.name.trim();
		const lower = nameTrimmed.toLowerCase();
		if (!lower || lower === selfLower) {
			continue;
		}
		if (entry.status === "revoked") {
			revokedNames.add(lower);
			activeByLower.delete(lower);
		} else if (entry.isTransient) {
			const isOnline = connectedDevices.some(
				(d) => d.trim().toLowerCase() === lower,
			);
			if (isOnline) {
				activeByLower.set(lower, nameTrimmed);
			} else {
				activeByLower.delete(lower);
			}
		} else {
			revokedNames.delete(lower);
			activeByLower.set(lower, nameTrimmed);
		}
	}

	for (const onlineName of connectedDevices) {
		const trimmed = onlineName.trim();
		const lower = trimmed.toLowerCase();
		if (!lower || lower === selfLower || revokedNames.has(lower)) {
			continue;
		}
		if (!activeByLower.has(lower)) {
			activeByLower.set(lower, trimmed);
		}
	}

	return Array.from(activeByLower.values()).sort((a, b) =>
		a.localeCompare(b, undefined, { sensitivity: "base" }),
	);
}

async function deriveAesGcmKey(
	keyMaterial: string,
	usage: KeyUsage[],
): Promise<CryptoKey> {
	const normalised = `chuck-roster-v1:${keyMaterial.trim().toLowerCase()}`;
	const rawBytes = new TextEncoder().encode(normalised);
	const keyHash = await crypto.subtle.digest("SHA-256", rawBytes);
	return crypto.subtle.importKey(
		"raw",
		keyHash,
		{ name: "AES-GCM" },
		false,
		usage,
	);
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.byteLength; i++) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
	const binary = atob(b64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

/**
 * Encrypts a CRDT device roster array using Web Crypto `AES-256-GCM` into an opaque `ivBase64.cipherBase64` envelope.
 *
 * @param roster - The CRDT roster array to encrypt.
 * @param keyMaterial - The shared Dispatch Secret or channel key material.
 */
export async function encryptRosterPayload(
	roster: RosterDeviceEntry[],
	keyMaterial: string,
): Promise<string> {
	const key = await deriveAesGcmKey(keyMaterial, ["encrypt"]);
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const plaintext = new TextEncoder().encode(JSON.stringify(roster));
	const cipherBuffer = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv },
		key,
		plaintext,
	);

	return `${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(cipherBuffer))}`;
}

/**
 * Decrypts an `AES-256-GCM` (`ivBase64.cipherBase64`) roster envelope back into a validated CRDT device roster array.
 *
 * @param encryptedPayload - The `ivBase64.cipherBase64` ciphertext string.
 * @param keyMaterial - The shared Dispatch Secret or channel key material.
 */
export async function decryptRosterPayload(
	encryptedPayload: string,
	keyMaterial: string,
): Promise<RosterDeviceEntry[]> {
	const parts = encryptedPayload.trim().split(".");
	if (parts.length !== 2 || !parts[0] || !parts[1]) {
		throw new Error("Malformed encrypted roster envelope.");
	}

	const iv = base64ToBytes(parts[0]);
	const ciphertext = base64ToBytes(parts[1]);
	const key = await deriveAesGcmKey(keyMaterial, ["decrypt"]);

	const plainBuffer = await crypto.subtle.decrypt(
		{ name: "AES-GCM", iv: iv as BufferSource },
		key,
		ciphertext as BufferSource,
	);

	const jsonText = new TextDecoder().decode(plainBuffer);
	const parsed = JSON.parse(jsonText) as unknown;
	if (!Array.isArray(parsed)) {
		throw new Error("Decrypted roster payload is not an array.");
	}

	return mergeDeviceRoster([], parsed as RosterDeviceEntry[]);
}

/**
 * Generates an ephemeral or persistent NIST P-256 ECDH keypair for asymmetric pairwise device encryption.
 */
export async function generateDeviceEcdhKeyPair(): Promise<{
	publicKeySpkiBase64: string;
	privateKeyPkcs8Base64: string;
	privateKey: CryptoKey;
	publicKey: CryptoKey;
}> {
	const keyPair = await crypto.subtle.generateKey(
		{ name: "ECDH", namedCurve: "P-256" },
		true,
		["deriveKey", "deriveBits"],
	);

	const spkiBuffer = await crypto.subtle.exportKey("spki", keyPair.publicKey);
	const pkcs8Buffer = await crypto.subtle.exportKey("pkcs8", keyPair.privateKey);

	return {
		publicKeySpkiBase64: bytesToBase64(new Uint8Array(spkiBuffer)),
		privateKeyPkcs8Base64: bytesToBase64(new Uint8Array(pkcs8Buffer)),
		privateKey: keyPair.privateKey,
		publicKey: keyPair.publicKey,
	};
}

/**
 * Imports a PKCS#8 base64-encoded NIST P-256 private key for ECDH key agreement.
 */
export async function importPrivateKeyPkcs8(pkcs8Base64: string): Promise<CryptoKey> {
	const bytes = base64ToBytes(pkcs8Base64);
	return await crypto.subtle.importKey(
		"pkcs8",
		bytes as BufferSource,
		{ name: "ECDH", namedCurve: "P-256" },
		false,
		["deriveKey", "deriveBits"],
	);
}

/**
 * Imports an SPKI base64-encoded NIST P-256 public key for ECDH key agreement.
 */
export async function importPublicKeySpki(spkiBase64: string): Promise<CryptoKey> {
	const bytes = base64ToBytes(spkiBase64);
	return await crypto.subtle.importKey(
		"spki",
		bytes as BufferSource,
		{ name: "ECDH", namedCurve: "P-256" },
		false,
		[],
	);
}

/**
 * Derives a pairwise AES-256-GCM symmetric key using ECDH NIST P-256 raw secret agreement hashed with SHA-256,
 * matching .NET's `localEcdh.DeriveRawSecretAgreement` + `SHA256.HashData`.
 */
export async function derivePairwiseAesKey(
	localPrivateKey: CryptoKey,
	peerPublicKey: CryptoKey,
): Promise<CryptoKey> {
	const sharedSecretBits = await crypto.subtle.deriveBits(
		{ name: "ECDH", public: peerPublicKey },
		localPrivateKey,
		256,
	);
	const aesKeyBytes = await crypto.subtle.digest("SHA-256", sharedSecretBits);
	return await crypto.subtle.importKey(
		"raw",
		aesKeyBytes,
		{ name: "AES-GCM", length: 256 },
		false,
		["encrypt", "decrypt"],
	);
}

/**
 * Encrypts an arbitrary payload for a specific peer device using pairwise ECDH and AES-256-GCM.
 * Produces an opaque `ivBase64.cipherAndTagBase64` envelope interoperable with .NET `CryptoService`.
 */
export async function encryptPairwisePayload(
	data: unknown,
	localPrivateKey: CryptoKey,
	peerPublicKeySpkiBase64: string,
): Promise<string> {
	const peerKey = await importPublicKeySpki(peerPublicKeySpkiBase64);
	const aesKey = await derivePairwiseAesKey(localPrivateKey, peerKey);
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const json = JSON.stringify(data);
	const encoded = new TextEncoder().encode(json);
	const ciphertextWithTag = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv, tagLength: 128 },
		aesKey,
		encoded,
	);

	return `${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(ciphertextWithTag))}`;
}

/**
 * Decrypts a pairwise `ivBase64.cipherAndTagBase64` envelope received from a peer device using local private key.
 */
export async function decryptPairwisePayload<T = unknown>(
	envelope: string,
	localPrivateKey: CryptoKey,
	peerPublicKeySpkiBase64: string,
): Promise<T> {
	const parts = envelope.trim().split(".");
	if (parts.length !== 2 || !parts[0] || !parts[1]) {
		throw new Error("Invalid pairwise ciphertext envelope format.");
	}

	const iv = base64ToBytes(parts[0]);
	const ciphertext = base64ToBytes(parts[1]);
	const peerKey = await importPublicKeySpki(peerPublicKeySpkiBase64);
	const aesKey = await derivePairwiseAesKey(localPrivateKey, peerKey);

	const decryptedBytes = await crypto.subtle.decrypt(
		{ name: "AES-GCM", iv: iv as BufferSource, tagLength: 128 },
		aesKey,
		ciphertext as BufferSource,
	);

	const decoded = new TextDecoder().decode(decryptedBytes);
	return JSON.parse(decoded) as T;
}
