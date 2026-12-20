using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

// WScript.Shell.Save uses the system code page on some Windows versions.
// IShellLinkW and IPersistFile preserve both the path and the shortcut label.
namespace RemoteVibe
{
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    internal class ShellLink { }

    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IShellLinkW
    {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int length, IntPtr data, uint flags);
        void GetIDList(out IntPtr idList);
        void SetIDList(IntPtr idList);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int length);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int length);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string path);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int length);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
        void GetHotkey(out ushort hotkey);
        void SetHotkey(ushort hotkey);
        void GetShowCmd(out int mode);
        void SetShowCmd(int mode);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int length, out int index);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
        void Resolve(IntPtr hwnd, uint flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
    }

    public sealed class Shortcut
    {
        readonly string file;
        public string TargetPath { get; set; }
        public string Description { get; set; }
        public string WorkingDirectory { get; set; }
        public string Arguments { get; set; }

        public Shortcut(string path)
        {
            file = path;
            if (!File.Exists(path)) return;
            var link = (IShellLinkW)new ShellLink();
            try
            {
                ((IPersistFile)link).Load(path, 0);
                var text = new StringBuilder(32768);
                link.GetPath(text, text.Capacity, IntPtr.Zero, 4); // SLGP_RAWPATH
                TargetPath = text.ToString();
                link.GetArguments(text.Clear(), text.Capacity);
                Arguments = text.ToString();
                link.GetDescription(text.Clear(), text.Capacity);
                Description = text.ToString();
                link.GetWorkingDirectory(text.Clear(), text.Capacity);
                WorkingDirectory = text.ToString();
            }
            finally { Marshal.FinalReleaseComObject(link); }
        }

        public void Save()
        {
            var link = (IShellLinkW)new ShellLink();
            try
            {
                link.SetPath(TargetPath);
                link.SetWorkingDirectory(WorkingDirectory);
                link.SetArguments(Arguments);
                link.SetDescription(Description);
                ((IPersistFile)link).Save(file, true);
            }
            finally { Marshal.FinalReleaseComObject(link); }
        }
    }
}
