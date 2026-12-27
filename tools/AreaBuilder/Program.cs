// Builds an area file (boundary, streets, patrol sections of 4-8 streets) from OpenStreetMap.
//
//   dotnet run --project tools/AreaBuilder -- <boundary.geojson> <areaId> "<Area name>" "<City>" "<Province>" <output.json> [overpass-dump.json]
//
// The boundary is one ward from the Municipal Demarcation Board, saved as GeoJSON (see README.md). The number of a relation on
// openstreetmap.org works too, but the wards there are from before 2016.
//
//   dotnet run --project tools/AreaBuilder -- --extend <boundary.geojson> <area.json> [overpass-dump.json]
//
// adds the streets of a ward that has grown, as new sections of about 2 km. Existing sections and streets are not changed.
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;

if (args is ["--halve", var halveFile, ..]) return Halve.Run(halveFile, args.Length > 2 ? double.Parse(args[2]) : 1500);
var old = args is ["--extend", _, var grown, ..] ? JsonNode.Parse(File.ReadAllText(grown))! : null;
if (old != null) args = [args[1], (string)old["id"]!, (string)old["name"]!, (string)old["city"]!, (string)old["province"]!, args[2], .. args[3..]];
if (args.Length < 6) { Console.Error.WriteLine("Usage: <boundary.geojson> <areaId> <name> <city> <province> <output.json> [dump.json]"); return 1; }
var (MinStreets, MaxStreets, TargetLength, lengthWeight) = old == null ? (4, 8, 4200.0, 40) : (2, 6, 1900.0, 300);
const double LongStreet = 1150, PartLength = 800;
var (relId, areaId, areaName, city, province, output) = (args[0], args[1], args[2], args[3], args[4], args[5]);
var official = File.Exists(relId) ? OfficialRings(relId) : null;
if (official == null && old != null) { Console.Error.WriteLine("--extend needs the GeoJSON file of the new boundary."); return 1; }
if (official == null && !long.TryParse(relId, out _)) { Console.Error.WriteLine("The boundary must be a GeoJSON file or the number of a relation."); return 1; }

string raw;
if (args.Length > 6) raw = File.ReadAllText(args[6]);
else
{
    string N(double v) => v.ToString("0.#####", System.Globalization.CultureInfo.InvariantCulture);
    string Box(double more) => $"{N(official!.Min(r => r.Min(p => p.Lat)) - more)},{N(official!.Min(r => r.Min(p => p.Lon)) - more)},{N(official!.Max(r => r.Max(p => p.Lat)) + more)},{N(official!.Max(r => r.Max(p => p.Lon)) + more)}";
    var query = official != null ? $"""
        [out:json][timeout:120];
        way({Box(0)})["highway"~"^(residential|tertiary|secondary|unclassified|living_street|road)$"]["name"];
        out geom;
        node({Box(.03)})["place"="suburb"];
        out;
        """ : $"""
        [out:json][timeout:120];
        rel({relId});out geom;
        map_to_area->.w;
        way(area.w)["highway"~"^(residential|tertiary|secondary|unclassified|living_street|road)$"]["name"];
        out geom;
        rel({relId});
        node(around:3000)["place"="suburb"];
        out;
        """;
    using var http = new HttpClient { Timeout = TimeSpan.FromMinutes(3) };
    http.DefaultRequestHeaders.UserAgent.ParseAdd("community-watch-area-builder/1.0");
    var res = await http.PostAsync("https://overpass-api.de/api/interpreter", new FormUrlEncodedContent([new("data", query)]));
    res.EnsureSuccessStatusCode();
    raw = await res.Content.ReadAsStringAsync();
}

using var doc = JsonDocument.Parse(raw);
var elements = doc.RootElement.GetProperty("elements").EnumerateArray().ToList();
string? Tag(JsonElement e, string k) => e.TryGetProperty("tags", out var t) && t.TryGetProperty(k, out var v) ? v.GetString() : null;
List<P> Geometry(JsonElement e) => e.GetProperty("geometry").EnumerateArray().Where(g => g.ValueKind == JsonValueKind.Object)
    .Select(g => new P(g.GetProperty("lat").GetDouble(), g.GetProperty("lon").GetDouble())).ToList();

// ---- boundary
var rings = official ?? [];
if (official == null) {
var rel = elements.First(e => e.GetProperty("type").GetString() == "relation" && e.GetProperty("id").GetInt64().ToString() == relId);
var pieces = rel.GetProperty("members").EnumerateArray()
    .Where(m => m.GetProperty("type").GetString() == "way" && m.GetProperty("role").GetString() != "inner").Select(Geometry).ToList();
while (pieces.Count > 0)
{
    var ring = pieces[0]; pieces.RemoveAt(0);
    while (ring[0] != ring[^1])
    {
        var i = pieces.FindIndex(p => p[0] == ring[^1] || p[^1] == ring[^1]);
        if (i < 0) break;
        var next = pieces[i]; pieces.RemoveAt(i);
        if (next[0] != ring[^1]) next.Reverse();
        ring.AddRange(next.Skip(1));
    }
    rings.Add(ring);
}
}
Geo.Lat0 = rings[0].Average(p => p.Lat);
List<P> Line(JsonNode? l) => l!.AsArray().Select(p => new P((double)p![0]!, (double)p[1]!)).ToList();
var oldRings = old == null ? [] : old["boundary"]!.AsArray().Select(Line).ToList();
var oldStreets = (old?["streets"]!.AsArray() ?? []).Select(s => (Name: (string)s!["name"]!, Lines: s["lines"]!.AsArray().Select(Line).ToList())).ToLookup(s => s.Name, s => s.Lines);
bool Near(P p, List<P> r) => Geo.Inside(p, r) || Geo.DistToLine(p, r) < 30;
// When extending: of a street that is already in the ward only the part outside the old boundary, and of a new one everything.
bool InArea(P p, string street) => rings.Any(r => Near(p, r)) && !(oldStreets.Contains(street) && oldRings.Any(r => Near(p, r)));

// ---- streets: clip to the boundary, then cut very long streets into walkable parts
var streets = new List<Unit>();
var ways = elements.Where(e => e.GetProperty("type").GetString() == "way" && e.TryGetProperty("geometry", out _)
    && Tag(e, "highway") is { } h && h is not ("primary" or "service") && Tag(e, "name") != null);
foreach (var g in ways.GroupBy(w => Tag(w, "name")!))
{
    var lines = new List<List<P>>();
    foreach (var w in g)
    {
        var cur = new List<P>();
        foreach (var p in Geo.Densify(Geometry(w), 15))
        {
            if (InArea(p, g.Key)) cur.Add(p);
            else { if (cur.Count > 1) lines.Add(cur); cur = []; }
        }
        if (cur.Count > 1) lines.Add(cur);
    }
    var total = lines.Sum(Geo.Length);
    if (total < (oldStreets.Contains(g.Key) ? 60 : 25)) continue;
    if (old != null && !lines.Any(l => l.Count(p => rings.Any(r => Geo.Inside(p, r))) > 1)) continue; // the end of a street of the next ward
    var parts = total > LongStreet ? (int)Math.Ceiling(total / PartLength) : 1;
    if (parts == 1) { streets.Add(new Unit(g.Key, Further(g.Key, lines), lines)); continue; }

    var pts = lines.SelectMany(l => l).Select(Geo.XY).ToList();
    double mx = pts.Average(p => p.X), my = pts.Average(p => p.Y);
    double sxx = pts.Sum(p => (p.X - mx) * (p.X - mx)), syy = pts.Sum(p => (p.Y - my) * (p.Y - my)), sxy = pts.Sum(p => (p.X - mx) * (p.Y - my));
    var angle = 0.5 * Math.Atan2(2 * sxy, sxx - syy);
    double Along(P p) { var (x, y) = Geo.XY(p); return (x - mx) * Math.Cos(angle) + (y - my) * Math.Sin(angle); }
    var sorted = lines.SelectMany(l => l).Select(Along).Order().ToList();
    var cuts = Enumerable.Range(1, parts - 1).Select(i => sorted[sorted.Count * i / parts]).ToList();
    var buckets = Enumerable.Range(0, parts).Select(_ => new List<List<P>>()).ToList();
    foreach (var l in lines)
    {
        int Bucket(P p) { var a = Along(p); return cuts.Count(c => a >= c); }
        var b = Bucket(l[0]); var cur = new List<P> { l[0] };
        foreach (var p in l.Skip(1))
        {
            cur.Add(p);
            var nb = Bucket(p);
            if (nb == b) continue;
            buckets[b].Add(cur); cur = [p]; b = nb;
        }
        if (cur.Count > 1) buckets[b].Add(cur);
    }
    var northSouth = Math.Abs(Math.Sin(angle)) > Math.Abs(Math.Cos(angle));
    var ascending = northSouth ? Math.Sin(angle) > 0 : Math.Cos(angle) > 0;
    var (lo, hi) = northSouth ? ("south", "north") : ("west", "east");
    for (var i = 0; i < parts; i++)
    {
        var pos = ascending ? i : parts - 1 - i;
        var label = pos == 0 ? lo : pos == parts - 1 ? hi : parts == 3 ? "middle" : $"middle {pos}";
        if (buckets[i].Count > 0) streets.Add(new Unit(g.Key, Further(g.Key, buckets[i]) is { } far ? $"{far} {i + 1}" : label, buckets[i]));
    }
}

if (streets.Count == 0) { Console.WriteLine("No streets to add."); return 0; }
// The new end of a street that is already in the ward, seen from the part that was there.
string? Further(string name, List<List<P>> lines)
{
    var was = oldStreets[name].SelectMany(l => l).SelectMany(l => l).ToList();
    if (was.Count == 0) return null;
    var now = lines.SelectMany(l => l).ToList(); var (x, y) = Geo.XY(new P(now.Average(p => p.Lat), now.Average(p => p.Lon))); var (u, v) = Geo.XY(new P(was.Average(p => p.Lat), was.Average(p => p.Lon)));
    return "far " + (Math.Abs(y - v) > Math.Abs(x - u) ? y > v ? "north" : "south" : x > u ? "east" : "west");
}

// ---- which streets touch
var n = streets.Count;
var near = new bool[n, n];
for (var i = 0; i < n; i++)
    for (var j = i + 1; j < n; j++)
    {
        var (a, b) = (streets[i], streets[j]);
        if (a.MinX > b.MaxX + 40 || b.MinX > a.MaxX + 40 || a.MinY > b.MaxY + 40 || b.MinY > a.MaxY + 40) continue;
        near[i, j] = near[j, i] = a.Pts.Any(p => b.Pts.Any(q => (p.X - q.X) * (p.X - q.X) + (p.Y - q.Y) * (p.Y - q.Y) < 30 * 30));
    }

// ---- group into sections: compact, connected, 4-8 streets, similar walking distance (simulated annealing, fixed seed)
var totalLen = streets.Sum(s => s.Len);
var k = Math.Clamp((int)Math.Round(totalLen / TargetLength), (int)Math.Ceiling(n / (MaxStreets - 1.0)), Math.Max(1, n / MinStreets));
double SectionCost(List<int> m)
{
    if (m.Count == 0) return 1e7;
    double w = 0, x = 0, y = 0, len = 0;
    foreach (var i in m) { var s = streets[i]; w += s.Len + 100; x += s.Cx * (s.Len + 100); y += s.Cy * (s.Len + 100); len += s.Len; }
    x /= w; y /= w;
    double spread = 0;
    foreach (var i in m) { var s = streets[i]; spread += (s.Var + (s.Cx - x) * (s.Cx - x) + (s.Cy - y) * (s.Cy - y)) * (s.Len + 100); }
    var cost = spread / 1e6;
    var seen = new HashSet<int> { m[0] }; var stack = new Stack<int>(seen); 
    while (stack.Count > 0) { var i = stack.Pop(); foreach (var j in m) if (near[i, j] && seen.Add(j)) stack.Push(j); }
    cost += (m.Count - seen.Count) * 350;
    var distinct = m.Select(i => streets[i].Name).Distinct().Count();
    cost += (m.Count - distinct) * 500;
    if (distinct < MinStreets) cost += (MinStreets - distinct) * 4000;
    if (distinct > MaxStreets) cost += (distinct - MaxStreets) * 4000;
    var over = (len - TargetLength) / 1000; cost += over * over * lengthWeight;
    return cost;
}
List<List<int>> best = []; var bestCost = double.MaxValue;
for (var run = 0; run < 6; run++)
{
    var rnd = new Random(42 + run);
    var seeds = new List<int> { rnd.Next(n) };
    while (seeds.Count < k)
        seeds.Add(Enumerable.Range(0, n).Where(i => !seeds.Contains(i)).MaxBy(i => seeds.Min(s => D2(i, s)) * (0.6 + rnd.NextDouble())));
    double D2(int i, int j) => Math.Pow(streets[i].Cx - streets[j].Cx, 2) + Math.Pow(streets[i].Cy - streets[j].Cy, 2);
    var of = new int[n]; var sec = Enumerable.Range(0, k).Select(_ => new List<int>()).ToList();
    for (var i = 0; i < n; i++) { of[i] = Enumerable.Range(0, k).MinBy(c => D2(i, seeds[c])); sec[of[i]].Add(i); }
    var neighbours = Enumerable.Range(0, n).Select(i => Enumerable.Range(0, n).Where(j => j != i).OrderBy(j => near[i, j] ? 0 : D2(i, j)).Take(14).ToArray()).ToArray();
    var costs = sec.Select(SectionCost).ToArray(); var total = costs.Sum();
    const int steps = 900_000;
    for (var step = 0; step < steps; step++)
    {
        var temp = 400 * Math.Pow(0.002, step / (double)steps);
        var i = rnd.Next(n); var j = neighbours[i][rnd.Next(neighbours[i].Length)];
        int a = of[i], b = of[j]; if (a == b) continue;
        var swap = rnd.Next(3) == 0;
        var na = sec[a].Where(x => x != i).ToList(); var nb = sec[b].Append(i).ToList();
        if (swap) { na.Add(j); nb.Remove(j); }
        double ca = SectionCost(na), cb = SectionCost(nb), delta = ca + cb - costs[a] - costs[b];
        if (delta > 0 && rnd.NextDouble() > Math.Exp(-delta / temp)) continue;
        sec[a] = na; sec[b] = nb; costs[a] = ca; costs[b] = cb; total += delta; of[i] = b; if (swap) of[j] = a;
    }
    Console.WriteLine($"run {run}: cost {total:0}");
    if (total < bestCost) { bestCost = total; best = sec.Select(s => s.ToList()).ToList(); }
}

// ---- name sections after the nearest suburb, numbered north to south
var suburbs = elements.Where(e => e.GetProperty("type").GetString() == "node" && Tag(e, "place") == "suburb")
    .Select(e => (Name: Tag(e, "name")!, Pos: Geo.XY(new P(e.GetProperty("lat").GetDouble(), e.GetProperty("lon").GetDouble())))).ToList();
string Suburb(List<int> m) => suburbs.Count == 0 ? areaName : m.SelectMany(i => streets[i].Pts)
    .GroupBy(p => suburbs.MinBy(s => Math.Pow(s.Pos.X - p.X, 2) + Math.Pow(s.Pos.Y - p.Y, 2)).Name).MaxBy(g => g.Count())!.Key
    .Replace("Monumentpark", "Monument Park");
var ordered = best.OrderByDescending(m => m.Average(i => streets[i].Cy)).ToList();
var perSuburb = new Dictionary<string, int>();
var sections = ordered.Select((m, idx) =>
{
    var sub = Suburb(m); perSuburb[sub] = perSuburb.GetValueOrDefault(sub) + 1;
    return new { id = $"{areaId}-{idx + 1:00}", number = idx + 1, name = $"{sub} {perSuburb[sub]}", suburb = sub, length = Math.Round(m.Sum(i => streets[i].Len)), members = m };
}).ToList();

if (old != null) return Extend();
double[] Pt(P p) => [Math.Round(p.Lat, 6), Math.Round(p.Lon, 6)];
var result = new
{
    id = areaId, name = areaName, city, province, source = official != null ? "Streets: OpenStreetMap (ODbL). Boundary: Municipal Demarcation Board, wards 2026" : $"OpenStreetMap relation {relId} (ODbL)",
    boundary = rings.Select(r => Geo.Simplify(r, 4).Select(Pt)),
    sections = sections.Select(s => new { s.id, s.number, s.name, s.suburb, s.length }),
    streets = sections.SelectMany(s => s.members.OrderBy(i => streets[i].Name).Select(i => new
    {
        id = $"{areaId}-s{i + 1:000}", name = streets[i].Name, part = streets[i].Part, section = s.id, length = Math.Round(streets[i].Len),
        lines = streets[i].Lines.Select(l => Geo.Simplify(l, 2).Select(Pt))
    }))
};
File.WriteAllText(output, JsonSerializer.Serialize(result, new JsonSerializerOptions { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping }));
foreach (var s in sections)
    Console.WriteLine($"{s.number,2} {s.name,-24} {s.members.Count} streets {s.length / 1000:0.0} km  cost {SectionCost(s.members):0}  {string.Join(", ", s.members.Select(i => streets[i].Name + (streets[i].Part is { } p ? $" ({p})" : "")))}");
Console.WriteLine($"{n} street parts, {sections.Count} sections -> {output}");
if (sections.Any(s => s.members.Select(i => streets[i].Name).Distinct().Count() is var c && (c < MinStreets || c > MaxStreets))) Console.WriteLine("WARNING: some sections fall outside 4-8 streets.");
return 0;

int Extend()
{
    static int Last(JsonNode list, string pattern) => list.AsArray().Max(x => int.Parse(System.Text.RegularExpressions.Regex.Match((string)x!["id"]!, pattern).Groups[1].Value));
    JsonArray Points(List<P> l, double tolerance) => [.. Geo.Simplify(l, tolerance).Select(p => (JsonNode)new JsonArray(JsonValue.Create(Math.Round(p.Lat, 6)), JsonValue.Create(Math.Round(p.Lon, 6))))];
    var (secs, strs) = (old!["sections"]!.AsArray(), old["streets"]!.AsArray());
    int id = Last(secs, @"-(\d+)b?$"), street = Last(strs, @"-s(\d+)$"), number = secs.Max(s => (int)s!["number"]!);
    var names = secs.GroupBy(s => (string)s!["suburb"]!).ToDictionary(g => g.Key, g => g.Count());
    foreach (var m in ordered)
    {
        var (sub, key) = (Suburb(m), $"{areaId}-{++id:00}"); names[sub] = names.GetValueOrDefault(sub) + 1;
        secs.Add(new JsonObject { ["id"] = key, ["number"] = ++number, ["name"] = $"{sub} {names[sub]}", ["suburb"] = sub, ["length"] = Math.Round(m.Sum(i => streets[i].Len)) });
        foreach (var s in m.Select(i => streets[i]).OrderBy(s => s.Name))
            strs.Add(new JsonObject { ["id"] = $"{areaId}-s{++street:000}", ["name"] = s.Name, ["part"] = s.Part, ["section"] = key, ["length"] = Math.Round(s.Len), ["lines"] = new JsonArray([.. s.Lines.Select(l => Points(l, 2))]) });
        Console.WriteLine($"{number,3} {key} {sub} {names[sub]}: {m.Sum(i => streets[i].Len) / 1000:0.0} km, cost {SectionCost(m):0}, {string.Join(", ", m.Select(i => $"{streets[i].Name}{(streets[i].Part is { } p ? $" ({p})" : "")} {streets[i].Len:0}"))}");
    }
    old["boundary"] = new JsonArray([.. rings.Select(r => Points(r, 4))]);
    old["source"] = "Streets: OpenStreetMap (ODbL). Boundary: Municipal Demarcation Board, wards 2026";
    File.WriteAllText(output, old.ToJsonString(new JsonSerializerOptions { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping }));
    Console.WriteLine($"{n} street parts, {ordered.Count} new sections -> {output}");
    return 0;
}

static List<List<P>> OfficialRings(string file)
{
    using var doc = JsonDocument.Parse(File.ReadAllText(file));
    var g = doc.RootElement.GetProperty("features")[0].GetProperty("geometry"); var c = g.GetProperty("coordinates");
    var polygons = g.GetProperty("type").GetString() == "MultiPolygon" ? c.EnumerateArray().ToList() : [c];
    return polygons.Select(p => p[0].EnumerateArray().Select(q => new P(q[1].GetDouble(), q[0].GetDouble())).ToList()).ToList();
}

record struct P(double Lat, double Lon);

class Unit
{
    public string Name; public string? Part; public List<List<P>> Lines; public List<(double X, double Y)> Pts;
    public double Len, Cx, Cy, Var, MinX, MaxX, MinY, MaxY;
    public Unit(string name, string? part, List<List<P>> lines)
    {
        Name = name; Part = part; Lines = lines; Len = lines.Sum(Geo.Length); Pts = lines.SelectMany(l => l).Select(Geo.XY).ToList();
        Cx = Pts.Average(p => p.X); Cy = Pts.Average(p => p.Y); Var = Pts.Average(p => (p.X - Cx) * (p.X - Cx) + (p.Y - Cy) * (p.Y - Cy));
        MinX = Pts.Min(p => p.X); MaxX = Pts.Max(p => p.X); MinY = Pts.Min(p => p.Y); MaxY = Pts.Max(p => p.Y);
    }
}

static class Geo
{
    public static double Lat0;
    public static (double X, double Y) XY(P p) => (p.Lon * 111320 * Math.Cos(Lat0 * Math.PI / 180), p.Lat * 110574);
    public static double Dist(P a, P b) { var (x, y) = XY(a); var (u, v) = XY(b); return Math.Sqrt((x - u) * (x - u) + (y - v) * (y - v)); }
    public static double Length(List<P> l) { double t = 0; for (var i = 1; i < l.Count; i++) t += Dist(l[i - 1], l[i]); return t; }
    public static IEnumerable<P> Densify(List<P> l, double step)
    {
        yield return l[0];
        for (var i = 1; i < l.Count; i++)
        {
            var c = Math.Max(1, (int)Math.Ceiling(Dist(l[i - 1], l[i]) / step));
            for (var j = 1; j <= c; j++) yield return new P(l[i - 1].Lat + (l[i].Lat - l[i - 1].Lat) * j / c, l[i - 1].Lon + (l[i].Lon - l[i - 1].Lon) * j / c);
        }
    }
    public static bool Inside(P p, List<P> r)
    {
        var c = false;
        for (int i = 0, j = r.Count - 1; i < r.Count; j = i++)
            if (r[i].Lat > p.Lat != r[j].Lat > p.Lat && p.Lon < (r[j].Lon - r[i].Lon) * (p.Lat - r[i].Lat) / (r[j].Lat - r[i].Lat) + r[i].Lon) c = !c;
        return c;
    }
    static double SegDist((double X, double Y) p, (double X, double Y) a, (double X, double Y) b)
    {
        double dx = b.X - a.X, dy = b.Y - a.Y, l = dx * dx + dy * dy, t = l == 0 ? 0 : Math.Clamp(((p.X - a.X) * dx + (p.Y - a.Y) * dy) / l, 0, 1);
        double x = p.X - a.X - t * dx, y = p.Y - a.Y - t * dy; return Math.Sqrt(x * x + y * y);
    }
    public static double DistToLine(P p, List<P> l) { var q = XY(p); var m = double.MaxValue; for (var i = 1; i < l.Count; i++) m = Math.Min(m, SegDist(q, XY(l[i - 1]), XY(l[i]))); return m; }
    public static List<P> Simplify(List<P> l, double tol)
    {
        if (l.Count < 3) return l;
        int at = 0; double max = 0;
        var closed = l[0] == l[^1];
        for (var i = 1; i < l.Count - 1; i++) { var d = closed ? Dist(l[i], l[0]) : SegDist(XY(l[i]), XY(l[0]), XY(l[^1])); if (d > max) (max, at) = (d, i); }
        if (max <= tol) return [l[0], l[^1]];
        return [.. Simplify(l[..(at + 1)], tol), .. Simplify(l[at..], tol).Skip(1)];
    }
}
