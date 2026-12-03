import importlib.util
import json
from pathlib import Path
import tempfile
import unittest


spec = importlib.util.spec_from_file_location("hou_ge_start", Path(__file__).resolve().parents[1] / "start.py")
start = importlib.util.module_from_spec(spec)
spec.loader.exec_module(start)


class LocalDevelopmentOptionsTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / "start.local.json"
        self.addCleanup(self.temp.cleanup)

    def write(self, value):
        self.path.write_text(json.dumps(value), encoding="utf-8")

    def apply(self, env):
        start.apply_local_development_options(env, self.path)
        return env

    def test_missing_or_false_preserves_default(self):
        self.assertEqual(self.apply({}), {})
        self.write({"enableLegacyRequirements": False})
        self.assertEqual(self.apply({}), {})

    def test_true_is_an_explicit_process_opt_in(self):
        self.write({"enableLegacyRequirements": True})
        self.assertEqual(self.apply({}), {"HOU_GE_ENABLE_REQUIREMENTS": "1"})

    def test_explicit_configuration_or_override_takes_precedence(self):
        self.write({"enableLegacyRequirements": True})
        self.assertEqual(self.apply({"HOU_GE_CONFIG": "other.json"}), {"HOU_GE_CONFIG": "other.json"})
        self.assertEqual(self.apply({"HOU_GE_ENABLE_REQUIREMENTS": "0"}), {"HOU_GE_ENABLE_REQUIREMENTS": "0"})

    def test_malformed_preferences_fail_before_startup(self):
        for value in ({}, {"enableLegacyRequirements": "true"},
                      {"enableLegacyRequirements": True, "unknown": True}, []):
            with self.subTest(value=value):
                self.write(value)
                with self.assertRaises(RuntimeError):
                    self.apply({})
        self.path.write_text("{invalid", encoding="utf-8")
        with self.assertRaises(RuntimeError):
            self.apply({})


if __name__ == "__main__":
    unittest.main()
