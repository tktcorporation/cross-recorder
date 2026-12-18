#!/usr/bin/python3
"""Manual GTK 3 integration check. Run with /usr/bin/python3 test_dictation_gtk.py --run.

Requires xvfb, xauth, dbus-run-session, at-spi2-core, python3-gi,
gir1.2-gtk-3.0 and gir1.2-atspi-2.0. No GUI imports or sessions on discovery.
"""

import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time


def _fixture():
    if (os.environ.get("DICTATION_GTK_ISOLATED") != "1"
            or not os.environ.get("DISPLAY")
            or not os.environ.get("DBUS_SESSION_BUS_ADDRESS")
            or "AT_SPI_BUS_ADDRESS" in os.environ):
        raise RuntimeError("Refusing to run outside the private Xvfb and D-Bus session")
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("Atspi", "2.0")
    from gi.repository import Gtk, GLib

    window = Gtk.Window()
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
    entry, other, secure = Gtk.Entry(), Gtk.Entry(), Gtk.Entry()
    secure.set_visibility(False)
    box.add(entry)
    box.add(other)
    box.add(secure)
    window.add(box)
    window.show_all()
    window.present()
    context = GLib.MainContext.default()

    def pump():
        # AT-SPI sends synchronous queries to this process during both phases.
        if not context.iteration(False):
            time.sleep(0.002)

    def settle(seconds):
        until = time.monotonic() + seconds
        while time.monotonic() < until:
            pump()

    def read_status(process, case, stage):
        deadline = time.monotonic() + 5
        data = bytearray()
        while not data.endswith(b"\n"):
            if time.monotonic() > deadline:
                raise TimeoutError(f"{case}: timeout waiting for {stage}")
            chunk = process.stdout.read(128)
            if chunk == b"":
                raise RuntimeError(f"{case}: helper exited before {stage}")
            if chunk:
                data.extend(chunk)
            pump()
        return data.decode().strip()

    def check(case, expected):
        # Keep a dedicated password widget so its AT-SPI role never changes.
        target = secure if case == "password" else entry
        target.grab_focus()
        secure.set_text("xy")
        entry.set_text("ab")
        other.set_text("other")
        target.set_position(1)
        if case == "initial-selection":
            entry.select_region(0, 1)
        settle(0.18)
        if not target.has_focus():
            raise RuntimeError(f"{case}: GTK fixture failed to focus the expected entry")
        helper = Path(__file__).with_name("dictation-target.py")
        with subprocess.Popen(
            [sys.executable, "-I", "-B", str(helper)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0,
        ) as process:
            try:
                os.set_blocking(process.stdout.fileno(), False)
                start = read_status(process, case, "initial status")
                if start != expected[0]:
                    raise AssertionError(f"{case}: expected {expected[0]}, got {start}")
                actual = [start]
                if start == "ready":
                    if case == "caret":
                        entry.set_position(2)
                    elif case == "selection":
                        entry.select_region(0, 1)
                    elif case == "focus":
                        other.grab_focus()
                    settle(0.1)
                    process.stdin.write("例".encode())
                    process.stdin.close()
                    actual.append(read_status(process, case, "final status"))
                process.wait(timeout=5)
                if process.returncode or process.stdout.read():
                    raise RuntimeError(f"{case}: abnormal helper exit or extra output")
            finally:
                if process.poll() is None:
                    process.kill()

        fields = entry.get_text(), other.get_text(), secure.get_text()
        wanted = ("a例b" if case == "insert" else "ab", "other", "xy")
        if actual != expected or fields != wanted:
            raise AssertionError(f"{case}: expected {expected} {wanted}, got {actual} {fields}")
        print(f"PASS {case}: {' '.join(actual)}", flush=True)

    settle(0.65)
    # Repeat with the same widgets to catch stale focus or selection state.
    for _ in range(2):
        for case, expected in (
            ("caret", ["ready", "focus-changed"]),
            ("selection", ["ready", "unsupported"]),
            ("focus", ["ready", "focus-changed"]),
            ("initial-selection", ["unsupported"]),
            ("password", ["unsupported"]),
        ):
            check("insert", ["ready", "inserted"])
            check(case, expected)


def main():
    if sys.argv[1:] != ["--run"]:
        sys.exit(__doc__)
    # Never inherit the user's display, AT-SPI address, session bus or profile.
    # There is deliberately no command-line option to reuse an existing session.
    with tempfile.TemporaryDirectory(prefix="dictation-gtk-") as home:
        env = {k: os.environ[k] for k in ("PATH", "GI_TYPELIB_PATH") if k in os.environ}
        env.update(HOME=home, XDG_RUNTIME_DIR=home, DICTATION_GTK_ISOLATED="1",
                   GTK_A11Y="always",
                   GDK_BACKEND="x11", GSETTINGS_BACKEND="memory", LANG="C.UTF-8")
        command = [
            "xvfb-run", "-a", "dbus-run-session", "--", sys.executable, "-I", "-B",
            "-c", "import runpy,sys; runpy.run_path(sys.argv[1])['_fixture']()",
            str(Path(__file__).resolve()),
        ]
        with subprocess.Popen(command, env=env, cwd=home, start_new_session=True) as session:
            try:
                return session.wait(timeout=90)
            except subprocess.TimeoutExpired:
                sys.exit("GTK fixture exceeded the 90-second session timeout")
            finally:
                if session.poll() is None:
                    os.killpg(session.pid, signal.SIGTERM)


if __name__ == "__main__":
    sys.exit(main())
