namespace Chuck.API.Services;

/**
 * <summary>
 * Extension point invoked during <see cref="IDropService.ExecuteBootSweep"/> after active drop metadata has been re-hydrated
 * and prior to orphaned file shredding, allowing add-on services to re-hydrate their own sidecars and register surviving filenames.
 * </summary>
 */
public interface IBootSweepHook
{
	/**
	 * <summary>
	 * Executes additional startup recovery against <paramref name="diskStoragePath"/> and records any surviving filenames
	 * (file name only, without directory path) in <paramref name="retainedFileNames"/> so the orphan shredder preserves them.
	 * </summary>
	 * <param name="diskStoragePath">Absolute path to the configured drop storage directory.</param>
	 * <param name="nowUtc">Current UTC timestamp evaluated for this boot sweep.</param>
	 * <param name="retainedFileNames">Case-insensitive set of filenames to preserve during orphan cleanup.</param>
	 */
	void OnBootSweep(string diskStoragePath, DateTime nowUtc, ISet<string> retainedFileNames);
}
