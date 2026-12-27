namespace Chuck.API.Services;

/**
 * <summary>
 * Contributes public capability identifiers advertised by <c>GET /api/v1/config</c> so clients can adapt to features enabled on this instance.
 * </summary>
 */
public interface IInstanceCapabilityProvider
{
	/**
	 * <summary>
	 * Returns the capability identifiers provided by this component.
	 * </summary>
	 */
	IEnumerable<string> GetCapabilities();
}
