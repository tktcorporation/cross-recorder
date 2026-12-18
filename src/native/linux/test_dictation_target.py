"""Exercise the complete helper handshake without a desktop or a real text field."""

import io
from pathlib import Path
import runpy
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch


class DictationTargetTest(unittest.TestCase):
    def setUp(self):
        states = SimpleNamespace(ACTIVE=1, FOCUSED=2, EDITABLE=3, DEFUNCT=4)
        roles = SimpleNamespace(ENTRY=1, TEXT=2)
        self.atspi = Mock(StateType=states, Role=roles)
        self.atspi.init.return_value = 0
        self.gi = Mock()
        self.gi.repository.Atspi = self.atspi
        self.gi.repository.GLib.Error = RuntimeError

        def node(path, *flags):
            item = Mock(path=path)
            item.app.bus_name = ":1.77"
            item.get_state_set.return_value.contains.side_effect = flags.__contains__
            return item

        self.field = node("/entry", states.FOCUSED, states.EDITABLE)
        self.field.get_role.return_value = roles.ENTRY
        self.field.get_attributes.return_value = {}
        self.field.get_n_selections.return_value = 0
        self.field.get_character_count.return_value = 100000
        self.field.get_caret_offset.return_value = 0
        self.field.insert_text.return_value = True
        self.window = node("/window", states.ACTIVE)
        desktop = self.atspi.get_desktop.return_value
        app = node("/app")
        for parent, child in [(desktop, app), (app, self.window), (self.window, self.field)]:
            parent.get_child_count.return_value = 1
            parent.get_child_at_index.return_value = child

    def check_helper(self, expected, during_recording=None):
        output = io.StringIO()
        payload = "テスト".encode()

        def read():
            self.assertEqual(output.getvalue(), "ready\n")
            if during_recording:
                during_recording()
            return payload

        stdin = SimpleNamespace(buffer=Mock())
        stdin.buffer.read.side_effect = read
        with patch.dict(sys.modules, {"gi": self.gi, "gi.repository": self.gi.repository}), \
                patch.object(sys, "stdin", stdin), patch.object(sys, "stdout", output):
            runpy.run_path(str(Path(__file__).with_name("dictation-target.py")), run_name="__main__")
        self.assertEqual(output.getvalue().splitlines(), expected.split())
        self.field.get_text.assert_not_called()
        self.field.get_selection.assert_not_called()
        if "ready" not in expected:
            stdin.buffer.read.assert_not_called()
        if "inserted" not in expected:
            self.field.insert_text.assert_not_called()
        else:
            self.field.insert_text.assert_called_once_with(
                self.field.get_caret_offset.return_value, payload.decode(), len(payload))

    def test_empty_field(self):
        self.field.get_character_count.return_value = 0
        self.check_helper("ready inserted")

    def test_unchanged_large_offset(self):
        self.field.get_caret_offset.return_value = 90000
        self.check_helper("ready inserted")

    def test_selection_before_recording(self):
        self.field.get_n_selections.return_value = 1
        self.check_helper("unsupported")

    def test_selection_after_recording(self):
        self.field.get_n_selections.side_effect = [0, 1]
        self.check_helper("ready unsupported")

    def test_caret_moved(self):
        self.field.get_caret_offset.side_effect = [0, 65536]
        self.check_helper("ready focus-changed")

    def test_replaced_field(self):
        self.check_helper("ready focus-changed", lambda: setattr(self.field, "path", "/other"))

    def test_invalid_start_offset(self):
        self.field.get_caret_offset.return_value = -1
        self.check_helper("unsupported")

    def test_field_shrank(self):
        self.field.get_caret_offset.return_value = 5
        self.field.get_character_count.side_effect = [5, 2]
        self.check_helper("ready unsupported")

    def test_unreadable_selection(self):
        self.field.get_n_selections.return_value = -1
        self.check_helper("unsupported")

    def test_timeout(self):
        self.field.get_n_selections.side_effect = [0, TimeoutError()]
        self.check_helper("ready unsupported")


if __name__ == "__main__":
    unittest.main()
