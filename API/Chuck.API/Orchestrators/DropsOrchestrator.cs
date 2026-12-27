using System.Security.Cryptography;
using System.Text;
using Chuck.API.Services;
using Chuck.API.Models;
using Chuck.API.Models.Requests;
using Chuck.API.Models.Results;

namespace Chuck.API.Orchestrators;

public class DropsOrchestrator : IDropsOrchestrator
{
	public const int MaxTextPayloadLength = 100000;
	protected readonly IDropService _dropService;

	public DropsOrchestrator(IDropService dropService)
	{
		_dropService = dropService;
	}

	protected ProcessUploadResult? ValidateBasePayload(DropRequest request)
	{
		bool hasText = !string.IsNullOrWhiteSpace(request.TextPayload);
		bool hasFiles = request.Files != null && request.Files.Count > 0;

		if (!hasText && !hasFiles)
		{
			return ProcessUploadResult.Failed("Payload cannot be completely empty.");
		}

		if (hasText && request.TextPayload!.Length > MaxTextPayloadLength)
		{
			return ProcessUploadResult.Failed("Text payload exceeds the 100,000-character limit.");
		}

		return null;
	}

	protected async Task<ProcessUploadResult> ProcessUploadCoreAsync(
		DropRequest request,
		TimeSpan? ttlOverride = null,
		bool infiniteExpiry = false,
		Dictionary<string, string>? metadata = null)
	{
		// Sum the sizes of request.Files to ensure it doesn't breach the configured payload quota (ChuckSettings:MaxPayloadSizeBytes)
		bool hasFiles = request.Files != null && request.Files.Count > 0;
		long totalSizeBytes = 0;
		if (hasFiles)
		{
			totalSizeBytes = request.Files!.Sum(f => f.Length);
			if (totalSizeBytes > _dropService.MaxPayloadSizeBytes)
			{
				return ProcessUploadResult.Failed($"Total file size exceeds the {FormatByteLimit(_dropService.MaxPayloadSizeBytes)} limit.");
			}
		}

		// Pre-flight disk space guard: refuse uploads that would erode the host's free space reserve (HTTP 507)
		if (_dropService.HasInsufficientStorage(totalSizeBytes))
		{
			return ProcessUploadResult.Failed(
				"Chuck does not have enough free disk space to accept this upload right now.",
				UploadFailureReason.InsufficientStorage);
		}

		try
		{
			var (pin, burnToken) = await _dropService.CreateDropAsync(request, ttlOverride, infiniteExpiry, metadata);
			var createdDrop = _dropService.GetDrop(pin);
			int? expiresInMinutes = ComputeExpiresInMinutes(createdDrop, request.ExpiryMinutes);

			return ProcessUploadResult.Succeeded(pin, burnToken, expiresInMinutes, createdDrop?.ExpiresAt);
		}
		catch (Exception ex)
		{
			return ProcessUploadResult.Failed(ex.Message);
		}
	}

	public virtual async Task<ProcessUploadResult> ProcessUploadAsync(DropRequest request)
	{
		var baseValidationError = ValidateBasePayload(request);
		if (baseValidationError != null)
		{
			return baseValidationError;
		}

		if (request.ExpiryMinutes.HasValue && (request.ExpiryMinutes.Value < 1 || request.ExpiryMinutes.Value > 30))
		{
			return ProcessUploadResult.Failed("Expiry duration must be between 1 and 30 minutes.");
		}

		return await ProcessUploadCoreAsync(request);
	}

	public virtual DropSummaryResult GetDropSummary(int pin)
	{
		var payload = _dropService.GetDrop(pin);
		if (payload == null)
		{
			return DropSummaryResult.Failed();
		}

		_dropService.MarkDropRetrieved(pin);

		return DropSummaryResult.Succeeded(payload);
	}

	public DropStatusResult GetDropStatus(int pin, string token)
	{
		if (string.IsNullOrWhiteSpace(token))
		{
			return DropStatusResult.Failed("Drop not found or invalid burn token.");
		}

		var payload = _dropService.GetDrop(pin);
		if (payload != null)
		{
			byte[] candidateBytes = Encoding.UTF8.GetBytes(token);
			byte[] expectedBytes = Encoding.UTF8.GetBytes(payload.BurnToken);
			if (!CryptographicOperations.FixedTimeEquals(candidateBytes, expectedBytes))
			{
				return DropStatusResult.Failed("Drop not found or invalid burn token.");
			}

			bool isRetrieved = _dropService.IsDropRetrieved(pin);
			return DropStatusResult.Succeeded("active", isRetrieved);
		}

		if (_dropService.IsDropBurnt(token))
		{
			return DropStatusResult.Succeeded("burnt", isRetrieved: true);
		}

		return DropStatusResult.Failed("Drop not found or has expired.");
	}

	public virtual FileDownloadResult GetFileForDownload(int pin, string fileId)
	{
		var payload = _dropService.GetDrop(pin);
		if (payload == null)
		{
			return FileDownloadResult.Failed("Invalid PIN or payload has expired.");
		}

		var fileMeta = payload.Files.FirstOrDefault(f => f.Id == fileId);
		if (fileMeta == null)
		{
			return FileDownloadResult.Failed("File not found in this drop.");
		}

		if (!_dropService.PayloadFileExists(fileMeta.Id))
		{
			return FileDownloadResult.Failed("File no longer exists on the server.");
		}

		var path = _dropService.GetPhysicalFilePath(fileMeta.Id);

		// Extend the TTL on download retrieval
		_dropService.ExtendDropTtl(pin);
		_dropService.MarkDropRetrieved(pin);

		return FileDownloadResult.Succeeded(path, fileMeta.ContentType, fileMeta.OriginalName);
	}

	public virtual ZipDownloadResult GetFilesForZip(int pin)
	{
		var payload = _dropService.GetDrop(pin);
		if (payload == null)
		{
			return ZipDownloadResult.Failed("Invalid PIN or payload has expired.");
		}

		var files = new List<ZipFileEntry>();
		foreach (var f in payload.Files)
		{
			if (_dropService.PayloadFileExists(f.Id))
			{
				files.Add(new ZipFileEntry(_dropService.GetPhysicalFilePath(f.Id), f.OriginalName));
			}
		}

		if (files.Count > 0)
		{
			_dropService.ExtendDropTtl(pin);
			_dropService.MarkDropRetrieved(pin);
		}

		return ZipDownloadResult.Succeeded(files);
	}

	public bool BurnFile(int pin, string fileId)
	{
		return _dropService.DeleteFile(pin, fileId);
	}

	public virtual bool CancelDrop(int pin, string? token)
	{
		return _dropService.DeleteDrop(pin, token);
	}

	private static int? ComputeExpiresInMinutes(DropPayload? createdDrop, int? requestedExpiryMinutes)
	{
		if (createdDrop == null)
		{
			return requestedExpiryMinutes ?? 10;
		}

		if (createdDrop.ExpiresAt == null)
		{
			return null;
		}

		return (int)Math.Round((createdDrop.ExpiresAt.Value - createdDrop.CreatedAt).TotalMinutes);
	}

	/// <summary>
	/// Renders a byte ceiling as a compact human-readable limit (e.g. 524288000 becomes "500MB", 1073741824 becomes "1GB").
	/// </summary>
	private static string FormatByteLimit(long bytes)
	{
		const long mebibyte = 1024L * 1024;
		const long gibibyte = mebibyte * 1024;

		if (bytes >= gibibyte && bytes % gibibyte == 0)
		{
			return $"{bytes / gibibyte}GB";
		}

		if (bytes >= mebibyte)
		{
			return $"{Math.Round((double)bytes / mebibyte, 2).ToString("0.##", System.Globalization.CultureInfo.InvariantCulture)}MB";
		}

		return $"{bytes} bytes";
	}
}
