#!/usr/bin/python3
"""Insert UTF-8 stdin only in the original focused AT-SPI text control."""

import sys
from collections import deque
from time import monotonic

try:
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi, GLib
except (ImportError, ValueError):
    print("unsupported")
    sys.exit(0)


def identity(node):
    # The unique D-Bus owner and the object path identify an accessible, unlike
    # a process name, editable label, or position in a changing widget tree.
    if not node.app or not node.app.bus_name or not node.path:
        return None
    return node.app.bus_name, node.path


def children(node, deadline):
    count = node.get_child_count()
    if count < 0 or count > 4096:
        raise TimeoutError
    for index in range(count):
        if monotonic() > deadline:
            raise TimeoutError
        child = node.get_child_at_index(index)
        if child is not None:
            yield child


def active(window):
    return window.get_state_set().contains(Atspi.StateType.ACTIVE)


def focused():
    desktop = Atspi.get_desktop(0)
    if desktop is None:
        return None
    deadline = monotonic() + 1.5
    desktop.clear_cache()
    windows = [window for app in children(desktop, deadline)
               for window in children(app, deadline) if active(window)]
    # Window managers may expose their own "active" frame as well. Require
    # exactly one focused object across all active frames.
    queue = deque((window, window) for window in windows)
    found = None
    seen = set()
    while queue:
        window, node = queue.popleft()
        if node in seen:
            continue
        seen.add(node)
        if len(seen) > 4096 or monotonic() > deadline:
            return None
        states = node.get_state_set()
        if states.contains(Atspi.StateType.FOCUSED):
            if found or not identity(window) or not identity(node):
                return None
            found = window, node
            continue
        queue.extend((window, child) for child in children(node, deadline))
    return found


def editable(node):
    states = node.get_state_set()
    if (node.get_role() not in (Atspi.Role.ENTRY, Atspi.Role.TEXT)
            or not states.contains(Atspi.StateType.FOCUSED)
            or not states.contains(Atspi.StateType.EDITABLE)
            or states.contains(Atspi.StateType.DEFUNCT)
            or not node.get_text_iface() or not node.get_editable_text_iface()):
        return False
    # Password controls normally have PASSWORD_TEXT role. Also reject web
    # controls exposing only an input type through accessibility attributes.
    return not any("password" in value.lower() for value in node.get_attributes().values())


def empty_caret(node):
    # Query offsets only. Never fetch the field or selected text.
    count = node.get_character_count()
    if node.get_n_selections() != 0:
        return None
    offset = node.get_caret_offset()
    return offset if 0 <= offset <= count else None


def run():
    Atspi.set_timeout(350, 500)
    if Atspi.init() != 0:
        return "unsupported"
    original = focused()
    if not original or not editable(original[1]):
        return "unsupported"
    target = tuple(map(identity, original))
    caret = empty_caret(original[1])
    if caret is None:
        return "unsupported"
    print("ready", flush=True)
    raw = sys.stdin.buffer.read()
    if not raw or b"\x00" in raw:
        return "unsupported"
    text = raw.decode("utf-8")
    current = focused()
    if not current or tuple(map(identity, current)) != target:
        return "focus-changed"
    window, node = current
    # No GLib event loop runs while blocked on stdin. Discard stale focus
    # flags and recheck immediately before the one permitted mutation.
    window.clear_cache()
    if not active(window) or not editable(node):
        return "focus-changed"
    position = empty_caret(node)
    if position is None:
        return "unsupported"
    if position != caret:
        return "focus-changed"
    # AT-SPI specifies the position in characters but the payload in bytes.
    return "inserted" if node.insert_text(caret, text, len(raw)) else "failed"


if __name__ == "__main__":
    try:
        status = run()
    except GLib.Error as error:
        status = "permission" if "denied" in str(error).lower() else "unsupported"
    except PermissionError:
        status = "permission"
    except (AttributeError, TypeError, TimeoutError, UnicodeError):
        status = "unsupported"
    except Exception:
        # Keep the final status single-token and never log dictated text.
        status = "failed"
    print(status)
