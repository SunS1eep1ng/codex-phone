using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

// Keep the Windows icon in sync with the Android vector at every taskbar scale.
static class Brand
{
    static byte[] Render(int size)
    {
        using (var image = new Bitmap(size, size))
        using (var canvas = Graphics.FromImage(image))
        using (var paint = new LinearGradientBrush(new Point(0,0), new Point(64,64),
            Color.FromArgb(40,87,237), Color.FromArgb(20,184,166)))
        using (var outline = new GraphicsPath())
        using (var pen = new Pen(Color.White, 7))
        using (var stream = new MemoryStream())
        {
            canvas.SmoothingMode = SmoothingMode.AntiAlias;
            canvas.PixelOffsetMode = PixelOffsetMode.Half;
            canvas.ScaleTransform(size/64f, size/64f);
            outline.AddArc(0,0,32,32,180,90);
            outline.AddArc(32,0,32,32,270,90);
            outline.AddArc(32,32,32,32,0,90);
            outline.AddArc(0,32,32,32,90,90);
            outline.CloseFigure();
            canvas.FillPath(paint, outline);
            pen.StartCap = pen.EndCap = LineCap.Round;
            pen.LineJoin = LineJoin.Round;
            canvas.DrawLines(pen, new[] { new Point(15,20), new Point(28,46), new Point(44,24) });
            canvas.FillEllipse(Brushes.White, 46,10,8,8);
            image.Save(stream, ImageFormat.Png);
            return stream.ToArray();
        }
    }

    public static void Main(string[] args)
    {
        var sizes = new[] {16, 20, 24, 32, 40, 48, 64, 128, 256};
        using (var file = new BinaryWriter(File.Create(args[0])))
        {
            file.Write((ushort)0);
            file.Write((ushort)1);
            file.Write((ushort)sizes.Length);
            var offset = 6 + sizes.Length * 16;
            var frames = Array.ConvertAll(sizes, Render);
            for (int i = 0; i < sizes.Length; i++)
            {
                file.Write((byte)sizes[i]);
                file.Write((byte)sizes[i]);
                file.Write((ushort)0);
                file.Write((ushort)1);
                file.Write((ushort)32);
                file.Write(frames[i].Length);
                file.Write(offset);
                offset += frames[i].Length;
            }
            foreach (var frame in frames) file.Write(frame);
        }
    }
}
