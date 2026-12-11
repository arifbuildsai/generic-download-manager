// GDM native messaging host (Windows).
//
// Console-free relay that speaks Chrome's length-prefixed JSON protocol on the
// inherited stdio handles, forwards each message to the GDM app over its local
// HTTP bridge, and starts the app when it is not running.
//
// Built as a winexe (/target:winexe) so no console window flashes, and uses raw
// streams (never Console.Write) so nothing can corrupt the protocol frames.
using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;

class GdmHost
{
    const int MaxFrame = 8 * 1024 * 1024;
    const string Bridge = "http://127.0.0.1:46713";

    static Stream input;
    static Stream output;
    static bool launchTried;

    static int Main()
    {
        try
        {
            input = Console.OpenStandardInput();
            output = Console.OpenStandardOutput();

            var lenBuf = new byte[4];
            for (;;)
            {
                if (!ReadExact(lenBuf, 4)) return 0;
                int len = lenBuf[0] | (lenBuf[1] << 8) | (lenBuf[2] << 16) | (lenBuf[3] << 24);
                if (len <= 0 || len > MaxFrame) return 0;

                var body = new byte[len];
                if (!ReadExact(body, len)) return 0;
                string json = Encoding.UTF8.GetString(body);

                if (json.IndexOf("\"ping\"", StringComparison.Ordinal) >= 0)
                {
                    bool up = EnsureApp(3000);
                    WriteFrame(up
                        ? "{\"ok\":true,\"app\":\"GDM\",\"mode\":\"native\",\"running\":true}"
                        : "{\"ok\":false,\"error\":\"GDM app did not start\"}");
                    continue;
                }

                if (!EnsureApp(8000))
                {
                    WriteFrame("{\"ok\":false,\"error\":\"GDM app did not start\"}");
                    continue;
                }
                WriteFrame(Post("/add", json));
            }
        }
        catch
        {
            return 0;
        }
    }

    static bool ReadExact(byte[] buf, int count)
    {
        int off = 0;
        while (off < count)
        {
            int n = input.Read(buf, off, count - off);
            if (n <= 0) return false;
            off += n;
        }
        return true;
    }

    static void WriteFrame(string json)
    {
        byte[] payload = Encoding.UTF8.GetBytes(json);
        byte[] frame = new byte[4 + payload.Length];
        frame[0] = (byte)(payload.Length & 0xFF);
        frame[1] = (byte)((payload.Length >> 8) & 0xFF);
        frame[2] = (byte)((payload.Length >> 16) & 0xFF);
        frame[3] = (byte)((payload.Length >> 24) & 0xFF);
        Buffer.BlockCopy(payload, 0, frame, 4, payload.Length);
        output.Write(frame, 0, frame.Length);
        output.Flush();
    }

    static bool PingApp()
    {
        try
        {
            var req = (HttpWebRequest)WebRequest.Create(Bridge + "/ping");
            req.Timeout = 700;
            req.Method = "GET";
            using (var res = (HttpWebResponse)req.GetResponse())
                return res.StatusCode == HttpStatusCode.OK;
        }
        catch
        {
            return false;
        }
    }

    static bool EnsureApp(int timeoutMs)
    {
        if (PingApp()) return true;
        LaunchApp();
        int waited = 0;
        while (waited < timeoutMs)
        {
            Thread.Sleep(250);
            waited += 250;
            if (PingApp()) return true;
        }
        return false;
    }

    static void LaunchApp()
    {
        if (launchTried) return;
        launchTried = true;
        try
        {
            string dir = AppDomain.CurrentDomain.BaseDirectory;
            string cfg = Path.Combine(dir, "launcher.cfg");
            if (!File.Exists(cfg)) return;
            string[] lines = File.ReadAllLines(cfg, Encoding.UTF8);
            if (lines.Length < 1 || lines[0].Trim().Length == 0) return;

            var psi = new ProcessStartInfo();
            psi.FileName = lines[0].Trim();
            var args = new StringBuilder();
            for (int i = 1; i < lines.Length; i++)
            {
                string a = lines[i];
                if (a.Length == 0 || a == "--native-host") continue; // GUI mode
                args.Append('"').Append(a.Replace("\"", "\\\"")).Append("\" ");
            }
            psi.Arguments = args.ToString();
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            var p = Process.Start(psi);
            if (p != null) p.Dispose();
        }
        catch { }
    }

    static string Post(string path, string json)
    {
        try
        {
            var req = (HttpWebRequest)WebRequest.Create(Bridge + path);
            req.Method = "POST";
            req.ContentType = "application/json";
            req.Timeout = 6000;
            byte[] data = Encoding.UTF8.GetBytes(json);
            req.ContentLength = data.Length;
            using (var s = req.GetRequestStream()) s.Write(data, 0, data.Length);
            using (var res = (HttpWebResponse)req.GetResponse())
            using (var sr = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
                return sr.ReadToEnd();
        }
        catch (Exception e)
        {
            string msg = e.Message.Replace("\\", "\\\\").Replace("\"", "\\\"");
            return "{\"ok\":false,\"error\":\"" + msg + "\"}";
        }
    }
}
