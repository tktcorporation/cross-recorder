using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;

// UI Automation identifies the focused element. Only a native edit control
// accepts a targeted selection replacement; never fall back to SendInput.
internal static class DictationTarget
{
    [StructLayout(LayoutKind.Sequential)]
    private struct GuiThreadInfo
    {
        public int Size, Flags;
        public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
        public int Left, Top, Right, Bottom;
    }

    [DllImport("user32.dll")]
    private static extern bool GetGUIThreadInfo(uint threadId, ref GuiThreadInfo info);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int length);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW", ExactSpelling = true)]
    private static extern int GetStyle(IntPtr hwnd, int index);
    [DllImport("user32.dll")]
    private static extern bool IsWindowUnicode(IntPtr hwnd);
    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", ExactSpelling = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr Send(IntPtr hwnd, uint message, IntPtr wParam, string text,
                                      uint flags, uint timeout, out IntPtr result);

    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", ExactSpelling = true)]
    private static extern IntPtr ReadSelection(IntPtr hwnd, uint message, ref int start, ref int end,
                                               uint flags, uint timeout, out IntPtr result);

    private const uint GetSelection = 0x00B0;
    private const uint AbortIfHung = 2;
    private const uint GetPasswordChar = 0x00D2;
    private const uint ReplaceSelection = 0x00C2;
    private const int PasswordOrReadOnly = 0x20 | 0x800;

    private sealed class Target
    {
        public AutomationElement Element;
        public IntPtr Window;
        public uint Process;
    }

    private static Target FocusedTarget()
    {
        var element = AutomationElement.FocusedElement;
        if (element == null) return null;
        var info = element.Current;
        if (!info.HasKeyboardFocus || !info.IsEnabled || info.IsPassword ||
            (info.ControlType != ControlType.Edit && info.ControlType != ControlType.Document))
            return null;

        var window = new IntPtr(info.NativeWindowHandle);
        uint pid;
        if (window == IntPtr.Zero || !IsWindowUnicode(window) ||
            GetWindowThreadProcessId(window, out pid) == 0 || pid != info.ProcessId)
            return null;
        var name = new StringBuilder(128);
        if (GetClassName(window, name, name.Capacity) == 0) return null;
        switch (name.ToString().ToUpperInvariant())
        {
            case "EDIT":
            case "RICHEDIT20W":
            case "RICHEDIT50W":
            case "RICHEDITD2DPT":
                break;
            default: return null;
        }
        int style = GetStyle(window, -16);
        IntPtr password;
        if (style == 0 || (style & PasswordOrReadOnly) != 0 ||
            Send(window, GetPasswordChar, IntPtr.Zero, null, AbortIfHung, 250, out password) == IntPtr.Zero ||
            password != IntPtr.Zero)
            return null;
        return new Target { Element = element, Window = window, Process = pid };
    }

    private static int? EmptyCaret(IntPtr window)
    {
        // EM_GETSEL marshals two DWORD offsets even across processes. The
        // packed return value alone cannot represent positions past 65535.
        int start = -1, end = -1;
        IntPtr packed;
        if (ReadSelection(window, GetSelection, ref start, ref end, AbortIfHung, 150, out packed)
            == IntPtr.Zero || start < 0 || start != end)
            return null;
        int expected = start > 65535 ? -1 : (start << 16) | start;
        if (unchecked((int)packed.ToInt64()) != expected) return null;
        return start;
    }

    private static string Insert()
    {
        Target target = FocusedTarget();
        if (target == null) return "unsupported";
        int? caret = EmptyCaret(target.Window);
        if (!caret.HasValue) return "unsupported";
        Console.WriteLine("ready");
        Console.Out.Flush();
        string text;
        using (var reader = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false, true), false))
            text = reader.ReadToEnd();
        if (text.Length == 0) return null;
        foreach (char c in text)
            if (char.IsControl(c) || c == '\u2028' || c == '\u2029') return "failed";

        Target current = FocusedTarget();
        if (current == null || target.Window != current.Window || target.Process != current.Process ||
            !Automation.Compare(target.Element, current.Element))
            return "focus-changed";

        int? position = EmptyCaret(target.Window);
        if (!position.HasValue) return "unsupported";
        if (position != caret) return "focus-changed";

        // Check the foreground thread immediately before delivery; UIA providers
        // can return cached focus information after an application switch.
        var gui = new GuiThreadInfo { Size = Marshal.SizeOf(typeof(GuiThreadInfo)) };
        if (!GetGUIThreadInfo(0, ref gui) || gui.Focus != target.Window) return "focus-changed";
        IntPtr result;
        return Send(target.Window, ReplaceSelection, new IntPtr(1), text, AbortIfHung, 750, out result)
            == IntPtr.Zero ? "failed" : "inserted";
    }

    [MTAThread]
    private static void Main()
    {
        try
        {
            string status = Insert();
            if (status != null) Console.WriteLine(status);
        }
        catch (UnauthorizedAccessException) { Console.WriteLine("permission"); }
        catch (ElementNotAvailableException) { Console.WriteLine("focus-changed"); }
        catch (Exception) { Console.WriteLine("failed"); }
    }
}
