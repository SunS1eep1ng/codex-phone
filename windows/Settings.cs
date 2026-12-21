using System;
using System.Diagnostics;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;

namespace RemoteVibe
{
    internal sealed partial class Panel
    {
        readonly Func<string,object,Action<Progress>,Task<Status>> change;
        bool changing;
        int sequence;
        bool CloudChosen { get { return Element<RadioButton>("Cloud").IsChecked == true; } }
        ComboBox Accounts { get { return Element<ComboBox>("Account"); } }
        CheckBox AutoStart { get { return Element<CheckBox>("AutoStart"); } }
        string Proxy { get { return Element<TextBox>("Proxy").Text.Trim(); } }
        bool Reuse { get { return last.provider=="cloudflare" && last.HasEndpoint; } }

        void WireSettings() {
            Click("Settings", Settings);
            Click("Devices", Devices);
            Click("Revoke", Revoke);
            Click("Authorize", () => LoadAccounts(Reuse || Accounts.Items.Count>0));
            Click("SaveSetup", SaveSetup);
            Click("CloudLoginPage", () => {
                try { Process.Start(new ProcessStartInfo("https://dash.cloudflare.com/oauth2/device/verify") { UseShellExecute=true }); }
                catch { Label("DialogNote").Text += "  请打开 dash.cloudflare.com/oauth2/device/verify"; }
            });
            Element<RadioButton>("Cloud").Checked += delegate { UpdateSetup(true); };
            Element<RadioButton>("Custom").Checked += delegate { UpdateSetup(true); };
            Accounts.SelectionChanged += delegate { UpdateSetup(); };
            AutoStart.Click += delegate { SetAutoStart(); };
        }

        void Settings() {
            if (busy) return;
            Dialog("连接设置", last.running ? "当前服务运行中。修改前请关闭此窗口并点击「暂停服务」，已有手机授权会保留。" :
                "首次连接先设置外网入口，再开启服务。电脑会检查桌面会话和中继，完成后即可扫码。",
                last.running ? "更换外网地址后，请在手机上重新扫码。" : "只对远程vibe 生效，留空使用默认网络。");
            Element<TextBox>("Origin").Text=last.provider=="provided" ? last.endpoint ?? "" : "";
            Element<TextBox>("Proxy").Text=last.proxy ?? "";
            Accounts.ItemsSource=null;
            Element<RadioButton>(last.HasEndpoint && !Reuse ? "Custom" : "Cloud").IsChecked=true;
            Visible("SettingsBox",true);
            Visible("CloudLoginPage",false);
            UpdateSetup(true);
        }

        void UpdateSetup(bool hint=false) {
            bool cloud=CloudChosen;
            Visible("CloudBox",cloud);
            Visible("CustomBox",!cloud);
            Label("CloudHint").Text=Reuse && Accounts.SelectedItem==null ?
                "已部署到 " +last.endpoint+"。直接保存会沿用此入口。重新授权可再次发布。" :
                "通过浏览器授权 Wrangler，选择账号后再创建 Worker 和 KV 存储。使用免费额度，无需购买域名。";
            if (hint && cloud) Label("DialogNote").Text="代理只对远程vibe 生效，留空使用默认网络。";
            if (hint && !cloud) Label("DialogNote").Text=last.gatewayPort>0 ?
                "请将 HTTPS 和 WebSocket 转发至本机 127.0.0.1 端口 "+last.gatewayPort+"。":
                "启动后重新打开「连接设置」查看本机转发端口，需同时转发 HTTPS 与 WebSocket。";
            bool needLogin=cloud&&!Reuse&&Accounts.Items.Count==0;
            Button("Authorize").Content=needLogin ? "读取已授权账号" : "重新授权";
            Button("SaveSetup").Content=cloud ? Accounts.Items.Count>0 ? "发布并启动" : Reuse ? "保存并启动" : "授权 Cloudflare" : "保存并启动";
            foreach(string key in new[]{"Cloud","Custom","Account","Authorize","SaveSetup","Proxy","Origin"})
                Element<FrameworkElement>(key).IsEnabled=!changing&&!last.running;
            Accounts.IsEnabled=Accounts.IsEnabled && Accounts.Items.Count>0;
        }

        async Task<Status> Change(string action,object input,string message) {
            if(changing || busy || change==null) return null;
            int current=++sequence;
            changing=busy=true;
            SetButtons();
            UpdateSetup();
            Label(DialogOpen ? "DialogNote" : "Hint").Text=message;
            Visible("SetupProgress",true);
            Visible("CloudLoginPage",false);
            Button("CloseDialog").IsEnabled=Button("Revoke").IsEnabled=false;
            try {
                var result=await change(action,input,update=>Window.Dispatcher.BeginInvoke(new Action(()=>{
                    if(current!=sequence || !changing || exiting) return;
                    string note=null;
                    switch(update.stage){
                        case "authorize":
                            note="请在浏览器允许访问。授权码为 "+update.code+"，约 5 分钟内有效。";
                            Visible("CloudLoginPage",true);
                            break;
                        case "namespace": note="正在创建地址存储…"; break;
                        case "deploy": note="正在发布中继服务…"; break;
                        case "register": note="正在配置电脑与中继的连接…"; break;
                    }
                    if(note!=null) Label("DialogNote").Text=note;
                })));
                Label(DialogOpen ? "DialogNote" : "Hint").Text=result.message;
                return result.ok ? result : null;
            } catch {
                Label(DialogOpen ? "DialogNote" : "Hint").Text="操作未完成。请检查网络和本机文件后重试。";
                return null;
            } finally {
                changing=busy=false;
                Visible("SetupProgress",false);
                Visible("CloudLoginPage",false);
                Button("CloseDialog").IsEnabled=Button("Revoke").IsEnabled=true;
                UpdateSetup();
                SetButtons();
            }
        }

        async void LoadAccounts(bool login) {
            var result=await Change(login?"authorize":"accounts",new { proxy=Proxy },
                login ? "正在打开 Cloudflare 授权页…" : "正在读取本机已授权的 Cloudflare 账号…");
            if(result==null) return;
            Accounts.ItemsSource=result.accounts;
            Accounts.SelectedIndex=Accounts.Items.Count==1 ? 0 : -1;
            UpdateSetup();
            Label("DialogNote").Text="请核对账号，点击「发布并启动」后会在该账号下配置中继。";
        }

        async void SaveSetup() {
            var account=Accounts.SelectedItem as Entry;
            if(CloudChosen && account==null && !Reuse) {
                if(Accounts.Items.Count==0) LoadAccounts(true);
                else Label("DialogNote").Text="请先选择发布账号。";
                return;
            }
            var result=await Change("configure", new {
                provider=CloudChosen?"cloudflare":"provided",proxy=Proxy,
                endpoint=Element<TextBox>("Origin").Text.Trim(),account=CloudChosen&&account!=null?account.id:null
            },"正在保存连接设置…");
            if(result==null) return;
            CloseDialog();
            Apply(result,"configure");
            await Execute("start");
            if(last.running) await Execute("doctor");
        }

        async void SetAutoStart(){
            var result=await Change("startup",new { login=AutoStart.IsChecked==true },"正在保存…");
            if(result!=null) last.login=result.login;
            AutoStart.IsChecked=last.login;
        }

        void Devices() {
            Dialog("我的手机","选择要解除授权的手机。列表显示配对时间和设备编号前六位。",last.running ?
                "解除后该手机会断开，再次连接需要重新扫码。" : "服务已暂停。开启后可以解除授权。");
            Visible("DeviceBox",true);
            var list=Element<ListBox>("PhoneList");
            list.ItemsSource=last.phones;
            if(list.Items.Count>0) list.SelectedIndex=0;
            else Label("Explanation").Text="还没有已授权的手机。在主界面点击「配对手机」即可添加。";
            Button("Revoke").IsEnabled=last.running&&list.Items.Count>0;
            Button("Revoke").Content="解除所选授权";
            Button("Revoke").Tag=null;
            list.SelectionChanged -= ResetRevoke;
            list.SelectionChanged += ResetRevoke;
        }

        void ResetRevoke(object sender, SelectionChangedEventArgs e) {
            Button("Revoke").Tag=null;
            Button("Revoke").Content="解除所选授权";
        }

        async void Revoke(){
            var phone=Element<ListBox>("PhoneList").SelectedItem as Entry;
            if(phone==null) return;
            if(!object.ReferenceEquals(phone,Button("Revoke").Tag)){
                Button("Revoke").Tag=phone;
                Button("Revoke").Content="再次点击，确认解除";
                return;
            }
            Element<ListBox>("PhoneList").IsEnabled=false;
            var result=await Change("revoke",new { id=phone.id },"正在解除授权…");
            Element<ListBox>("PhoneList").IsEnabled=true;
            if(result==null) return;
            Apply(result,"revoke");
            Devices();
            Label("DialogNote").Text="已解除 "+phone.name+" 的授权。";
        }
    }
}
