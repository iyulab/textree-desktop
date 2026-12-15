using System.Net;
using System.Net.Http.Json;
using Microsoft.Extensions.DependencyInjection;
using Textree.Host.Contracts;
using Textree.Host.Rag;
using Xunit;

// Error-boundary tests for POST /index. A vault is a live directory tree: a change notification
// can name a file that is already gone by the time indexing runs. That race is a normal condition
// of watching a filesystem, not a server fault, so it must not surface as an unhandled failure.
public sealed class IndexEndpointTests
{
    [Fact]
    public async Task Index_reports_gone_when_source_no_longer_exists()
    {
        var vault = Directory.CreateTempSubdirectory("index-endpoint-tests-").FullName;
        try
        {
            using var factory = new ChatEndpointTests.Factory(new NoopGenerator());
            var client = factory.CreateClient();

            var resp = await client.PostAsJsonAsync("/index",
                new { vaultPath = vault, path = Path.Combine(vault, "vanished.md") });

            Assert.Equal(HttpStatusCode.NotFound, resp.StatusCode);
            Assert.NotEqual(HttpStatusCode.InternalServerError, resp.StatusCode);
        }
        finally
        {
            Directory.Delete(vault, recursive: true);
        }
    }

    [Fact]
    public async Task Index_rejects_blank_paths_at_the_edge()
    {
        using var factory = new ChatEndpointTests.Factory(new NoopGenerator());
        var client = factory.CreateClient();

        var resp = await client.PostAsJsonAsync("/index", new { vaultPath = "", path = "" });

        Assert.Equal(HttpStatusCode.BadRequest, resp.StatusCode);
    }

    [Fact]
    public async Task Forget_rejects_a_blank_folder_and_forgets_one_that_was_never_indexed()
    {
        using var factory = new ChatEndpointTests.Factory(new NoopGenerator());
        var client = factory.CreateClient();

        var blank = await client.PostAsJsonAsync("/forget", new { vaultPath = "" });
        var never = await client.PostAsJsonAsync("/forget",
            new { vaultPath = Path.Combine(Path.GetTempPath(), "never-indexed-" + Guid.NewGuid().ToString("n")) });

        Assert.Equal(HttpStatusCode.BadRequest, blank.StatusCode);
        Assert.Equal(HttpStatusCode.OK, never.StatusCode);
    }

    [Fact]
    [Trait("Category", "Integration")]
    public async Task Search_that_finds_nothing_says_whether_the_folder_is_still_being_read()
    {
        var vault = Directory.CreateTempSubdirectory("search-endpoint-tests-").FullName;
        using var factory = new ChatEndpointTests.Factory(new NoopGenerator());
        var client = factory.CreateClient();
        var mgr = factory.Services.GetRequiredService<VaultManager>();
        for (var i = 0; i < 600 && !mgr.EmbedderReady; i++) await Task.Delay(100);
        Assert.True(mgr.EmbedderReady);

        async Task<SearchResponse> Search()
        {
            var resp = await client.PostAsJsonAsync("/search",
                new { vaultPath = vault, scopePath = vault, query = "refunds", limit = 5 });
            return (await resp.Content.ReadFromJsonAsync<SearchResponse>())!;
        }

        using (mgr.BeginReading(vault))
        {
            Assert.Equal("indexing", (await Search()).Status);

            // What is read already is answered from, however much is left.
            var note = Path.Combine(vault, "note.md");
            File.WriteAllText(note, "refunds are paid within thirty days");
            await mgr.MemorizeAsync(vault, note);
            var partly = await Search();
            Assert.NotEmpty(partly.Results);
            Assert.Equal("ok", partly.Status);
            Assert.True(await mgr.ForgetAsync(vault));
        }

        var read = await Search();
        Assert.Empty(read.Results);
        Assert.Equal("ok", read.Status);
    }

    private sealed class NoopGenerator : ITextGenerator
    {
        public bool Ready => true;
        public string? LastError => null;
        public Task PrepareAsync(CancellationToken ct) => Task.CompletedTask;

        public async IAsyncEnumerable<GenerationChunk> GenerateAsync(
            IReadOnlyList<ChatMessage> messages,
            GenerationOptions options,
            [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken ct = default)
        {
            await Task.CompletedTask;
            yield break;
        }
    }
}
