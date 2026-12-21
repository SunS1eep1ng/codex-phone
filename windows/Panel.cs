using System;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Drawing = System.Drawing;
using Forms = System.Windows.Forms;

[assembly: AssemblyTitle("远程vibe")]
[assembly: AssemblyProduct("远程vibe")]
[assembly: InternalsVisibleTo("PanelTests")]

namespace RemoteVibe
{
    internal sealed partial class Panel : IDisposable
    {
        [STAThread]
        public static int Main(string[] args)
        {
            try
            {
                var adapter = new Adapter(args);
                bool first;
                using (var wake = new EventWaitHandle(false, EventResetMode.AutoReset, adapter.EventName, out first))
                {
                    if (!first) { wake.Set(); return 0; }
                    var app = new Application();
                    using (var panel = new Panel(adapter.Run,adapter.Change))
                    {
                        var waiter = ThreadPool.RegisterWaitForSingleObject(wake, delegate {
                            panel.Window.Dispatcher.BeginInvoke(new Action(panel.Show));
                        }, null, Timeout.Infinite, false);
                        try
                        {
                            panel.Start(adapter.Login);
                            return app.Run(panel.Window);
                        }
                        finally { waiter.Unregister(null); }
                    }
                }
            }
            catch
            {
                MessageBox.Show("无法打开远程vibe。请检查程序文件和开始菜单快捷方式。", "远程vibe");
                return 1;
            }
        }

        internal readonly Window Window;
        readonly Func<string, Task<Status>> run;
        readonly DispatcherTimer timer = new DispatcherTimer();
        readonly Drawing.Icon icon;
        readonly Brush success = Paint("#008373"), muted = Paint("#637691"), attention = Paint("#B76310");
        Forms.NotifyIcon tray;
        Forms.ToolStripMenuItem toggle;
        Drawing.Icon marked;
        string trayStatus, primary, secondary;
        bool busy, exiting, verified, relayVerified, hideTip = true;
        Status last = new Status();
        DateTime next, lastDoctor, waitUntil, startingUntil;
        Pairing pairing;
        int ticket, pairCount;
        long pairStamp;
        string pairAddress;
        const string Waiting = "desktop_normal_exit_required";
        const string Absent = "desktop_not_running";
        static DateTime Now { get { return DateTime.UtcNow; } }
        internal bool Armed { get { return waitUntil > Now; } }
        bool DialogOpen { get { return Element<Grid>("Overlay").Visibility == Visibility.Visible; } }

        internal T Element<T>(string name) where T : FrameworkElement { return (T)Window.FindName(name); }
        TextBlock Label(string name) { return Element<TextBlock>(name); }
        Button Button(string name) { return Element<Button>(name); }
        static Brush Paint(string color) { return (Brush)new BrushConverter().ConvertFromString(color); }
        void Visible(string name, bool yes) { Element<FrameworkElement>(name).Visibility = yes ? Visibility.Visible : Visibility.Collapsed; }
        void Click(string name, Action action) { Button(name).Click += delegate { action(); }; }

        internal Panel(Func<string, Task<Status>> command, Func<string,object,Action<Progress>,Task<Status>> changeCommand = null)
        {
            run = command;
            change = changeCommand;
            var assembly = typeof(Panel).Assembly;
            using (var stream = assembly.GetManifestResourceStream("Main.xaml"))
                Window = (Window)XamlReader.Load(stream);
            using (var stream = assembly.GetManifestResourceStream("Vibe.ico"))
                icon = new Drawing.Icon(stream, 48, 48);
            Window.Icon = System.Windows.Interop.Imaging.CreateBitmapSourceFromHIcon(icon.Handle, Int32Rect.Empty, BitmapSizeOptions.FromEmptyOptions());
            Element<Image>("Logo").Source = Window.Icon;
            var area = SystemParameters.WorkArea;
            double scale = Math.Min(1, Math.Min((area.Width - 12)/852, (area.Height - 12)/606));
            Window.Width = 852 * scale;
            Window.Height = 606 * scale;
            Element<Grid>("Bar").MouseLeftButtonDown += delegate { Window.DragMove(); };
            Window.Closing += (sender, e) => { if (!exiting) { e.Cancel = true; Hide(); } };
            Window.PreviewKeyDown += (sender, e) => {
                if (e.Key == System.Windows.Input.Key.Escape && DialogOpen) { CloseDialog(); e.Handled = true; }
            };
            Click("Minimize", () => Window.WindowState = WindowState.Minimized);
            Click("Hide", Hide);
            Click("Help", Help);
            WireSettings();
            Click("Primary", () => ActionFor(primary));
            Click("Secondary", () => ActionFor(secondary));
            Click("Check", () => Request("doctor"));
            Click("Pair", () => Request("pair"));
            Click("RefreshQR", () => Request("pair"));
            Click("Address", () => {
                Dialog("这台电脑的连接地址", "在手机上选择「手动连接」，填入下方地址和一次性配对码。", "地址只用于定位电脑。首次授权请点「配对手机」。");
                ShowAddress(last.endpoint);
            });
            Click("CopyAddress", () => Copy(Label("Endpoint").Text, "已复制连接地址。"));
            Click("CopyLink", () => {
                if (pairing != null && Remaining() > 0) Copy(pairing.link, "已复制一次性配对链接。请仅发送到你自己的手机。");
            });
            Click("CloseDialog", CloseDialog);
            Click("Cancel", CloseDialog);
            Click("Confirm", () => { CloseDialog(); Request("stop"); });
            timer.Interval = TimeSpan.FromSeconds(1);
            timer.Tick += delegate { Tick(); };
        }

        void Start(bool login)
        {
            var menu = new Forms.ContextMenuStrip();
            menu.Items.Add("打开远程vibe", null, delegate { Show(); });
            menu.Items.Add("检查连接", null, delegate { Show(); Request("doctor"); });
            toggle = new Forms.ToolStripMenuItem("开启服务") { Enabled = false };
            toggle.Click += delegate { Show(); ActionFor(last.canStop ? "stop" : "start"); };
            menu.Items.Add(toggle);
            menu.Items.Add(new Forms.ToolStripSeparator());
            menu.Items.Add("退出面板（服务保持原状）", null, delegate { exiting = true; Window.Close(); });
            tray = new Forms.NotifyIcon { Icon = icon, Text = "远程vibe · 检查中", ContextMenuStrip = menu, Visible = true };
            tray.MouseClick += (sender, e) => { if (e.Button == Forms.MouseButtons.Left) Show(); };
            Window.ContentRendered += delegate {
                if (timer.IsEnabled) return;
                timer.Start();
                if (login) { hideTip=false; Window.Hide(); Request("login"); }
                else Request("doctor");
            };
        }

        void Show()
        {
            if (exiting) return;
            Window.Show();
            Window.WindowState = WindowState.Normal;
            Window.Activate();
            next = Now;
        }

        void Hide()
        {
            CloseDialog();
            Window.Hide();
            if (tray != null && hideTip)
            {
                tray.ShowBalloonTip(2500, "远程vibe", "面板已收进托盘。需要断开手机访问时，请选择「暂停服务」。", Forms.ToolTipIcon.Info);
                hideTip = false;
            }
        }

        void TrayState(string text, bool ready, bool warn)
        {
            if (tray == null || text == trayStatus) return;
            trayStatus = text;
            tray.Text = "远程vibe · " + text;
            using (var bitmap = new Drawing.Bitmap(32,32))
            using (var graphics = Drawing.Graphics.FromImage(bitmap))
            {
                graphics.SmoothingMode = Drawing.Drawing2D.SmoothingMode.AntiAlias;
                graphics.DrawIcon(icon, new Drawing.Rectangle(0,0,30,30));
                graphics.FillEllipse(Drawing.Brushes.White,16,16,16,16);
                graphics.FillEllipse(ready ? Drawing.Brushes.MediumSpringGreen : warn ? Drawing.Brushes.Orange : Drawing.Brushes.SlateGray,18,18,12,12);
                var handle = bitmap.GetHicon();
                try
                {
                    var previous = marked;
                    marked = (Drawing.Icon)Drawing.Icon.FromHandle(handle).Clone();
                    tray.Icon = marked;
                    if (previous != null) previous.Dispose();
                }
                finally { DestroyIcon(handle); }
            }
        }
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        static extern bool DestroyIcon(IntPtr handle);

        void Help()
        {
            Dialog("用手机接着做", "1. 开启服务，等到「可以连接了」。如果提示退出 Codex，先保存当前工作，再从托盘正常退出。\n\n2. 打开 Android 端「远程vibe」，点扫码连接，扫描电脑上「配对手机」里的二维码。已授权的手机可直接打开原应用。\n\n3. 在手机里打开原来的 Codex 会话，查看进度、发消息或处理支持的审批。电脑需要保持开机和联网。", "手机浏览器能访问而应用连不上时，请检查 VPN 分流是否包含此应用。关闭窗口会保留托盘图标，暂停服务会断开手机访问。");
        }

        void ActionFor(string action)
        {
            if (action == "cancel")
            {
                waitUntil = DateTime.MinValue;
                Render();
                return;
            }
            if (busy || DialogOpen) return;
            if (action=="settings") { Settings(); return; }
            if (action == "wait")
            {
                waitUntil = Now.AddMinutes(5);
                next = Now;
                Render();
            }
            else if (action == "stop")
            {
                Dialog("暂停远程服务？", "手机会断开，电脑上的 Codex 和当前会话可以继续使用。重新开启服务时，已授权的手机仍可连接。", "如果只想收起面板，请点击取消，再关闭窗口。");
                Visible("ConfirmRow", true);
                Button("Cancel").Focus();
            }
            else if (action == "help") Help();
            else if (action != null) Request(action);
        }

        void Dialog(string title, string body, string note)
        {
            CloseDialog();
            foreach (string name in new[] { "Bar", "Hero", "Cards" }) Element<FrameworkElement>(name).IsEnabled = false;
            Label("DialogTitle").Text = title;
            Label("Explanation").Text = body;
            Label("DialogNote").Text = note;
            Visible("Overlay", true);
            SetButtons();
            Button("CloseDialog").Focus();
        }

        internal void CloseDialog()
        {
            if (changing) return;
            ticket++;
            pairing = null;
            Label("Digits").Text = Label("Endpoint").Text = "";
            Element<Image>("QR").Source = null;
            foreach (string name in new[] { "Overlay", "CodeBox", "AddressBox", "ConfirmRow", "SettingsBox", "DeviceBox" }) Visible(name, false);
            foreach (string name in new[] { "Bar", "Hero", "Cards" }) Element<FrameworkElement>(name).IsEnabled = true;
            SetButtons();
        }

        void ShowAddress(string endpoint)
        {
            Label("Endpoint").Text = endpoint;
            Visible("AddressBox", true);
        }

        void Copy(string value, string successText)
        {
            try { Clipboard.SetText(value); Label("DialogNote").Text = successText; }
            catch { Label("DialogNote").Text = "剪贴板正被占用，请稍后再试。"; }
        }

        static BitmapSource QR(string[] rows)
        {
            int n = rows.Length;
            if (n < 21 || n > 177) throw new InvalidDataException();
            int width = n + 8;
            byte[] pixels = new byte[width * width];
            for (int y = 0; y < width; y++)
            for (int x = 0; x < width; x++)
            {
                bool inside = y >= 4 && y < n + 4 && x >= 4 && x < n + 4;
                pixels[y * width + x] = (byte)(inside && rows[y-4][x-4] == '1' ? 0 : 255);
            }
            return BitmapSource.Create(width, width, 96, 96, PixelFormats.Gray8, null, pixels, width);
        }

        void ShowPair(Pairing data)
        {
            Dialog("配对手机", "打开手机上的「远程vibe」，选择扫码连接。核对电脑地址后，在手机上确认。", "仅供自己的手机使用。生成新码后，旧码立即失效。");
            pairing = data;
            pairCount = last.phoneCount;
            pairStamp = last.phoneUpdatedAt;
            pairAddress = last.endpoint;
            Element<Image>("QR").Source = QR(data.qr);
            Label("Digits").Text = data.code.Insert(4," ");
            ShowAddress(pairAddress);
            Visible("CodeBox", true);
            Button("CopyLink").IsEnabled = true;
            Countdown();
            next = Now.AddSeconds(3);
        }

        double Remaining() { return (pairing.expiresAt - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()) / 1000.0; }
        void Countdown()
        {
            if (pairing == null) return;
            var seconds = (int)Math.Ceiling(Remaining());
            if (seconds <= 0)
            {
                pairing = null;
                Element<Image>("QR").Source = null;
                Label("Digits").Text = "已过期";
                Label("Countdown").Text = "请生成新码";
                Button("CopyLink").IsEnabled = false;
            }
            else Label("Countdown").Text = string.Format("{0:00}:{1:00} 后失效", seconds / 60, seconds % 60);
        }

        void Tick()
        {
            Countdown();
            if (Armed)
            {
                var time = waitUntil - Now;
                Label("Hint").Text = string.Format("正在等待正常退出，还剩 {0:00}:{1:00}。可随时取消。", time.Minutes, time.Seconds);
            }
            if (waitUntil != DateTime.MinValue && !Armed)
            {
                waitUntil = DateTime.MinValue;
                Render();
                Label("Hint").Text = "本次等待已结束。需要自动重开时，请再次点「等待重开」。";
            }
            if (busy || Now < next) return;
            if (DialogOpen && pairing==null) return;
            bool check = !Armed && (last.running || last.code == "adapter_failed" || startingUntil > Now) &&
                (Now - lastDoctor).TotalSeconds >= (!verified && Window.IsVisible ? 10 : Window.IsVisible ? 75 : 240);
            Request(check ? "doctor" : "status");
        }

        async void Request(string action) { await Execute(action); }

        internal async Task Execute(string action)
        {
            if (busy || exiting) return;
            busy = true;
            if (action == "stop" || action == "start") waitUntil = DateTime.MinValue;
            int current = ticket;
            if (action == "pair" && DialogOpen)
            {
                pairing = null;
                Element<Image>("QR").Source = null;
                Label("Digits").Text = "";
                Label("Countdown").Text = "正在生成…";
                Button("CopyLink").IsEnabled = false;
            }
            bool poll = action == "status";
            SetButtons();
            if (!poll) Label("Hint").Text = action == "stop" ? "正在暂停远程服务…" :
                action == "pair" ? "正在生成一次性配对码…" :
                action == "doctor" ? "正在验证 Codex 会话和外网入口…" : "正在开启服务…";
            try
            {
                var data = await run(action);
                if (exiting) return;
                if (poll && Armed && data.manualResume && data.code == Absent && data.running)
                {
                    waitUntil = DateTime.MinValue;
                    Label("Hint").Text = "已退出，正在重新打开 Codex…";
                    action = "resume";
                    data = await run(action);
                    if (exiting) return;
                }
                if (!data.running || (data.code != Waiting && data.code != Absent))
                    waitUntil = DateTime.MinValue;
                var issued = data.pairing;
                data.pairing = null;
                Apply(data, action);
                if (action == "pair" && current == ticket)
                {
                    if (issued != null && data.ok) ShowPair(issued);
                    else Dialog("无法生成配对码", data.message, "请检查连接状态后重新配对。");
                }
                if ((action == "start" || action == "resume" || action == "stop") &&
                    !data.ok && data.code != Waiting && current == ticket)
                    Dialog("操作未完成", data.message, "请重新检查连接状态。");
            }
            catch
            {
                lastDoctor = Now;
                Apply(new Status { code = "adapter_failed", message = "请重新检查，若仍无响应请打开安装包选择更新或修复。" }, "error");
                if (action == "pair" && ticket == current)
                    Dialog("未能读取配对码", "本机服务响应异常。请先检查连接。", "如果已生成新码，原来的配对码可能已失效。");
            }
            finally { busy = false; SetButtons(); }
        }

        internal void Apply(Status data, string action)
        {
            bool changed = data.endpoint != last.endpoint || data.running != last.running;
            bool lost = last.native == "ready" && data.native == "down" || last.relay == "ready" && data.relay == "down";
            if (action == "doctor")
            {
                lastDoctor = Now;
                relayVerified = data.running && data.relay == "ready" && data.HasEndpoint;
                verified = relayVerified && data.native == "ready" && data.ok && data.code == "ready";
            }
            else if (changed || lost || action == "start" || action == "resume")
            {
                lastDoctor = DateTime.MinValue;
                verified = relayVerified = false;
            }
            else if (data.running && (Now - lastDoctor).TotalSeconds < (Window.IsVisible ? 100 : 280))
            {
                // A fast local status poll does not verify the public endpoint.
                if (data.relay == "unknown") data.relay = last.relay;
                if (data.native == "unknown") data.native = last.native;
                if (data.code == "running" && (last.native == "down" || last.relay == "down"))
                {
                    if (last.native == "down" && data.native == "ready")
                    {
                        // A transport reconnect must pass thread/list again.
                        data.native = "unknown";
                        lastDoctor = DateTime.MinValue;
                    }
                    else { data.code = last.code; data.message = last.message; }
                }
            }
            if (action == "status" && data.code == "running" && last.code == Waiting && data.manualResume)
                lastDoctor = DateTime.MinValue;
            if (!data.running || data.relay != "ready") relayVerified = false;
            if (!relayVerified || data.native != "ready") verified = false;
            if ((action == "start" || action == "resume" || action=="login") && data.ok)
                startingUntil = Now.AddSeconds(45);
            if (verified || action == "stop" || data.code == Waiting || data.code=="desktop_not_installed" || data.code=="authentication_boundary_failed") startingUntil = DateTime.MinValue;
            if (action == "doctor" && startingUntil > Now) lastDoctor = Now.AddSeconds(Window.IsVisible ? -7 : -234);
            last = data;
            if (pairing != null && action != "pair")
            {
                if (!data.running || data.endpoint != pairAddress || data.relay == "down")
                    Dialog("连接已变化", "已隐藏之前的配对码，请重新检查服务状态。", "服务恢复后，可以重新生成配对码。");
                else if (data.phoneCount > pairCount || data.phoneUpdatedAt > pairStamp)
                    Dialog("已收到新授权", "在手机里选择一条已有的 Codex 会话，就可以接着聊了。", "授权记录会保留，日后直接打开手机应用即可。");
            }
            Render();
            next = Now.AddSeconds(Armed || startingUntil > Now ? 2 : pairing != null ? 3 : Window.IsVisible ? 12 : 50);
        }

        void Metric(string id, string value, string yes, string no, bool stopped)
        {
            var block = Label(id);
            block.Text = stopped ? "已暂停" : value == "ready" ? yes : value == "down" ? no : "待检查";
            block.Foreground = stopped ? muted : value == "ready" ? success : value == "down" ? attention : muted;
        }

        bool Paused { get { return last.code == "service_stopped" || last.code == "service_not_running" || last.code == "stopped"; } }

        void Render()
        {
            bool starting = startingUntil > Now || last.code == "desktop_starting";
            bool ready = verified;
            bool paused = Paused && !starting;
            string badge = last.running ? "服务已开启" : "需要检查";
            string title = "暂时无法连接", explanation = last.message;
            primary = last.canStop ? "stop" : "doctor";
            secondary = last.canStop ? "doctor" : "help";
            if (Armed)
            {
                title = "等待你退出 Codex";
                explanation = "请在 5 分钟内正常退出 Codex，包括托盘图标。退出后会自动重新打开一次。";
                primary = "cancel";
                secondary = last.canStop ? "stop" : "doctor";
            }
            else if (ready)
            {
                title = "可以连接了";
                explanation = last.phoneCount > 0 ? "打开已授权的手机应用，继续电脑上的 Codex 会话。" : "用手机扫码配对，出门也能在同一条会话里继续工作。";
            }
            else if (starting)
            {
                badge = "正在启动";
                title = "正在连接 Codex";
                explanation = "正在等待桌面会话和中继就绪，完成后面板会自动更新。";
            }
            else if (paused)
            {
                badge = "服务已暂停";
                title = "开启后即可远程使用";
                explanation = "开启服务，让手机连接这台电脑上的 Codex。已有手机授权会保留。";
                primary = "start";
                secondary = "doctor";
            }
            else if (last.code == Waiting || last.code == Absent)
            {
                title = last.code == Waiting ? "需要重新打开 Codex" : "等待打开 Codex";
                if (last.manualResume)
                {
                    primary = last.code == Waiting ? "wait" : "start";
                    secondary = last.canStop ? "stop" : "doctor";
                    explanation = last.code == Waiting ? "点击「等待重开」，再正常退出 Codex，包括托盘图标。面板会帮你重新打开。" : "启动 Codex 后，面板会检查能否读取电脑上的会话。";
                }
            }
            else if (last.code == "relay_not_configured" || last.code == "gateway_unconfigured") {
                title = "让手机找到这台电脑";
                badge = "首次连接";
                explanation = "设置外网入口后，用手机扫码连接电脑上的 Codex。";
                primary = "settings";
                secondary = "help";
            }
            else if (last.running && (last.code == "running" || last.code == "pair_ready" || last.code == "pairing_ready"))
            {
                title = "正在检查连接";
                explanation = "本机服务已启动，等待验证原生会话和外网入口。";
            }
            else if (last.running && last.native == "down") title = "无法读取 Codex 会话";
            else if (last.running && last.relay == "down") title = "外网中继未连通";

            Label("Computer").Text = string.IsNullOrWhiteSpace(last.deviceName) ? Environment.MachineName : last.deviceName;
            Window.Title = "远程vibe · " + title;
            Label("Badge").Text = badge;
            Label("Headline").Text = title;
            Label("Subtitle").Text = explanation;
            Label("PrimaryLabel").Text = Caption(primary);
            Button("Secondary").Content = Caption(secondary);
            Visible("Power", primary == "start" || primary == "stop");
            Element<System.Windows.Shapes.Ellipse>("Dot").Fill = Paint(ready ? "#64FFD5" : paused ? "#CBD8FF" : "#FFD784");
            Visible("ConnectedMark", ready);
            Metric("DesktopState", last.native, "可读取会话", "尚未连接", paused);
            Metric("RelayState", last.relay, "已连通", "未连通", paused);
            Label("PhoneState").Foreground = last.phoneCount > 0 ? success : muted;
            Label("PhoneState").Text = last.phoneCount > 0 ? (last.phoneCount + " 台已授权" +
                (string.IsNullOrWhiteSpace(last.phoneName) ? "" : " · " + last.phoneName)) :
                (last.running || paused ? "尚未配对" : "待检查");
            Label("PairHint").Text = paused ? "开启服务后，就能为手机生成一次性配对二维码。" :
                last.phoneCount > 0 ? "已有授权的手机可直接使用。更换手机或安装新版应用时，可以在这里重新配对。" :
                "首次连接时，在手机上打开远程vibe，扫描这台电脑生成的配对码。";
            Label("Hint").Text = "关闭窗口后，应用会留在系统托盘。";
            Label("Time").Text = "更新于 " + DateTime.Now.ToString("HH:mm:ss");
            AutoStart.IsChecked=last.login;
            TrayState(ready ? "服务已开启 · 可以连接" : paused ? badge : title, ready, !paused);
            SetButtons();
        }

        string Caption(string action)
        {
            switch (action)
            {
                case "start": return last.running ? "启动 Codex" : "开启服务";
                case "stop": return "暂停服务";
                case "wait": return "等待重开";
                case "cancel": return "取消等待";
                case "help": return "使用帮助";
                case "settings": return "设置连接";
                default: return "检查连接";
            }
        }

        void SetButtons()
        {
            bool allowPair = relayVerified && last.running && last.HasEndpoint && last.code != "wrong_computer" &&
                last.code != "authentication_boundary_failed" && last.code != "configuration_invalid";
            Button("Primary").IsEnabled = primary != null && (!busy || primary == "cancel");
            Button("Secondary").IsEnabled = !busy;
            Button("Check").IsEnabled = !busy;
            Button("Settings").IsEnabled = !busy && last.code!="setup_required";
            Button("Devices").IsEnabled = !busy;
            AutoStart.IsEnabled=!busy&&last.code!=null&&last.code!="setup_required"&&!DialogOpen;
            Button("Pair").IsEnabled = Button("RefreshQR").IsEnabled = !busy && allowPair;
            Button("Address").IsEnabled = last.HasEndpoint;
            Label("CheckLabel").Text = busy ? "检查中…" : "重新检查";
            if (toggle != null)
            {
                toggle.Enabled = !busy && (last.canStop || Paused) && !DialogOpen;
                toggle.Text = last.canStop ? "暂停服务…" : "开启服务";
            }
        }

        public void Dispose()
        {
            exiting = true;
            timer.Stop();
            if (tray != null)
            {
                tray.Visible = false;
                tray.ContextMenuStrip.Dispose();
                tray.Dispose();
            }
            if (marked != null) marked.Dispose();
            icon.Dispose();
        }
    }
}
