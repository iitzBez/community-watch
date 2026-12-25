# Draws the app icons (a lookout beacon). Run: powershell -ExecutionPolicy Bypass -File tools\make-icons.ps1
Add-Type -AssemblyName System.Drawing
$out = Join-Path $PSScriptRoot '..\src\CommunityWatch\wwwroot\icons'
New-Item -ItemType Directory -Force $out | Out-Null
$out = (Resolve-Path $out).Path
foreach ($s in 192, 512) {
  $b = New-Object Drawing.Bitmap $s, $s
  $g = [Drawing.Graphics]::FromImage($b); $g.SmoothingMode = 'AntiAlias'
  $g.Clear([Drawing.Color]::FromArgb(75, 46, 145))
  $lime = [Drawing.Color]::FromArgb(211, 240, 58)
  $c = $s / 2
  foreach ($ring in @(@(0.33, 255), @(0.22, 255))) {
    $r = $s * $ring[0]; $pen = New-Object Drawing.Pen ([Drawing.Color]::FromArgb($ring[1], $lime)), ($s * 0.045); $pen.StartCap = 'Round'; $pen.EndCap = 'Round'
    foreach ($a in -50, 130) { $g.DrawArc($pen, [single]($c - $r), [single]($c - $r), [single](2 * $r), [single](2 * $r), $a, 100) }
  }
  $r = $s * 0.1; $g.FillEllipse((New-Object Drawing.SolidBrush $lime), [single]($c - $r), [single]($c - $r), [single](2 * $r), [single](2 * $r))
  $b.Save((Join-Path $out "icon-$s.png"), [Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $b.Dispose()
}
