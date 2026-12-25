# Draws the app icons: the logo eye, open. Run: powershell -ExecutionPolicy Bypass -File tools\make-icons.ps1
Add-Type -AssemblyName System.Drawing
$out = (Resolve-Path (Join-Path $PSScriptRoot '..\public\icons')).Path
foreach ($s in 192, 512) {
  $b = New-Object Drawing.Bitmap $s, $s
  $g = [Drawing.Graphics]::FromImage($b); $g.SmoothingMode = 'AntiAlias'
  $g.Clear([Drawing.Color]::FromArgb(75, 46, 145))
  $g.ScaleTransform($s / 48, $s / 48)   # same drawing size as the logo in the app
  $eye = New-Object Drawing.Drawing2D.GraphicsPath
  $eye.AddBezier(6, 24, 18, 9, 30, 9, 42, 24); $eye.AddBezier(42, 24, 30, 39, 18, 39, 6, 24)
  $g.FillPath((New-Object Drawing.SolidBrush ([Drawing.Color]::FromArgb(211, 240, 58))), $eye)
  $g.FillEllipse((New-Object Drawing.SolidBrush ([Drawing.Color]::FromArgb(42, 22, 89))), 16.4, 16.4, 15.2, 15.2)
  $g.FillEllipse([Drawing.Brushes]::White, 24.3, 19.1, 4.6, 4.6)
  $b.Save((Join-Path $out "icon-$s.png"), [Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $b.Dispose()
}
