// Runs the app on this computer without Node.js. A browser tab at /__engine runs the real server code from /server
// with stand-ins for Cloudflare's features; this program passes requests to it and provides the SQLite database.
// The database is in memory, so every start is empty. For testing only: it trusts everyone who can reach it.
using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.FileProviders;

var root = args.FirstOrDefault(a => !a.StartsWith("--")) ?? Directory.GetCurrentDirectory();
var builder = WebApplication.CreateBuilder();
builder.WebHost.UseUrls($"http://localhost:{args.FirstOrDefault(a => a.StartsWith("--port="))?[7..] ?? "5180"}"); // another port runs a second copy with its own database
builder.Logging.SetMinimumLevel(LogLevel.Warning);
var app = builder.Build();

var db = new SqliteConnection("Data Source=:memory:"); db.Open();
WebSocket? engine = null; var engineLock = new SemaphoreSlim(1, 1);
var answers = new ConcurrentDictionary<string, TaskCompletionSource<JsonNode>>();
var sockets = new ConcurrentDictionary<string, (WebSocket Socket, SemaphoreSlim Lock)>();

static async Task Write(WebSocket s, SemaphoreSlim gate, string text)
{
    await gate.WaitAsync();
    try { if (s.State == WebSocketState.Open) await s.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, default); }
    catch (WebSocketException) { }
    finally { gate.Release(); }
}
static async Task<string?> Read(WebSocket s)
{
    var buffer = new byte[64 * 1024]; using var ms = new MemoryStream();
    try
    {
        while (true)
        {
            var r = await s.ReceiveAsync(buffer, default);
            if (r.MessageType == WebSocketMessageType.Close) return null;
            ms.Write(buffer, 0, r.Count);
            if (r.EndOfMessage) return Encoding.UTF8.GetString(ms.ToArray());
        }
    }
    catch (WebSocketException) { return null; }
}
Task Tell(object message) => engine is { State: WebSocketState.Open } e ? Write(e, engineLock, JsonSerializer.Serialize(message)) : Task.CompletedTask;

app.UseWebSockets();
app.MapPost("/__sql", async (HttpContext c) =>
{
    var body = (await JsonNode.ParseAsync(c.Request.Body))!;
    lock (db)
    {
        using var cmd = db.CreateCommand();
        var n = 0;
        cmd.CommandText = body["sql"]!.GetValue<string>();
        if (body["values"]!.AsArray().Count > 0) cmd.CommandText = System.Text.RegularExpressions.Regex.Replace(cmd.CommandText, @"\?", _ => $"@p{n++}");
        for (var i = 0; i < body["values"]!.AsArray().Count; i++)
        {
            var v = body["values"]![i];
            object value = v == null ? DBNull.Value : v is JsonObject o ? Convert.FromBase64String(o["blob"]!.GetValue<string>()) : v.GetValueKind() switch
            {
                JsonValueKind.String => v.GetValue<string>(), JsonValueKind.Number => v.AsValue().TryGetValue<long>(out var l) ? l : v.GetValue<double>(), _ => throw new Exception("Cloudflare does not accept this value type")
            };
            cmd.Parameters.AddWithValue($"@p{i}", value);
        }
        if (n != body["values"]!.AsArray().Count) return Results.Json(new { error = $"{n} placeholders, {body["values"]!.AsArray().Count} values" });
        try
        {
            using var r = cmd.ExecuteReader(); var rows = new List<Dictionary<string, object?>>();
            while (r.Read()) rows.Add(Enumerable.Range(0, r.FieldCount).ToDictionary(r.GetName, i => r.IsDBNull(i) ? null : r.GetValue(i) is byte[] b ? new { blob = Convert.ToBase64String(b) } : r.GetValue(i)));
            return Results.Json(new { rows });
        }
        catch (SqliteException e) { return Results.Json(new { error = e.Message }); }
    }
});
app.MapGet("/__engine", () => Results.Content(File.ReadAllText(Path.Combine(root, "tools/LocalTest/engine.html")).Replace("/*WRANGLER*/", File.ReadAllText(Path.Combine(root, "wrangler.jsonc"))), "text/html"));
app.MapGet("/__src/{**path}", (string path) =>
{
    var file = Path.GetFullPath(Path.Combine(root, path));
    if (!file.StartsWith(Path.GetFullPath(root)) || !File.Exists(file)) return Results.NotFound();
    // Cloudflare's bundler accepts plain JSON imports; browsers want them labelled.
    return file.EndsWith(".json") ? Results.File(file, "application/json") : Results.Text(File.ReadAllText(file).Replace(".json';", ".json' with { type: 'json' };"), "text/javascript", Encoding.UTF8);
});
app.Map("/__bridge", async (HttpContext c) =>
{
    engine = await c.WebSockets.AcceptWebSocketAsync();
    while (await Read(engine) is { } text)
    {
        var m = JsonNode.Parse(text)!; var id = m["id"]!.GetValue<string>();
        if (m["type"]!.GetValue<string>() == "answer") { if (answers.TryRemove(id, out var t)) t.SetResult(m); }
        else if (sockets.TryGetValue(id, out var s))
        {
            if (m["type"]!.GetValue<string>() == "send") await Write(s.Socket, s.Lock, m["data"]!.GetValue<string>());
            else try { await s.Socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", default); } catch (WebSocketException) { }
        }
    }
});

async Task Pass(HttpContext c)
{
    if (engine is not { State: WebSocketState.Open }) { c.Response.StatusCode = 503; return; }
    using var ms = new MemoryStream(); await c.Request.Body.CopyToAsync(ms);
    var id = Guid.NewGuid().ToString("N"); var done = answers[id] = new(TaskCreationOptions.RunContinuationsAsynchronously);
    var headers = c.Request.Headers.ToDictionary(h => h.Key, h => h.Value.ToString());
    headers["CF-Connecting-IP"] = c.Request.Headers["X-Test-Ip"].FirstOrDefault() ?? "127.0.0.1";
    await Tell(new { type = "request", id, method = c.Request.Method, url = $"http://{c.Request.Host}{c.Request.Path}{c.Request.QueryString}", headers, body = Convert.ToBase64String(ms.ToArray()) });
    var a = await done.Task.WaitAsync(TimeSpan.FromSeconds(30));
    var status = a["status"]!.GetValue<int>();
    if (status == 101)
    {
        var ws = await c.WebSockets.AcceptWebSocketAsync(); sockets[id] = (ws, new(1, 1));
        await Tell(new { type = "open", id });
        while (await Read(ws) is { } text) await Tell(new { type = "message", id, data = text });
        sockets.TryRemove(id, out _);
        await Tell(new { type = "closed", id });
        return;
    }
    c.Response.StatusCode = status;
    foreach (var h in a["headers"]!.AsArray()) c.Response.Headers.Append(h![0]!.GetValue<string>(), h[1]!.GetValue<string>());
    await c.Response.Body.WriteAsync(Convert.FromBase64String(a["body"]!.GetValue<string>()));
}
app.Map("/api/{**x}", Pass); app.Map("/hub", Pass); app.Map("/i/{**x}", Pass);

var csp = File.ReadAllLines(Path.Combine(root, "public/_headers")).Where(l => l.StartsWith("  ") && !l.Contains("Strict-Transport")).Select(l => l.Trim().Split(": ", 2)).ToArray();
var files = new PhysicalFileProvider(Path.GetFullPath(Path.Combine(root, "public")));
app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = files });
app.UseStaticFiles(new StaticFileOptions { FileProvider = files, OnPrepareResponse = c => { foreach (var h in csp) c.Context.Response.Headers[h[0]] = h[1]; c.Context.Response.Headers.CacheControl = "no-cache"; } });
app.Run();
