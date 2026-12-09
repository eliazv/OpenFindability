import tempfile
import unittest
from pathlib import Path
from bundle_layout import layout_problems, shipped_bundles


class BundleLayoutTests(unittest.TestCase):
    def test_watch_and_nested_complication_are_not_silently_omitted(self):
        for folder in ("PlugIns", "Watch"):
            with self.subTest(folder=folder), tempfile.TemporaryDirectory() as temporary:
                main = Path(temporary) / "Runner.app"
                paths = [main, main / "PlugIns/QuoteWidget.appex",
                         main / folder / "CitCalWatch.app",
                         main / folder / "CitCalWatch.app/PlugIns/Widgets.appex"]
                for path in paths:
                    path.mkdir(parents=True, exist_ok=True)
                (main / "Frameworks/Example.framework").mkdir(parents=True)
                self.assertEqual(shipped_bundles(main)[0], main)
                self.assertEqual(set(shipped_bundles(main)), set(paths))
                problems = layout_problems(main)
                if folder == "Watch":
                    self.assertEqual(problems, [])
                else:
                    self.assertEqual(problems, ["PlugIns/CitCalWatch.app must be embedded in Watch/, not PlugIns/"])


if __name__ == "__main__":
    unittest.main()
