using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace RemoteVibe
{
    internal sealed class Pairing
    {
        public string link { get; set; }
        public string code { get; set; }
        public string[] qr { get; set; }
        public long expiresAt { get; set; }
    }

    internal sealed class Entry
    {
        public string id { get; set; }
        public string name { get; set; }
        public long createdAt { get; set; }
        public override string ToString() {
            if (createdAt <= 0 || createdAt > 253402300799999L) return name;
            return name + "   ·   " + DateTimeOffset.FromUnixTimeMilliseconds(createdAt).LocalDateTime.ToString("yyyy-MM-dd HH:mm") +
                "   ·   " + id.Substring(0, Math.Min(6,id.Length));
        }
    }

    internal sealed class Progress
    {
        public string stage { get; set; }
        public string code { get; set; }
    }

    internal sealed class Status
    {
        public bool ok { get; set; }
        public bool running { get; set; }
        public bool canStop { get; set; }
        public bool manualResume { get; set; }
        public string native { get; set; }
        public string relay { get; set; }
        public string code { get; set; }
        public string message { get; set; }
        public string endpoint { get; set; }
        public string deviceName { get; set; }
        public string phoneName { get; set; }
        public long phoneUpdatedAt { get; set; }
        public int phoneCount { get; set; }
        public Pairing pairing { get; set; }
        public Entry[] accounts { get; set; }
        public Entry[] phones { get; set; }
        public string provider { get; set; }
        public string proxy { get; set; }
        public int gatewayPort { get; set; }
        public bool login { get; set; }

        internal bool HasEndpoint
        {
            get
            {
                Uri uri;
                return Uri.TryCreate(endpoint, UriKind.Absolute, out uri) &&
                    uri.Scheme == Uri.UriSchemeHttps && uri.UserInfo.Length == 0 &&
                    uri.PathAndQuery == "/" && uri.Fragment.Length == 0;
            }
        }
    }

    internal sealed class Adapter
    {
        readonly string directory = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
        readonly string node, state;
        public readonly string EventName;
        public readonly bool Login;

        internal Adapter(string[] args)
        {
            Login = args.Length > 0 && args[0] == "--login";
            for (int i = Login ? 1 : 0; i < args.Length; i += 2)
            {
                if (i + 1 == args.Length) throw new ArgumentException();
                string path = Path.GetFullPath(args[i + 1]);
                if (args[i] == "--node" && Path.GetFileName(path).Equals("node.exe", StringComparison.OrdinalIgnoreCase)) node = path;
                else if (args[i] == "--state") state = path;
                else throw new ArgumentException();
            }
            var runtime = Path.Combine(directory, "runtime", "node.exe");
            if (node == null && File.Exists(runtime)) node = runtime;
            if (node == null)
            {
                foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
                {
                    string entry = dir.Trim().Trim('"');
                    if (!Path.IsPathRooted(entry)) continue;
                    var path = Path.Combine(entry, "node.exe");
                    if (File.Exists(path)) { node = path; break; }
                }
            }
            string identity = state ?? Environment.GetEnvironmentVariable("CODEX_PHONE_STATE") ?? directory;
            using (var hash = SHA256.Create())
            {
                var input = Path.GetFullPath(identity).TrimEnd('\\').ToUpperInvariant();
                EventName = @"Local\RemoteVibe-" + WindowsIdentity.GetCurrent().User.Value + "-" +
                    BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(input)), 0, 12);
            }
        }

        static string Quote(string path)
        {
            if (path.Contains("\"")) throw new ArgumentException();
            return "\"" + path + (path.EndsWith("\\") ? "\\" : "") + "\"";
        }

        // Never invoke a shell or put credentials in argv, logs, or files.
        internal Task<Status> Run(string action)
        {
            return Change(action, null, null);
        }

        internal Task<Status> Change(string action, object input, Action<Progress> progress)
        {
            return Task.Run(delegate {
                var script = Path.Combine(directory, "scripts", "panel-adapter.mjs");
                if (node == null || !File.Exists(node) || !File.Exists(script)) throw new FileNotFoundException();
                var info = new ProcessStartInfo {
                    FileName = node, WorkingDirectory = directory,
                    Arguments = Quote(script) + " " + action + (state == null ? "" : " --state " + Quote(state)),
                    CreateNoWindow = true, UseShellExecute = false,
                    RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8,
                    RedirectStandardError = true, StandardErrorEncoding = Encoding.UTF8, RedirectStandardInput = true
                };
                using (var process = Process.Start(info))
                {
                    var stdout = process.StandardOutput.ReadToEndAsync();
                    process.ErrorDataReceived += (sender, e) => {
                        if (progress == null || string.IsNullOrEmpty(e.Data) || e.Data.Length > 512) return;
                        try {
                            var update = new JavaScriptSerializer().Deserialize<Progress>(e.Data);
                            if (update != null) progress(update);
                        } catch (ArgumentException) {} catch (InvalidOperationException) {}
                    };
                    process.BeginErrorReadLine();
                    if (input != null) {
                        var bytes = Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(input));
                        process.StandardInput.BaseStream.Write(bytes,0,bytes.Length);
                    }
                    process.StandardInput.Close();
                    if (!process.WaitForExit(action == "status" ? 14000 : action=="authorize" ? 390000 : action=="configure" ? 600000 : 65000))
                    {
                        // This is the one-shot adapter, never Desktop or the bridge service.
                        if (!process.HasExited) process.Kill();
                        throw new TimeoutException();
                    }
                    if (!stdout.Wait(1500)) throw new TimeoutException();
                    var data = new JavaScriptSerializer { MaxJsonLength = 128 * 1024 }.Deserialize<Status>(stdout.Result);
                    if (data == null || string.IsNullOrEmpty(data.code)) throw new InvalidDataException();
                    return data; // A failed diagnostic can still return a complete status record.
                }
            });
        }
    }
}
