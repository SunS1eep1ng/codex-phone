using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using RemoteVibe;
using Panel = RemoteVibe.Panel;

// Load the production XAML and exercise its controls on the STA without a
// desktop, tray, clipboard, network, installed gateway or real authorization.
class PanelTests
{
    static readonly List<string> calls = new List<string>();
    static Panel panel;
    static Status response;
    static int passed;
    static Status State(string code, bool running, string native, string relay)
    {
        return new Status {
            ok = code == "ready" || code == "running" || code == "service_starting",
            code = code, deviceName = "Studio PC", running = running, canStop = running,
            endpoint = "https://studio.example.test", native = native, relay = relay,
            phoneCount = 1, phoneName = "Mate 70",
            message = "请正常退出 Codex 和托盘图标，服务会自动重新打开它。"
        };
    }
    static Task<Status> Fake(string action)
    {
        calls.Add(action);
        if (action == "resume") return Task.FromResult(State("service_starting", true, "down", "unknown"));
        return Task.FromResult(response);
    }
    static void Click(string name) {
        var button = panel.Element<Button>(name);
        Assert(button.IsEnabled, "enabled " + name);
        button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
    }
    static string Text(string name) { return panel.Element<TextBlock>(name).Text; }
    static void Assert(bool condition, string reason)
    {
        if (!condition) throw new Exception(reason);
        passed++;
    }
    static void Capture(string name)
    {
        var view = panel.Element<Grid>("CanvasRoot");
        view.Measure(new Size(852,606));
        view.Arrange(new Rect(0,0,852,606));
        view.UpdateLayout();
        var bitmap = new RenderTargetBitmap(852,606,96,96,PixelFormats.Pbgra32);
        bitmap.Render(view);
        var png = new PngBitmapEncoder();
        png.Frames.Add(BitmapFrame.Create(bitmap));
        using (var output = File.Create("build/panel-" + name + ".png")) png.Save(output);
    }
    [STAThread]
    static int Main()
    {
        try { Test(); return 0; }
        catch (Exception e)
        {
            for (; e != null; e = e.InnerException)
                Console.Error.WriteLine(e.GetType().FullName + " " + e.Message + "\n" + e.StackTrace);
            return 1;
        }
    }
    static void Test()
    {
        string unused = Path.Combine(Path.GetTempPath(), "临时 panel " + Guid.NewGuid().ToString("N"));
        var adapter = new Adapter(new[] { "--state", unused });
        var missing = adapter.Run("doctor").GetAwaiter().GetResult();
        Assert(missing.code == "setup_required" && missing.message.Contains("安装") && !Directory.Exists(unused), "UTF-8 adapter, no setup side effects");
        var same = new Adapter(new[] { "--state", unused.ToUpperInvariant() + "\\" });
        var other = new Adapter(new[] { "--state", unused + "-other" });
        Assert(adapter.EventName == same.EventName && adapter.EventName != other.EventName, "single-instance scope");
        new Application();
        using (panel = new Panel(Fake, (action,input,progress)=>{
            calls.Add(action);
            var synthetic=State("ready",true,"ready","ready");
            if(action=="authorize")
                synthetic.accounts=new []{new Entry {name="Studio",id="sample"}};
            if(action=="revoke") { synthetic.phones=new Entry[0]; synthetic.phoneCount=0; }
            return Task.FromResult(synthetic);
        }))
        {
            response = State("service_not_running",false,"unknown","unknown");
            panel.Execute("doctor").GetAwaiter().GetResult();
            Assert(Text("PrimaryLabel") == "开启服务" && !panel.Element<Button>("Pair").IsEnabled, "stopped");
            Capture("paused");
            response = State("desktop_normal_exit_required",true,"down","ready");
            Click("Primary");
            Assert(calls[1] == "start" && Text("Headline").Contains("重新打开"), "start");
            response.manualResume = true;
            Click("Check");
            Capture("restart");
            panel.Apply(State("running", true, "ready", "unknown"), "status");
            Assert(Text("Headline") != "可以连接了", "local reconnection still needs a verified conversation read");
            Click("Check");
            Click("Primary");
            Assert(panel.Armed, "explicit wait");
            Click("Primary");
            Assert(!panel.Armed, "cancel wait");
            Click("Primary");
            response = State("desktop_not_running",true,"down","unknown");
            response.manualResume = true;
            panel.Execute("status").GetAwaiter().GetResult();
            Assert(!panel.Armed && calls[calls.Count-1] == "resume", "one shot");
            response = State("ready",true,"ready","ready");
            Click("Check");
            Assert(Text("Headline") == "可以连接了" && Text("PhoneState").Contains("已授权"), "ready");
            Capture("ready");
            response = State("running",true,"ready","unknown");
            panel.Execute("status").GetAwaiter().GetResult();
            Assert(Text("RelayState") == "已连通", "preserve recent relay result");
            Click("Address");
            Assert(Text("Endpoint") == response.endpoint, "address");
            Click("CloseDialog");
            Assert(!calls.Contains("pair") && !calls.Contains("stop"), "checks never mutate");
            response.pairing = new JavaScriptSerializer().Deserialize<Pairing>(File.ReadAllText("build/fixture.json"));
            response.pairing.expiresAt = DateTimeOffset.UtcNow.AddMinutes(10).ToUnixTimeMilliseconds();
            Click("Pair");
            Assert(Text("Digits") == "0123 4567" && Text("Countdown").Contains("失效"), "leading zeroes");
            Capture("pair");
            response.phoneCount++;
            panel.Execute("status").GetAwaiter().GetResult();
            Assert(Text("DialogTitle").Contains("新授权") && Text("Digits") == "" && panel.Element<Image>("QR").Source == null, "pair consumed");
            Click("CloseDialog");
            Click("Primary");
            Click("Cancel");
            Assert(!calls.Contains("stop"), "cancel stop");
            Click("Primary");
            response = State("stopped",false,"unknown","unknown");
            response.ok = true;
            Click("Confirm");
            Assert(calls[calls.Count-1] == "stop" && Text("Badge").Contains("暂停"), "stop");
            response = State("authentication_boundary_failed", true,"ready","down");
            Click("Check");
            Assert(!panel.Element<Button>("Pair").IsEnabled && Text("Headline") != "可以连接了", "identity failure");
            response = State("running", true,"ready","unknown");
            panel.Execute("status").GetAwaiter().GetResult();
            Assert(!panel.Element<Button>("Pair").IsEnabled, "unsafe relay stays blocked");
            Click("Help");
            Capture("help");
            Click("CloseDialog");
            response=State("relay_not_configured",false,"unknown","unknown");
            response.endpoint="";
            response.phoneCount=0;
            panel.Apply(response,"doctor");
            Assert(Text("PrimaryLabel")=="设置连接","first run has a clear action");
            Capture("welcome");
            Click("Primary");
            Assert(panel.Element<StackPanel>("CloudBox").IsVisible || panel.Element<StackPanel>("CloudBox").Visibility==Visibility.Visible,"first run cloud");
            Click("SaveSetup");
            Assert(panel.Element<ComboBox>("Account").SelectedIndex==0,"single account preselected");
            Capture("cloud");
            panel.Element<RadioButton>("Custom").IsChecked=true;
            Assert(panel.Element<StackPanel>("CustomBox").Visibility==Visibility.Visible,"provided endpoint form");
            Capture("custom");
            panel.Element<RadioButton>("Cloud").IsChecked=true;
            response=State("ready",true,"ready","ready");
            response.phones=new []{new Entry {name="Mate 70",id="example-id",createdAt=1234567890000}};
            Click("SaveSetup");
            Assert(calls[calls.Count-3]=="configure"&&calls[calls.Count-2]=="start"&&calls[calls.Count-1]=="doctor","configure then connect and verify");
            Click("Devices");
            Capture("devices");
            Click("Revoke");
            Assert(!calls.Contains("revoke"),"revocation requires confirmation");
            Click("Revoke");
            Assert(calls[calls.Count-1]=="revoke"&&panel.Element<ListBox>("PhoneList").Items.Count==0,"revocation updates the list");
            Click("CloseDialog");
        }
        Console.WriteLine("Panel: {0} checks passed.", passed);
    }
}
