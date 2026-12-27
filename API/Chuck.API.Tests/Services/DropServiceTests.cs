using System.Text;
using System.Text.Json;
using Chuck.API.Models;
using Chuck.API.Models.Requests;
using Chuck.API.Services;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Time.Testing;
using nClam;
using NSubstitute;

namespace Chuck.API.Tests.Services;

public class DropServiceTests : IDisposable
{
	private readonly string _tempDirectory;
	private readonly IMemoryCache _cache;
	private readonly IConfiguration _config;
	private readonly FakeTimeProvider _timeProvider;
	private readonly DateTimeOffset _initialTime = new(2026, 10, 11, 12, 0, 0, TimeSpan.Zero);

	public DropServiceTests()
	{
		_tempDirectory = Path.Combine(Path.GetTempPath(), "ChuckTests_" + Guid.NewGuid().ToString("N"));
		Directory.CreateDirectory(_tempDirectory);

		_cache = new MemoryCache(new MemoryCacheOptions());
		_timeProvider = new FakeTimeProvider(_initialTime);

		var settings = new Dictionary<string, string?>
		{
			{ "ChuckSettings:DiskStoragePath", _tempDirectory },
			{ "ChuckSettings:EnableVirusScanning", "false" },
			{ "ChuckSettings:ClamAvHost", "localhost" },
			{ "ChuckSettings:ClamAvPort", "3310" }
		};

		_config = new ConfigurationBuilder()
			.AddInMemoryCollection(settings)
			.Build();
	}

	public void Dispose()
	{
		if (Directory.Exists(_tempDirectory))
		{
			try
			{
				Directory.Delete(_tempDirectory, recursive: true);
			}
			catch
			{
				// Ignore transient file locks during teardown
			}
		}
		_cache.Dispose();
	}

	private DropService CreateDropService(IClamClient? clamClient = null)
	{
		return new DropService(
			_cache,
			_config,
			NullLogger<DropService>.Instance,
			clamClient,
			_timeProvider);
	}

	[Fact]
	public async Task CreateDropAsync_WithTextPayload_GeneratesFourDigitPinAndWritesSidecar()
	{
		// Arrange
		var service = CreateDropService();
		var request = new DropRequest
		{
			TextPayload = "Super secure credentials"
		};

		// Act
		var (pin, burnToken) = await service.CreateDropAsync(request);

		// Assert
		Assert.InRange(pin, 1000, 9999);
		Assert.False(string.IsNullOrWhiteSpace(burnToken));

		// Check RAM cache
		var drop = service.GetDrop(pin);
		Assert.NotNull(drop);
		Assert.Equal("Super secure credentials", drop.TextPayload);
		Assert.Equal(pin, drop.Pin);
		Assert.Equal(burnToken, drop.BurnToken);
		Assert.Equal(_initialTime.UtcDateTime.AddMinutes(10), drop.ExpiresAt);

		// Check sidecar on disk
		Assert.True(service.SidecarExists(pin));
		string sidecarPath = service.GetMetaSidecarPath(pin);
		var sidecarJson = await File.ReadAllTextAsync(sidecarPath);
		var deserialised = JsonSerializer.Deserialize<DropPayload>(sidecarJson);
		Assert.NotNull(deserialised);
		Assert.Equal(pin, deserialised.Pin);
	}

	[Fact]
	public async Task CreateDropAsync_WithCustomExpiryMinutes_SetsRequestedTtlAndSidecarExpiry()
	{
		// Arrange
		var service = CreateDropService();
		var request = new DropRequest
		{
			TextPayload = "Extended 30-minute transfer",
			ExpiryMinutes = 30
		};

		// Act
		var (pin, _) = await service.CreateDropAsync(request);

		// Assert
		var drop = service.GetDrop(pin);
		Assert.NotNull(drop);
		Assert.Equal(_initialTime.UtcDateTime.AddMinutes(30), drop.ExpiresAt);
	}

	[Fact]
	public async Task CreateDropAsync_WhenVirusDetectedInSecondFile_RollsBackFirstFileAndThrowsException()
	{
		// Arrange
		var mockClam = Substitute.For<IClamClient>();
		var cleanResult = new ClamScanResult("/path/clean.txt: OK");
		var infectedResult = new ClamScanResult("/path/eicar.com: Eicar-Test-Signature FOUND");
		mockClam.ScanFileOnServerAsync(Arg.Any<string>()).Returns(cleanResult, infectedResult);

		var service = CreateDropService(mockClam);

		var cleanBytes = Encoding.UTF8.GetBytes("Clean first file content");
		using var cleanStream = new MemoryStream(cleanBytes);
		var cleanFile = new FormFile(cleanStream, 0, cleanBytes.Length, "file1", "clean.txt")
		{
			Headers = new HeaderDictionary()
		};

		var infectedBytes = Encoding.UTF8.GetBytes("EICAR-STANDARD-ANTIVIRUS-TEST-FILE!");
		using var infectedStream = new MemoryStream(infectedBytes);
		var infectedFile = new FormFile(infectedStream, 0, infectedBytes.Length, "file2", "eicar.com")
		{
			Headers = new HeaderDictionary()
		};

		var request = new DropRequest
		{
			Files = new FormFileCollection { cleanFile, infectedFile }
		};

		// Act & Assert
		var ex = await Assert.ThrowsAsync<Exception>(() => service.CreateDropAsync(request));
		Assert.Contains("Malware", ex.Message);
		Assert.Contains("eicar.com", ex.Message);

		// Verify neither the infected file nor the previously written clean file remain on disk
		var files = Directory.GetFiles(_tempDirectory);
		Assert.Empty(files);
	}

	[Fact]
	public async Task CreateDropAsync_WithTraversalAndNewlinesInFileName_SanitisesOriginalName()
	{
		// Arrange
		var service = CreateDropService();
		var fileBytes = Encoding.UTF8.GetBytes("File content");
		using var stream1 = new MemoryStream(fileBytes);
		var craftedFile = new FormFile(stream1, 0, fileBytes.Length, "file1", "..\\..\\folder/evil\r\n\0name.txt")
		{
			Headers = new HeaderDictionary(),
			ContentType = "invalid/mime; bad=\"unclosed"
		};

		using var stream2 = new MemoryStream(fileBytes);
		var oversizedNameFile = new FormFile(stream2, 0, fileBytes.Length, "file2", $"{new string('a', 300)}.pdf")
		{
			Headers = new HeaderDictionary(),
			ContentType = "application/pdf"
		};

		var request = new DropRequest
		{
			Files = new FormFileCollection { craftedFile, oversizedNameFile }
		};

		// Act
		var (pin, _) = await service.CreateDropAsync(request);

		// Assert
		var drop = service.GetDrop(pin);
		Assert.NotNull(drop);
		Assert.Equal(2, drop.Files.Count);
		Assert.Equal("evilname.txt", drop.Files[0].OriginalName);
		Assert.Equal("application/octet-stream", drop.Files[0].ContentType);

		Assert.Equal(255, drop.Files[1].OriginalName.Length);
		Assert.EndsWith(".pdf", drop.Files[1].OriginalName);
		Assert.Equal("application/pdf", drop.Files[1].ContentType);
	}

	[Fact]
	public async Task DeleteDrop_WithIncorrectToken_DoesNotDeleteDropOrFiles()
	{
		// Arrange
		var service = CreateDropService();
		var request = new DropRequest { TextPayload = "Do not delete me" };
		var (pin, _) = await service.CreateDropAsync(request);

		// Act
		bool deleted = service.DeleteDrop(pin, "incorrect-token");

		// Assert
		Assert.False(deleted);
		Assert.NotNull(service.GetDrop(pin));
		Assert.True(service.SidecarExists(pin));
	}

	[Fact]
	public async Task DeleteDrop_WithMatchingToken_PermanentlyPurgesDropAndSidecar()
	{
		// Arrange
		var service = CreateDropService();
		var request = new DropRequest { TextPayload = "Delete me immediately" };
		var (pin, burnToken) = await service.CreateDropAsync(request);

		// Act
		bool deleted = service.DeleteDrop(pin, burnToken);

		// Assert
		Assert.True(deleted);
		Assert.Null(service.GetDrop(pin));
		Assert.False(service.SidecarExists(pin));
	}

	[Fact]
	public async Task ExtendDropTtl_DoesNotPurgeFilesDueToEvictionGuard()
	{
		// Arrange
		var service = CreateDropService();

		var fileBytes = Encoding.UTF8.GetBytes("Persisted file payload");
		using var stream = new MemoryStream(fileBytes);
		var mockFile = new FormFile(stream, 0, fileBytes.Length, "file", "persisted.txt")
		{
			Headers = new HeaderDictionary()
		};

		var request = new DropRequest
		{
			TextPayload = "Keep this drop active",
			Files = new FormFileCollection { mockFile }
		};

		var (pin, _) = await service.CreateDropAsync(request);
		var drop = service.GetDrop(pin);
		Assert.NotNull(drop);
		string fileId = drop.Files[0].Id;

		Assert.True(service.PayloadFileExists(fileId));

		// Act: Extend TTL (replaces cache entry)
		service.ExtendDropTtl(pin);

		// Assert: File and sidecar must still exist!
		Assert.True(service.PayloadFileExists(fileId));
		Assert.True(service.SidecarExists(pin));
		var updatedDrop = service.GetDrop(pin);
		Assert.NotNull(updatedDrop);
		Assert.Equal(_initialTime.UtcDateTime.AddMinutes(1440), updatedDrop.ExpiresAt);
	}

	[Fact]
	public void ExecuteBootSweep_PurgesExpiredDropsAndRehydratesValidDrops()
	{
		// Arrange: Write one expired drop and one active drop directly to disk
		var service = CreateDropService();

		// 1. Expired drop (expired 10 minutes ago)
		int expiredPin = 1111;
		string expiredFileId = Guid.NewGuid().ToString();
		string expiredFilePath = Path.Combine(_tempDirectory, expiredFileId);
		File.WriteAllText(expiredFilePath, "expired binary content");

		var expiredPayload = new DropPayload
		{
			Pin = expiredPin,
			BurnToken = "burn1",
			TextPayload = "Expired text",
			ExpiresAt = _initialTime.UtcDateTime.AddMinutes(-10),
			Files = new List<FileMetadata>
			{
				new() { Id = expiredFileId, OriginalName = "old.txt", SizeBytes = 22 }
			}
		};
		File.WriteAllText(service.GetMetaSidecarPath(expiredPin), JsonSerializer.Serialize(expiredPayload));

		// 2. Valid active drop (expires in 8 minutes)
		int activePin = 2222;
		string activeFileId = Guid.NewGuid().ToString();
		string activeFilePath = Path.Combine(_tempDirectory, activeFileId);
		File.WriteAllText(activeFilePath, "active binary content");

		var activePayload = new DropPayload
		{
			Pin = activePin,
			BurnToken = "burn2",
			TextPayload = "Active text",
			ExpiresAt = _initialTime.UtcDateTime.AddMinutes(8),
			Files = new List<FileMetadata>
			{
				new() { Id = activeFileId, OriginalName = "active.txt", SizeBytes = 21 }
			}
		};
		File.WriteAllText(service.GetMetaSidecarPath(activePin), JsonSerializer.Serialize(activePayload));

		// 3. Orphaned binary file (no sidecar)
		string orphanedFile = Path.Combine(_tempDirectory, "orphaned-file.bin");
		File.WriteAllText(orphanedFile, "stray unindexed data");

		// Act: Run Boot Sweep
		service.ExecuteBootSweep();

		// Assert:
		// Expired drop shredded from disk
		Assert.False(File.Exists(expiredFilePath));
		Assert.False(service.SidecarExists(expiredPin));
		Assert.Null(service.GetDrop(expiredPin));

		// Orphaned file shredded
		Assert.False(File.Exists(orphanedFile));

		// Active drop preserved on disk and re-hydrated into RAM cache
		Assert.True(File.Exists(activeFilePath));
		Assert.True(service.SidecarExists(activePin));
		var rehydrated = service.GetDrop(activePin);
		Assert.NotNull(rehydrated);
		Assert.Equal("Active text", rehydrated.TextPayload);
		Assert.Single(rehydrated.Files);
		Assert.Equal(activeFileId, rehydrated.Files[0].Id);
	}

	[Fact]
	public void GetPhysicalFilePath_StripsPathTraversalSegments()
	{
		var service = CreateDropService();

		string filePath = service.GetPhysicalFilePath("../../etc/passwd");
		string sidecarPath = service.GetMetaSidecarPath(1234);

		Assert.Equal(Path.Combine(_tempDirectory, "passwd"), filePath);
		Assert.Equal(Path.Combine(_tempDirectory, "1234_meta.json"), sidecarPath);
	}

	private DropService CreateDropServiceWithSettings(params (string Key, string? Value)[] overrides)
	{
		var settings = new Dictionary<string, string?>
		{
			{ "ChuckSettings:DiskStoragePath", _tempDirectory },
			{ "ChuckSettings:EnableVirusScanning", "false" }
		};

		foreach (var (key, value) in overrides)
		{
			settings[key] = value;
		}

		var config = new ConfigurationBuilder().AddInMemoryCollection(settings).Build();
		return new DropService(_cache, config, NullLogger<DropService>.Instance, null, _timeProvider);
	}

	[Fact]
	public void MaxPayloadSizeBytes_WhenNotConfigured_DefaultsToFiveHundredMegabytes()
	{
		var service = CreateDropServiceWithSettings();

		Assert.Equal(524288000L, service.MaxPayloadSizeBytes);
	}

	[Fact]
	public void MaxPayloadSizeBytes_WhenConfigured_ReturnsConfiguredValue()
	{
		var service = CreateDropServiceWithSettings(("ChuckSettings:MaxPayloadSizeBytes", "1073741824"));

		Assert.Equal(1073741824L, service.MaxPayloadSizeBytes);
	}

	[Theory]
	[InlineData("0")]
	[InlineData("-5")]
	public void MaxPayloadSizeBytes_WhenConfiguredNonPositive_FallsBackToDefault(string configured)
	{
		var service = CreateDropServiceWithSettings(("ChuckSettings:MaxPayloadSizeBytes", configured));

		Assert.Equal(DropService.DefaultMaxPayloadSizeBytes, service.MaxPayloadSizeBytes);
	}

	[Fact]
	public void HasInsufficientStorage_WhenReserveDisabled_ReturnsFalse()
	{
		var service = CreateDropServiceWithSettings(("ChuckSettings:MinFreeDiskSpaceBytes", "0"));

		Assert.False(service.HasInsufficientStorage(long.MaxValue / 2));
	}

	[Fact]
	public void HasInsufficientStorage_WhenReserveExceedsAnyRealVolume_ReturnsTrue()
	{
		var service = CreateDropServiceWithSettings(("ChuckSettings:MinFreeDiskSpaceBytes", long.MaxValue.ToString()));

		Assert.True(service.HasInsufficientStorage(0));
	}

	[Fact]
	public void HasInsufficientStorage_WhenIncomingPayloadExceedsFreeSpace_ReturnsTrue()
	{
		var service = CreateDropServiceWithSettings(("ChuckSettings:MinFreeDiskSpaceBytes", "1"));

		Assert.True(service.HasInsufficientStorage(long.MaxValue));
	}

	[Fact]
	public void HasInsufficientStorage_WhenAmpleSpaceRemains_ReturnsFalse()
	{
		var service = CreateDropServiceWithSettings(("ChuckSettings:MinFreeDiskSpaceBytes", "1"));

		Assert.False(service.HasInsufficientStorage(1));
	}

	[Fact]
	public async Task DeleteDrop_SetsDropBurntTombstone()
	{
		// Arrange
		var service = CreateDropService();
		var (pin, burnToken) = await service.CreateDropAsync(new DropRequest { TextPayload = "Test status" });

		Assert.False(service.IsDropBurnt(burnToken));

		// Act - recipient burns drop
		var deleted = service.DeleteDrop(pin);

		// Assert
		Assert.True(deleted);
		Assert.True(service.IsDropBurnt(burnToken));
	}

	[Fact]
	public void MarkDropRetrieved_MarksDropAsRetrieved()
	{
		// Arrange
		var service = CreateDropService();

		Assert.False(service.IsDropRetrieved(5555));

		// Act
		service.MarkDropRetrieved(5555);

		// Assert
		Assert.True(service.IsDropRetrieved(5555));
	}

	[Fact]
	public async Task CreateDropAsync_WithUnclampedTtlOverride_HonoursRequestedDurationWithoutClamping()
	{
		// Arrange
		var service = CreateDropService();
		var customTtl = TimeSpan.FromHours(48);

		// Act
		var (pin, _) = await service.CreateDropAsync(
			new DropRequest { TextPayload = "Extended TTL payload" },
			ttlOverride: customTtl);

		// Assert
		var drop = service.GetDrop(pin);
		Assert.NotNull(drop);
		Assert.Equal(_initialTime.UtcDateTime.AddHours(48), drop.ExpiresAt);
	}

	[Fact]
	public async Task CreateDropAsync_WithInfiniteExpiryAndMetadata_PersistsAcrossBootSweep()
	{
		// Arrange
		var service = CreateDropService();
		var metadata = new Dictionary<string, string>
		{
			["routeKey"] = "abc123",
			["label"] = "Workstation"
		};

		var (pin, _) = await service.CreateDropAsync(
			new DropRequest { TextPayload = "Metadata payload" },
			infiniteExpiry: true,
			metadata: metadata);

		// Verify mutating caller dictionary does not affect stored payload
		metadata["routeKey"] = "mutated";

		var created = service.GetDrop(pin);
		Assert.NotNull(created);
		Assert.Null(created.ExpiresAt);
		Assert.NotNull(created.Metadata);
		Assert.Equal("abc123", created.Metadata["routeKey"]);
		Assert.Equal("Workstation", created.Metadata["label"]);

		// Simulate restart 60 days later
		_timeProvider.Advance(TimeSpan.FromDays(60));
		using var rebootedCache = new MemoryCache(new MemoryCacheOptions());
		var rebootedService = new DropService(rebootedCache, _config, NullLogger<DropService>.Instance, null, _timeProvider);

		// Act
		rebootedService.ExecuteBootSweep();

		// Assert
		var restored = rebootedService.GetDrop(pin);
		Assert.NotNull(restored);
		Assert.Null(restored.ExpiresAt);
		Assert.NotNull(restored.Metadata);
		Assert.Equal("abc123", restored.Metadata["routeKey"]);
		Assert.Equal("Workstation", restored.Metadata["label"]);
	}

	[Fact]
	public async Task DiskStoragePath_GetActiveDrops_AndSaveDropMetadata_OperateConsistently()
	{
		// Arrange
		var service = CreateDropService();
		Assert.Equal(Path.GetFullPath(_tempDirectory), service.DiskStoragePath);

		var (pinA, _) = await service.CreateDropAsync(new DropRequest { TextPayload = "Active A" });
		var (pinB, _) = await service.CreateDropAsync(new DropRequest { TextPayload = "Active B" });

		// Evict pinB directly from cache to verify GetActiveDrops prunes stale pins
		_cache.Remove(pinB);

		// Act
		var activeDrops = service.GetActiveDrops();

		// Assert
		var surviving = Assert.Single(activeDrops);
		Assert.Equal(pinA, surviving.Pin);

		// Update metadata and persist sidecar via SaveDropMetadata
		surviving.Metadata = new Dictionary<string, string> { ["updated"] = "yes" };
		service.SaveDropMetadata(surviving);

		var sidecarJson = File.ReadAllText(service.GetMetaSidecarPath(pinA));
		var deserialised = JsonSerializer.Deserialize<DropPayload>(sidecarJson);
		Assert.NotNull(deserialised);
		Assert.NotNull(deserialised.Metadata);
		Assert.Equal("yes", deserialised.Metadata["updated"]);
	}

	[Fact]
	public void ExecuteBootSweep_InvokesBootSweepHooksBeforeOrphanCleanup_PreservingRetainedFilesAndShreddingOthers()
	{
		// Arrange
		string retainedFile = Path.Combine(_tempDirectory, "custom_sidecar.json");
		string orphanFile = Path.Combine(_tempDirectory, "stray_orphan.bin");
		File.WriteAllText(retainedFile, "{\"ok\":true}");
		File.WriteAllText(orphanFile, "orphan-bytes");

		var hook = Substitute.For<IBootSweepHook>();
		hook.When(h => h.OnBootSweep(Arg.Any<string>(), Arg.Any<DateTime>(), Arg.Any<ISet<string>>()))
			.Do(callInfo =>
			{
				var retainedSet = callInfo.Arg<ISet<string>>();
				retainedSet.Add("custom_sidecar.json");
			});

		var service = new DropService(_cache, _config, NullLogger<DropService>.Instance, null, _timeProvider, [hook]);

		// Act
		service.ExecuteBootSweep();

		// Assert
		hook.Received(1).OnBootSweep(
			Path.GetFullPath(_tempDirectory),
			_initialTime.UtcDateTime,
			Arg.Any<ISet<string>>());
		Assert.True(File.Exists(retainedFile));
		Assert.False(File.Exists(orphanFile));
	}
}
