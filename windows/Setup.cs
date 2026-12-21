using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace RemoteVibe
{
    sealed class Setup : Form
    {
        readonly Label headline = new Label(), note = new Label();
        readonly Button install = new Button(), remove = new Button();
        readonly ProgressBar progress = new ProgressBar();
        readonly string state;
        bool busy;

        [STAThread]
        static int Main(string[] args)
        {
            if (args.Length == 1 && args[0] == "--self-test")
            {
                try {
                    var result = Run("verify", null);
                    Console.WriteLine(result.code);
                    return result.ok ? 0 : 1;
                } catch (Exception e) { Console.Error.WriteLine(e); return 1; }
            }
            if (args.Length != 0) return 2;
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new Setup());
            return 0;
        }

        Setup()
        {
            state = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "codex-phone");
            bool exists = File.Exists(Path.Combine(state, "install", "active.json"));
            Text = "远程vibe  ·  " + Assembly.GetExecutingAssembly().GetName().Version.ToString(3);
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            Font = new Font("Microsoft YaHei UI", 10);
            BackColor = Color.White;
            ForeColor = Color.FromArgb(28, 42, 62);
            AutoScaleDimensions = new SizeF(96,96);
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(488, 280);
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            headline.SetBounds(30, 29, 430, 44);
            headline.Font = new Font(Font.FontFamily, 17, FontStyle.Bold);
            headline.Text = exists ? "更新远程vibe" : "把电脑上的 Codex 带到手机";
            note.SetBounds(31, 85, 426, 94);
            note.ForeColor = Color.FromArgb(72, 89, 114);
            note.Text = exists ? "更新会保留你的连接设置和手机授权。请先从托盘退出远程vibe 面板，Codex 可以继续运行。" :
                "为当前 Windows 用户安装远程vibe 和运行组件。完成后将打开连接面板，请准备好已经登录的 Codex 桌面应用。";
            progress.SetBounds(32,180,422,5);
            progress.Visible = false;
            install.SetBounds(295,210,160,42);
            install.FlatStyle = FlatStyle.Flat;
            install.FlatAppearance.BorderSize = 0;
            install.BackColor = Color.FromArgb(32,78,207);
            install.ForeColor = Color.White;
            install.Text = exists ? "更新或修复" : "安装并打开";
            install.Click += delegate { Execute("install"); };
            remove.SetBounds(24,210,120,42);
            remove.Text = "卸载本机服务";
            remove.Visible = exists;
            remove.FlatStyle = FlatStyle.Flat;
            remove.FlatAppearance.BorderSize = 0;
            remove.Click += delegate {
                if (MessageBox.Show("卸载将移除本机接入服务和手机授权。电脑上的 Codex 会话、项目文件和云端中继资源会保留。确定卸载？",
                    Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes)
                    Execute("remove");
            };
            FormClosing += (s,e) => { if (busy) e.Cancel = true; };
            Controls.AddRange(new Control[]{headline,note,progress,install,remove});
            AcceptButton = install;
        }

        async void Execute(string mode)
        {
            if (busy) return;
            busy = true;
            bool installing = mode == "install";
            install.Enabled = remove.Enabled = false;
            progress.Style = ProgressBarStyle.Marquee;
            progress.Visible = true;
            headline.Text = installing ? "正在安装远程vibe" : "正在卸载本机服务";
            note.Text = installing ? "正在解包、检查运行组件和开始菜单入口…" : "正在关闭本机接入服务并移除授权…";
            try {
                var result = await Task.Run(() => Run(mode,state));
                if (!result.ok) {
                    headline.Text = "操作尚未完成";
                    note.Text = Explain(result.code) + "\n" + result.code;
                    return;
                }
                if (installing) {
                    var expected = Path.GetFullPath(Path.Combine(state,"install","generations")) + "\\";
                    string panel = Path.GetFullPath(result.panel);
                    if (!panel.StartsWith(expected,StringComparison.OrdinalIgnoreCase) ||
                        !panel.EndsWith(@"\build\RemoteVibe.exe",StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
                    Process.Start(new ProcessStartInfo(panel, "--state \"" + state + "\"") {
                        WorkingDirectory = Path.GetDirectoryName(panel), UseShellExecute = false
                    });
                } else MessageBox.Show("已卸载远程vibe。云端资源仍保留在你的账号下。",Text);
                busy = false;
                Close();
            } catch (Exception ex) {
                headline.Text = "安装程序遇到问题";
                note.Text = "请检查磁盘空间和文件访问权限，再重新打开安装包。\n" + ex.GetType().Name;
            } finally {
                busy = false;
                if (!IsDisposed) { progress.Visible = false; install.Enabled = remove.Enabled = true; }
            }
        }

        static string Explain(string code)
        {
            switch (code) {
                case "panel_still_running": return "请右键单击托盘中的远程vibe，选择「退出面板」后重试。";
                case "installation_previous_unverified": return "无法确认旧服务状态。请在旧版面板暂停服务后重试。";
                case "installation_cleanup_pending": return "文件仍在使用，请关闭远程vibe 后查看本地卸载记录。";
                case "installation_activation_failed": return "新版启动失败，请先检查旧版服务和开始菜单入口。";
                default: return "请检查可用磁盘空间或安装日志，日志位于 %LOCALAPPDATA%\\codex-phone\\install\\logs。";
            }
        }

        public sealed class Result
        {
            public bool ok {get;set;}
            public string code {get;set;}
            public string panel {get;set;}
        }

        static Result Run(string mode,string state)
        {
            string temp = Path.Combine(Path.GetTempPath(),"rv-" + Guid.NewGuid().ToString("N").Substring(0,16));
            Directory.CreateDirectory(temp);
            try {
                using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
                using(var archive=new ZipArchive(stream,ZipArchiveMode.Read)) {
                    foreach (var entry in archive.Entries) {
                        string target=Path.GetFullPath(Path.Combine(temp,entry.FullName));
                        if (entry.Name.Length==0) continue;
                        if (!target.StartsWith(temp+"\\",StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
                        Directory.CreateDirectory(Path.GetDirectoryName(target));
                        entry.ExtractToFile(target);
                    }
                }
                var info=new ProcessStartInfo {
                    FileName=Path.Combine(temp,"runtime","node.exe"),
                    Arguments="scripts\\setup-runtime.mjs "+mode, WorkingDirectory=temp,
                    CreateNoWindow=true,UseShellExecute=false,RedirectStandardOutput=true,
                    StandardOutputEncoding=Encoding.UTF8,RedirectStandardError=true
                };
                info.EnvironmentVariables.Remove("NODE_OPTIONS");
                info.EnvironmentVariables.Remove("NODE_PATH");
                info.EnvironmentVariables.Remove("CODEX_PHONE_INSTALL_TOKEN");
                if (mode=="verify") {
                    string win=Environment.GetFolderPath(Environment.SpecialFolder.System);
                    info.EnvironmentVariables["PATH"]=win+";"+Path.Combine(win,@"WindowsPowerShell\v1.0");
                    info.EnvironmentVariables.Remove("CODEX_PHONE_STATE");
                } else info.EnvironmentVariables["CODEX_PHONE_STATE"]=state;
                using(var child=Process.Start(info)) {
                    var stdout=child.StandardOutput.ReadToEndAsync();
                    var stderr=child.StandardError.ReadToEndAsync();
                    child.WaitForExit();
                    if (mode=="verify" && child.ExitCode!=0) Console.Error.WriteLine(stderr.Result);
                    var result=new JavaScriptSerializer().Deserialize<Result>(stdout.Result);
                    if (result==null || result.ok!=(child.ExitCode==0)) throw new InvalidDataException();
                    return result;
                }
            } finally {
                for(int i=0; i<12; i++) {
                    try { Directory.Delete(temp,true); break; }
                    catch(IOException) { Thread.Sleep(150); }
                    catch(UnauthorizedAccessException) { Thread.Sleep(150); }
                }
            }
        }
    }
}
