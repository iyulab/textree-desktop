using LMSupply;

namespace Textree.Host.Rag;

public enum ModelPhase { Idle, Downloading, Loading, Ready, Error }

public record ModelSnapshot(
    ModelPhase Phase, double OverallPercent, long BytesDownloaded,
    long TotalBytes, int FileIndex, int FileCount, string? Error)
{
    /// <summary>The model itself has arrived and only what it runs on is still being fetched.</summary>
    public bool Finishing { get; init; }

    public static readonly ModelSnapshot Idle =
        new(ModelPhase.Idle, 0, 0, 0, 0, 0, null);
}

/// <summary>
/// Thread-safe shared model download/readiness state. The embedder and generator each report
/// download progress here via an <see cref="IProgress{T}"/> adapter; /health reads the snapshots.
/// Snapshots are immutable records swapped via Volatile, so readers never see a torn value.
/// </summary>
public sealed class ModelStatus
{
    // Single writer per model slot (the background load loop); /health only reads. No CAS needed.
    private ModelSnapshot _embedder = ModelSnapshot.Idle;
    private ModelSnapshot _generator = ModelSnapshot.Idle;

    public ModelSnapshot Embedder => Volatile.Read(ref _embedder);
    public ModelSnapshot Generator => Volatile.Read(ref _generator);

    public IProgress<DownloadProgress> EmbedderProgress { get; }
    public IProgress<DownloadProgress> GeneratorProgress { get; }

    public ModelStatus()
    {
        EmbedderProgress = new SyncProgress(p => Report(ref _embedder, p));
        GeneratorProgress = new SyncProgress(p => Report(ref _generator, p));
    }

    // Progress callbacks mean bytes are moving → Downloading; the load loop drives Loading/Ready/Error explicitly.
    private static void Report(ref ModelSnapshot slot, DownloadProgress p)
    {
        var (done, total) = WholeDownloadBytes(p);
        // One preparation can be several downloads in a row (the model, then its runtime). Once one has
        // finished, a later one that is smaller or of unknown size is the end of the same preparation:
        // the finished one stays, so the bar does not start over. A larger one is shown as its own.
        var cur = Volatile.Read(ref slot);
        if (cur.Phase == ModelPhase.Downloading && cur.OverallPercent >= 100
            && p.OverallPercentComplete < 100 && total < cur.TotalBytes)
        {
            Volatile.Write(ref slot, cur with { Finishing = true });
            return;
        }
        Volatile.Write(ref slot, new ModelSnapshot(
            ModelPhase.Downloading, p.OverallPercentComplete, done,
            total, p.CurrentFileIndex, p.TotalFileCount, null));
    }

    // The snapshot's byte pair always describes the whole download, never one file of it.
    // DownloadProgress.BytesDownloaded/TotalBytes are per current file, so they only stand for the
    // whole outside a multi-file download. When some file's size is unknown there is no honest
    // whole-download byte count: report 0/0 and let OverallPercent carry the progress.
    private static (long Done, long Total) WholeDownloadBytes(DownloadProgress p)
    {
        if (p.OverallBytesDownloaded is { } done && p.OverallTotalBytes is { } total)
            return (done, total);
        return p.TotalFileCount == 0 ? (p.BytesDownloaded, p.TotalBytes) : (0, 0);
    }

    public void SetEmbedderPhase(ModelPhase phase) => SetPhase(ref _embedder, phase);
    public void SetGeneratorPhase(ModelPhase phase) => SetPhase(ref _generator, phase);
    public void SetEmbedderError(string msg) => SetError(ref _embedder, msg);
    public void SetGeneratorError(string msg) => SetError(ref _generator, msg);

    private static void SetPhase(ref ModelSnapshot slot, ModelPhase phase)
    {
        if (phase == ModelPhase.Error)
            throw new ArgumentException("Use SetEmbedderError/SetGeneratorError to enter the Error phase.", nameof(phase));
        var cur = Volatile.Read(ref slot);
        Volatile.Write(ref slot, cur with { Phase = phase, Error = null });
    }

    private static void SetError(ref ModelSnapshot slot, string msg)
    {
        var cur = Volatile.Read(ref slot);
        Volatile.Write(ref slot, cur with { Phase = ModelPhase.Error, Error = msg });
    }

    /// <summary>
    /// Synchronous <see cref="IProgress{T}"/> adapter that invokes the callback on the calling
    /// thread, guaranteeing test determinism and avoiding any captured
    /// <see cref="System.Threading.SynchronizationContext"/> scheduling.
    /// </summary>
    private sealed class SyncProgress(Action<DownloadProgress> on) : IProgress<DownloadProgress>
    {
        public void Report(DownloadProgress value) => on(value);
    }
}
