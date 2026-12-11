# Generates Chrome Web Store promo tiles (24-bit PNG, no alpha) via GDI+ in C#.
#   build/store/promo-small.png    440x280  (required)
#   build/store/promo-marquee.png 1400x560  (optional marquee)
Add-Type -AssemblyName System.Drawing

$src = @"
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;

public static class Tiles {
  static readonly Color C1 = Color.FromArgb(255, 22, 35, 63);   // #16233f
  static readonly Color C2 = Color.FromArgb(255, 36, 64, 122);  // #24407a
  static readonly Color Sub = Color.FromArgb(255, 159, 192, 255);
  static readonly Color[] Accent = {
    Color.FromArgb(255, 76, 141, 255),   // #4c8dff
    Color.FromArgb(255, 35, 198, 160),   // #23c6a0
    Color.FromArgb(255, 255, 176, 32),   // #ffb020
  };

  public static void Make(int w, int h, string iconPath, string outPath) {
    using (var bmp = new Bitmap(w, h, System.Drawing.Imaging.PixelFormat.Format24bppRgb))
    using (var g = Graphics.FromImage(bmp)) {
      g.SmoothingMode = SmoothingMode.AntiAlias;
      g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
      g.InterpolationMode = InterpolationMode.HighQualityBicubic;

      // diagonal brand gradient
      using (var brush = new LinearGradientBrush(new Rectangle(0, 0, w, h), C1, C2, 32f))
        g.FillRectangle(brush, 0, 0, w, h);

      // app icon, vertically centered on the left
      int isz = (int)(h * 0.62);
      int ix = (int)(h * 0.16);
      int iy = (h - isz) / 2;
      using (var icon = Image.FromFile(iconPath))
        g.DrawImage(icon, ix, iy, isz, isz);

      // wordmark + tagline (auto-fit: shrink fonts if the text would clip)
      float tx = ix + isz + w * 0.06f;
      float avail = w - tx - w * 0.03f;
      var title = new Font("Segoe UI", h * 0.30f, FontStyle.Bold, GraphicsUnit.Pixel);
      var sub = new Font("Segoe UI", h * 0.088f, FontStyle.Regular, GraphicsUnit.Pixel);
      float need = Math.Max(g.MeasureString("GDM", title).Width,
                            g.MeasureString("Generic Download Manager", sub).Width);
      if (need > avail) {
        float k = avail / need;
        title.Dispose(); sub.Dispose();
        title = new Font("Segoe UI", h * 0.30f * k, FontStyle.Bold, GraphicsUnit.Pixel);
        sub = new Font("Segoe UI", h * 0.088f * k, FontStyle.Regular, GraphicsUnit.Pixel);
      }
      using (title)
      using (sub)
      using (var white = new SolidBrush(Color.White))
      using (var subBrush = new SolidBrush(Sub)) {
        float ty = (h - title.Height - sub.Height * 1.6f) / 2f;
        g.DrawString("GDM", title, white, tx, ty);
        g.DrawString("Generic Download Manager", sub, subBrush, tx + 2, ty + title.Height * 1.05f);

        // three accent bars under the tagline (brand echo of the icon)
        float bw = h * 0.10f, bh = h * 0.035f;
        float by = ty + title.Height + sub.Height * 1.35f;
        for (int i = 0; i < 3; i++) {
          float bx = tx + 2 + i * (bw * 1.25f);
          using (var b = new SolidBrush(Accent[i]))
            g.FillRectangle(b, bx, by, bw, bh);
        }
      }
      System.IO.Directory.CreateDirectory(System.IO.Path.GetDirectoryName(outPath));
      bmp.Save(outPath, System.Drawing.Imaging.ImageFormat.Png);
    }
    Console.WriteLine("saved " + outPath + " (" + w + "x" + h + ")");
  }
}
"@
Add-Type -TypeDefinition $src -ReferencedAssemblies System.Drawing

$icon = "D:\OpenCode\IDM\build\icon.png"
[Tiles]::Make(440, 280, $icon, "D:\OpenCode\IDM\build\store\promo-small.png")
[Tiles]::Make(1400, 560, $icon, "D:\OpenCode\IDM\build\store\promo-marquee.png")
