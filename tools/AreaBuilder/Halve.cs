using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;

/// <summary>Cuts the sections of an existing area file into two connected halves of similar walking distance.
/// The longer half keeps the old section id, and street ids never change, so bookings, memberships and walked streets stay valid.</summary>
static class Halve
{
    record Street(JsonNode Node, string Name, double Len, List<(double X, double Y)> Pts);

    public static int Run(string file, double leaveBelow)
    {
        var root = JsonNode.Parse(File.ReadAllText(file))!;
        Geo.Lat0 = (double)root["boundary"]![0]![0]![0]!;
        var streets = root["streets"]!.AsArray().Select(s => new Street(s!, (string)s!["name"]!, (double)s["length"]!,
            s["lines"]!.AsArray().SelectMany(l => Geo.Densify(l!.AsArray().Select(p => new P((double)p![0]!, (double)p[1]!)).ToList(), 15)).Select(Geo.XY).ToList())).ToList();
        var result = new List<(string Id, string Suburb, List<Street> Streets)>();
        foreach (var s in root["sections"]!.AsArray())
        {
            string id = (string)s!["id"]!, suburb = (string)s["suburb"]!;
            var all = streets.Where(x => (string)x.Node["section"]! == id).ToList();
            var (a, b) = all.Sum(x => x.Len) < leaveBelow ? (all, []) : Split(all);
            result.Add((id, suburb, a));
            if (b.Count > 0) result.Add((id + "b", suburb, b));
        }
        Balance(result);
        // Numbered north to south again, so neighbours on the map have nearby numbers.
        result = [.. result.OrderByDescending(r => r.Streets.SelectMany(s => s.Pts).Average(p => p.Y))];
        var perSuburb = new Dictionary<string, int>(); var sections = new JsonArray(); var ordered = new JsonArray();
        foreach (var (r, i) in result.Select((r, i) => (r, i)))
        {
            var len = r.Streets.Sum(s => s.Len);
            var name = $"{r.Suburb} {perSuburb[r.Suburb] = perSuburb.GetValueOrDefault(r.Suburb) + 1}";
            sections.Add(new JsonObject { ["id"] = r.Id, ["number"] = i + 1, ["name"] = name, ["suburb"] = r.Suburb, ["length"] = len });
            foreach (var s in r.Streets) { var n = s.Node.DeepClone(); n["section"] = r.Id; ordered.Add(n); }
            Console.WriteLine($"{i + 1,2} {r.Id,-8} {name,-22} {r.Streets.Select(s => s.Name).Distinct().Count()} streets {len / 1000:0.0} km {(Connected(r.Streets) ? "" : "NOT CONNECTED ")} longest {r.Streets.Max(s => s.Len):0} m");
        }
        root["sections"] = sections; root["streets"] = ordered;
        File.WriteAllText(file, root.ToJsonString(new JsonSerializerOptions { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping }));
        return 0;
    }

    static bool Near(Street a, Street b) => a.Pts.Any(p => b.Pts.Any(q => (p.X - q.X) * (p.X - q.X) + (p.Y - q.Y) * (p.Y - q.Y) < 900));
    static bool Connected(List<Street> m)
    {
        var seen = new HashSet<Street> { m[0] }; var stack = new Stack<Street>(seen);
        while (stack.Count > 0) { var i = stack.Pop(); foreach (var j in m) if (!seen.Contains(j) && Near(i, j)) { seen.Add(j); stack.Push(j); } }
        return seen.Count == m.Count;
    }

    static (List<Street>, List<Street>) Split(List<Street> all)
    {
        if (all.Count < 2) return (all, []);
        var n = all.Count; var near = new bool[n, n]; var total = all.Sum(s => s.Len);
        for (var i = 0; i < n; i++) for (var j = 0; j < n; j++) near[i, j] = i == j || Near(all[i], all[j]);
        int Groups(int mask) { var left = mask; var c = 0; while (left != 0) { c++; var g = left & -left; for (var grew = true; grew;) { grew = false; for (var i = 0; i < n; i++) if ((g >> i & 1) == 1) for (var j = 0; j < n; j++) if ((mask >> j & 1) == 1 && (g >> j & 1) == 0 && near[i, j]) { g |= 1 << j; grew = true; } } left &= ~g; } return c; }
        var (best, bestCost) = (1, double.MaxValue);
        for (var mask = 1; mask < (1 << n) - 1; mask += 2)
        {
            var other = (1 << n) - 1 & ~mask; double cost = 0;
            foreach (var m in new[] { mask, other })
            {
                var pts = Enumerable.Range(0, n).Where(i => (m >> i & 1) == 1).SelectMany(i => all[i].Pts).ToList();
                double x = pts.Average(p => p.X), y = pts.Average(p => p.Y);
                cost += pts.Sum(p => (p.X - x) * (p.X - x) + (p.Y - y) * (p.Y - y)) * 15 / 1e6; // compact
                cost += (Groups(m) - 1) * 600;
                var len = Enumerable.Range(0, n).Where(i => (m >> i & 1) == 1).Sum(i => all[i].Len);
                cost += Math.Pow((len - total / 2) / total, 2) * 4000;
            }
            if (cost < bestCost) (best, bestCost) = (mask, cost);
        }
        List<Street> Part(bool one) => [.. all.Where((_, i) => (best >> i & 1) == 1 == one)];
        var (p, q) = (Part(true), Part(false));
        return p.Sum(s => s.Len) >= q.Sum(s => s.Len) ? (p, q) : (q, p);
    }

    /// <summary>Moves and swaps streets between touching sections until distances are even and every section is connected (simulated annealing, fixed seed).</summary>
    static void Balance(List<(string Id, string Suburb, List<Street> Streets)> sections)
    {
        var all = sections.SelectMany(s => s.Streets).ToList(); var n = all.Count; var target = all.Sum(s => s.Len) / sections.Count;
        var near = new bool[n, n]; for (var i = 0; i < n; i++) for (var j = 0; j < n; j++) near[i, j] = i == j || Near(all[i], all[j]);
        var stats = all.Select(s => (N: s.Pts.Count, X: s.Pts.Average(p => p.X), Y: s.Pts.Average(p => p.Y))).ToArray();
        var inner = all.Select((s, i) => s.Pts.Sum(p => (p.X - stats[i].X) * (p.X - stats[i].X) + (p.Y - stats[i].Y) * (p.Y - stats[i].Y))).ToArray();
        double Cost(List<int> m)
        {
            if (m.Count == 0) return 1e7;
            double w = m.Sum(i => stats[i].N), x = m.Sum(i => stats[i].N * stats[i].X) / w, y = m.Sum(i => stats[i].N * stats[i].Y) / w, len = m.Sum(i => all[i].Len);
            var spread = m.Sum(i => inner[i] + stats[i].N * ((stats[i].X - x) * (stats[i].X - x) + (stats[i].Y - y) * (stats[i].Y - y))) * 15 / 1e6;
            var seen = new HashSet<int> { m[0] }; var stack = new Stack<int>(seen); while (stack.Count > 0) { var i = stack.Pop(); foreach (var j in m) if (near[i, j] && seen.Add(j)) stack.Push(j); }
            var names = m.Select(i => all[i].Name).Distinct().Count(); var over = (len - target) / 1000;
            return spread + (m.Count - seen.Count) * 500 + over * over * (over > 0 ? 400 : 250) + Math.Max(0, 2 - names) * 400 + Math.Max(0, names - 4) * 120;
        }
        var of = new int[n]; var at = 0; var sec = sections.Select((s, k) => s.Streets.Select(_ => { of[at] = k; return at++; }).ToList()).ToList();
        var touching = Enumerable.Range(0, n).Select(i => Enumerable.Range(0, n).Where(j => j != i && near[i, j]).ToArray()).ToArray();
        var costs = sec.Select(Cost).ToArray(); var total = costs.Sum(); var (best, bestCost) = (sec.Select(s => s.ToList()).ToList(), total);
        var rnd = new Random(42); const int steps = 1_500_000;
        for (var step = 0; step < steps; step++)
        {
            var temp = 60 * Math.Pow(.005, step / (double)steps); var i = rnd.Next(n); if (touching[i].Length == 0) continue;
            var j = touching[i][rnd.Next(touching[i].Length)]; int a = of[i], b = of[j]; if (a == b) continue;
            var na = sec[a].Where(x => x != i).ToList(); var nb = sec[b].Append(i).ToList(); int? back = null;
            if (rnd.Next(2) == 0) { var c = sec[b][rnd.Next(sec[b].Count)]; back = c; nb.Remove(c); na.Add(c); }
            double ca = Cost(na), cb = Cost(nb), delta = ca + cb - costs[a] - costs[b];
            if (delta > 0 && rnd.NextDouble() > Math.Exp(-delta / temp)) continue;
            sec[a] = na; sec[b] = nb; costs[a] = ca; costs[b] = cb; of[i] = b; if (back is { } r) of[r] = a; total += delta;
            if (total < bestCost - 1e-6) (best, bestCost) = (sec.Select(s => s.ToList()).ToList(), total);
        }
        for (var k = 0; k < sections.Count; k++) sections[k] = (sections[k].Id, sections[k].Suburb, [.. best[k].Select(i => all[i]).OrderBy(s => s.Name)]);
    }
}
