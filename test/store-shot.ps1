# Captures the GDM window as an exact 1280x800 24-bit PNG (Chrome Web Store spec).
# PrintWindow paints the WHOLE window (frame + client), so we size the bitmap to
# the window rect, then crop the client area via ClientToScreen coordinates.
param(
  [string]$Out = "D:\OpenCode\IDM\build\store\screenshot-1.png",
  [int]$W = 1280,
  [int]$H = 800
)
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class W {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int ht, bool repaint);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
}
"@
[void][W]::SetProcessDPIAware()

$proc = Get-Process electron -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -eq "Generic Download Manager" } |
  Select-Object -First 1
if (-not $proc) { Write-Output "window not found"; exit 1 }
$hwnd = $proc.MainWindowHandle

# grow the outer window so the CLIENT area becomes exactly W x H
$wo = New-Object W+RECT; $wc = New-Object W+RECT
[void][W]::GetWindowRect($hwnd, [ref]$wo)
[void][W]::GetClientRect($hwnd, [ref]$wc)
$deltaW = ($wo.Right - $wo.Left) - ($wc.Right - $wc.Left)
$deltaH = ($wo.Bottom - $wo.Top) - ($wc.Bottom - $wc.Top)
[void][W]::MoveWindow($hwnd, 40, 40, $W + $deltaW, $H + $deltaH, $true)
Start-Sleep -Milliseconds 900

[void][W]::GetWindowRect($hwnd, [ref]$wo)
[void][W]::GetClientRect($hwnd, [ref]$wc)
$origin = New-Object W+POINT; $origin.X = 0; $origin.Y = 0
[void][W]::ClientToScreen($hwnd, [ref]$origin)
$cx = $origin.X - $wo.Left; $cy = $origin.Y - $wo.Top   # client offset inside window
$cw = $wc.Right - $wc.Left; $ch = $wc.Bottom - $wc.Top
Write-Output "window $($wo.Right - $wo.Left)x$($wo.Bottom - $wo.Top), client at $cx,$cy size ${cw}x${ch}"

# paint the FULL window, then crop the client out of it
$full = New-Object System.Drawing.Bitmap ($wo.Right - $wo.Left), ($wo.Bottom - $wo.Top)
$g = [System.Drawing.Graphics]::FromImage($full)
$hdc = $g.GetHdc()
[void][W]::PrintWindow($hwnd, $hdc, 2)  # 2 = PW_RENDERFULLCONTENT
$g.ReleaseHdc($hdc); $g.Dispose()

$client = $full.Clone((New-Object System.Drawing.Rectangle $cx, $cy, $cw, $ch), $full.PixelFormat)
$full.Dispose()

# exact store size, 24-bit RGB (no alpha)
$out24 = New-Object System.Drawing.Bitmap $W, $H, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
$g2 = [System.Drawing.Graphics]::FromImage($out24)
$g2.Clear([System.Drawing.Color]::White)
$g2.DrawImage($client, 0, 0, $W, $H)
$g2.Dispose()
New-Item -ItemType Directory -Force (Split-Path $Out) | Out-Null
$out24.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
$out24.Dispose(); $client.Dispose()
Write-Output "saved $Out"
