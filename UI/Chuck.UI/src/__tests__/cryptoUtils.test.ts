import { describe, it, expect } from "vitest";
import {
	isValidChannelHash,
	computeChannelHash,
	sanitisePairCode,
	formatPairCode,
	mergeDeviceRoster,
	getActiveTargetDevices,
	encryptRosterPayload,
	decryptRosterPayload,
	type RosterDeviceEntry,
} from "../utils/cryptoUtils";

describe("cryptoUtils", () => {
	describe("isValidChannelHash", () => {
		it("accepts valid 64-character hexadecimal SHA-256 strings", () => {
			const validLower = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
			const validUpper = validLower.toUpperCase();
			expect(isValidChannelHash(validLower)).toBe(true);
			expect(isValidChannelHash(validUpper)).toBe(true);
			expect(isValidChannelHash(`  ${validLower}  `)).toBe(true);
		});

		it("rejects empty, short, or non-hexadecimal strings", () => {
			expect(isValidChannelHash("")).toBe(false);
			expect(isValidChannelHash(null)).toBe(false);
			expect(isValidChannelHash(undefined)).toBe(false);
			expect(isValidChannelHash("abc123")).toBe(false);
			expect(
				isValidChannelHash(
					"g3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
				),
			).toBe(false);
		});
	});

	describe("computeChannelHash", () => {
		it("computes a deterministic 64-character lowercase SHA-256 hex digest", async () => {
			const hash1 = await computeChannelHash("my-secret-dispatch-code");
			const hash2 = await computeChannelHash("  my-secret-dispatch-code  ");

			expect(hash1).toBe(hash2);
			expect(isValidChannelHash(hash1)).toBe(true);
			expect(hash1).toBe(hash1.toLowerCase());
		});

		it("throws an error when the dispatch code is empty or whitespace", async () => {
			await expect(computeChannelHash("")).rejects.toThrow(
				/dispatch code cannot be empty/i,
			);
			await expect(computeChannelHash("   ")).rejects.toThrow(
				/dispatch code cannot be empty/i,
			);
		});
	});

	describe("sanitisePairCode & formatPairCode", () => {
		it("strips non-digits and clamps to 6 digits", () => {
			expect(sanitisePairCode("845-219")).toBe("845219");
			expect(sanitisePairCode("ab12cd34ef5678")).toBe("123456");
			expect(sanitisePairCode("")).toBe("");
		});

		it("formats 4 to 6 digits with a central hyphen", () => {
			expect(formatPairCode("84")).toBe("84");
			expect(formatPairCode("845")).toBe("845");
			expect(formatPairCode("8452")).toBe("845-2");
			expect(formatPairCode("845219")).toBe("845-219");
			expect(formatPairCode("845-219-999")).toBe("845-219");
		});
	});

	describe("CRDT roster merging & AES-256-GCM encryption", () => {
		it("merges multi-companion rosters using Last-Write-Wins (updatedAt) semantics", () => {
			const local: RosterDeviceEntry[] = [
				{
					deviceId: "dev-1",
					name: "Home PC",
					status: "active",
					updatedAt: 1000,
				},
				{
					deviceId: "dev-2",
					name: "Old Tablet",
					status: "active",
					updatedAt: 1000,
				},
			];
			const incoming: RosterDeviceEntry[] = [
				{
					deviceId: "dev-1",
					name: "Home PC Stale",
					status: "revoked",
					updatedAt: 500, // older timestamp -> ignored
				},
				{
					deviceId: "dev-2",
					name: "Old Tablet",
					status: "revoked",
					updatedAt: 2000, // newer timestamp -> wins
				},
				{
					deviceId: "dev-3",
					name: "Work Browser",
					status: "active",
					updatedAt: 1500,
				},
			];

			const merged = mergeDeviceRoster(local, incoming);
			expect(merged).toEqual([
				{
					deviceId: "dev-1",
					name: "Home PC",
					status: "active",
					updatedAt: 1000,
				},
				{
					deviceId: "dev-2",
					name: "Old Tablet",
					status: "revoked",
					updatedAt: 2000,
				},
				{
					deviceId: "dev-3",
					name: "Work Browser",
					status: "active",
					updatedAt: 1500,
				},
			]);

			const targetable = getActiveTargetDevices(
				merged,
				["Old Tablet", "Android Phone", "Work Browser"],
				"Work Browser",
			);
			// Excludes self ("Work Browser") and revoked ("Old Tablet"), includes offline "Home PC" + online "Android Phone"
			expect(targetable).toEqual(["Android Phone", "Home PC"]);
		});

		it("preserves and normalises the explicit platform field across merges", () => {
			const local: RosterDeviceEntry[] = [
				{
					deviceId: "dev-1",
					name: "Chrome Browser",
					status: "active",
					updatedAt: 1000,
					platform: "browser",
				},
			];
			const incoming: RosterDeviceEntry[] = [
				{
					deviceId: "dev-2",
					name: "Pixel 8",
					status: "active",
					updatedAt: 1200,
					platform: " ANDROID ",
				},
				{
					deviceId: "dev-1",
					name: "Chrome Browser",
					status: "active",
					updatedAt: 1100,
				},
			];

			const merged = mergeDeviceRoster(local, incoming);
			const dev1 = merged.find((d) => d.deviceId === "dev-1");
			const dev2 = merged.find((d) => d.deviceId === "dev-2");

			expect(dev1?.platform).toBe("browser");
			expect(dev2?.platform).toBe("android");
		});

		it("encrypts and decrypts a CRDT roster payload using AES-256-GCM", async () => {
			const keyMaterial =
				"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
			const roster: RosterDeviceEntry[] = [
				{
					deviceId: "id-home",
					name: "Home Windows PC",
					status: "active",
					updatedAt: 1700000000000,
				},
				{
					deviceId: "id-phone",
					name: "Pixel Phone",
					status: "active",
					updatedAt: 1700000005000,
				},
			];

			const encrypted = await encryptRosterPayload(roster, keyMaterial);
			expect(encrypted).toContain(".");
			expect(encrypted).not.toContain("Home Windows PC");

			const decrypted = await decryptRosterPayload(encrypted, keyMaterial);
			expect(decrypted).toEqual(roster);

			// Decrypting with a different key must fail authentication
			await expect(
				decryptRosterPayload(encrypted, "wrong-key-material"),
			).rejects.toThrow();
		});
	});
});
