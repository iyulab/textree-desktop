using LMSupply;
using Textree.Host.Rag;
using Xunit;

public class ModelStatusTests
{
    [Fact]
    public void EmbedderProgress_callback_updates_snapshot_to_downloading()
    {
        var status = new ModelStatus();
        Assert.Equal(ModelPhase.Idle, status.Embedder.Phase);

        status.SetEmbedderPhase(ModelPhase.Downloading);
        // Second file of three: 0.4 GB already done before it, 0.8 GB of this 2.5 GB file.
        var progress = new DownloadProgress
        {
            FileName = "model.onnx.data",
            BytesDownloaded = 800_000_000,
            TotalBytes = 2_500_000_000,
            OverallBytesDownloaded = 1_200_000_000,
            OverallTotalBytes = 2_900_000_000,
            CurrentFileIndex = 2,
            TotalFileCount = 3,
        };
        status.EmbedderProgress.Report(progress);

        var snap = status.Embedder;
        Assert.Equal(ModelPhase.Downloading, snap.Phase);
        // Assert exact copy of the computed OverallPercentComplete — verifies Report reads the right property.
        Assert.Equal(progress.OverallPercentComplete, snap.OverallPercent);
        // The byte pair is the whole download, not the current file.
        Assert.Equal(1_200_000_000, snap.BytesDownloaded);
        Assert.Equal(2_900_000_000, snap.TotalBytes);
        Assert.Equal(2, snap.FileIndex);
        Assert.Equal(3, snap.FileCount);
        Assert.Null(snap.Error);
    }

    [Fact]
    public void Single_file_download_reports_that_files_bytes()
    {
        var status = new ModelStatus();
        status.GeneratorProgress.Report(new DownloadProgress
        {
            FileName = "model.gguf",
            BytesDownloaded = 300,
            TotalBytes = 1_000,
        });

        Assert.Equal(300, status.Generator.BytesDownloaded);
        Assert.Equal(1_000, status.Generator.TotalBytes);
    }

    [Fact]
    public void Multi_file_download_with_unknown_sizes_reports_no_bytes()
    {
        // Per-file bytes must not pass for the whole download: the "X / Y GB" detail would show
        // one file's size as if it were everything.
        var status = new ModelStatus();
        var progress = new DownloadProgress
        {
            FileName = "b.bin",
            BytesDownloaded = 300,
            TotalBytes = 1_000,
            CurrentFileIndex = 2,
            TotalFileCount = 4,
        };
        status.GeneratorProgress.Report(progress);

        Assert.Equal(0, status.Generator.BytesDownloaded);
        Assert.Equal(0, status.Generator.TotalBytes);
        Assert.Equal(progress.OverallPercentComplete, status.Generator.OverallPercent);
    }

    private static DownloadProgress Bytes(long done, long total) =>
        new() { FileName = "f", BytesDownloaded = done, TotalBytes = total };

    [Theory]
    [InlineData(10, 114)] // the runtime, smaller than the model
    [InlineData(0, 0)]    // size not known yet
    public void A_smaller_download_after_a_finished_one_does_not_start_the_bar_over(long done, long total)
    {
        var status = new ModelStatus();
        status.GeneratorProgress.Report(Bytes(4_930, 4_930));
        Assert.False(status.Generator.Finishing);

        status.GeneratorProgress.Report(Bytes(done, total));

        Assert.True(status.Generator.Finishing);
        Assert.Equal(100, status.Generator.OverallPercent);
        Assert.Equal(4_930, status.Generator.TotalBytes);
    }

    [Fact]
    public void A_larger_download_after_a_finished_one_is_shown_as_its_own()
    {
        var status = new ModelStatus();
        status.GeneratorProgress.Report(Bytes(114, 114));
        status.GeneratorProgress.Report(Bytes(0, 0));
        status.GeneratorProgress.Report(Bytes(493, 4_930));

        Assert.False(status.Generator.Finishing);
        Assert.Equal(4_930, status.Generator.TotalBytes);
        Assert.Equal(10, status.Generator.OverallPercent, 1);
    }

    [Fact]
    public void A_download_tried_again_after_an_error_starts_over()
    {
        var status = new ModelStatus();
        status.GeneratorProgress.Report(Bytes(4_930, 4_930));
        status.SetGeneratorError("failed");
        status.GeneratorProgress.Report(Bytes(10, 114));

        Assert.False(status.Generator.Finishing);
        Assert.Equal(114, status.Generator.TotalBytes);
    }

    [Fact]
    public void SetEmbedderError_moves_phase_to_error_with_message()
    {
        var status = new ModelStatus();
        status.SetEmbedderError("download failed");
        Assert.Equal(ModelPhase.Error, status.Embedder.Phase);
        Assert.Equal("download failed", status.Embedder.Error);
    }

    [Fact]
    public void Generator_and_embedder_snapshots_are_independent()
    {
        var status = new ModelStatus();
        status.SetGeneratorPhase(ModelPhase.Ready);
        Assert.Equal(ModelPhase.Ready, status.Generator.Phase);
        Assert.Equal(ModelPhase.Idle, status.Embedder.Phase);
    }

    [Fact]
    public void SetEmbedderPhase_Error_throws_ArgumentException()
    {
        var status = new ModelStatus();
        Assert.Throws<ArgumentException>(() => status.SetEmbedderPhase(ModelPhase.Error));
        // The correct path to Error phase is SetEmbedderError (covered by SetEmbedderError_moves_phase_to_error_with_message).
    }
}
