namespace Textree.Host;

public sealed class TextreeHostOptions
{
    // Named, not a tier alias: a tier can be given another model later, while the vectors already
    // stored in people's indexes belong to this one (384 dimensions, ~470 MB).
    public string EmbeddingModel { get; set; } = "multilingual-e5-small";

    /// <summary>
    /// The environment variable that moves <see cref="IndexRoot"/> — for a test run, which must not
    /// leave an index for every temporary folder in the user's own application data.
    /// </summary>
    public const string IndexRootSetting = "TEXTREE_INDEX_ROOT";

    public string IndexRoot { get; set; } =
        Environment.GetEnvironmentVariable(IndexRootSetting) is { Length: > 0 } root
            ? root
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                           "textree", "index");
}
