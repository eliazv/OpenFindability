"""Offline tests: archive validation, SDK discovery and upload failure propagation."""
import json
import plistlib
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import symbols

MAIN = ("11111111-1111-1111-1111-111111111111", "arm64")
DART = ("22222222-2222-2222-2222-222222222222", "arm64")


class SymbolsTests(unittest.TestCase):
    def test_release_checks_symbols_before_exporting_or_uploading_ipa(self):
        runner = Path(__file__).parent
        release = (runner / "fastlane/Fastfile").read_text(encoding="utf-8").split("lane :release do", 1)[1]
        self.assertLess(release.index('"symbols.py"'), release.index('FileUtils.cp(ipas.first'))
        self.assertLess(release.index('"symbols.py"'), release.index('upload_ipa(api_key'))
        yaml = (runner.parent.parent / "codemagic.yaml").read_text(encoding="utf-8")
        signed = yaml.split("  ios-central-signed:", 1)[1]
        self.assertIn("output/release.dSYM.zip", signed)
        self.assertIn("output/symbols.json", signed)

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.source = Path(temp.name) / "source"
        self.output = Path(temp.name) / "output"
        self.archive = self.source / "build/ios/archive/Runner.xcarchive"
        self.app = self.archive / "Products/Applications/Runner.app"
        self.app.mkdir(parents=True)
        (self.app / "Info.plist").write_bytes(plistlib.dumps({
            "CFBundleExecutable": "Runner", "CFBundleIdentifier": "com.example.app"}))
        (self.app / "Runner").write_bytes(b"mach-o")
        dart = self.app / "Frameworks/App.framework/App"
        dart.parent.mkdir(parents=True)
        dart.write_bytes(b"dart-mach-o")
        for name in ("Runner", "App.framework"):
            file = self.archive / "dSYMs" / (name + ".dSYM") / "Contents/Resources/DWARF" / name
            file.parent.mkdir(parents=True)
            file.write_bytes(b"symbols")
        self.ids = patch.object(symbols, "uuids", side_effect=lambda p: {
            DART if p.name in ("App", "App.framework.dSYM") else MAIN})
        self.ids.start()
        self.addCleanup(self.ids.stop)
        (self.source / "pubspec.lock").write_text("firebase_crashlytics:\n")
        (self.app / "GoogleService-Info.plist").write_bytes(plistlib.dumps({
            "GOOGLE_APP_ID": "1:123:ios:abc", "BUNDLE_ID": "com.example.app"}))

    def test_preserves_every_dsym_and_waits_for_upload(self):
        with patch.object(symbols, "upload_tool", return_value=Path("upload-symbols")), \
                patch.object(symbols.subprocess, "run") as run:
            symbols.process(self.source, self.output, "flutter")
        run.assert_called_once_with(["upload-symbols", "-gsp", str(self.app / "GoogleService-Info.plist"),
                                     "-p", "ios", str(self.archive / "dSYMs")], check=True)
        self.assertEqual("uploaded", json.loads((self.output / "symbols.json").read_text())["crashlytics"])
        with zipfile.ZipFile(self.output / "release.dSYM.zip") as zipped:
            self.assertEqual(2, len(zipped.namelist()))
            self.assertTrue(all(name.startswith("dSYMs/") for name in zipped.namelist()))

    def test_nested_watch_binary_requires_its_own_matching_symbols(self):
        watch = self.app / "PlugIns/Watch.app"
        watch.mkdir(parents=True)
        (watch / "Info.plist").write_bytes(plistlib.dumps({"CFBundleExecutable": "Watch"}))
        (watch / "Watch").write_bytes(b"watch-mach-o")
        watch_uuid = ("33333333-3333-3333-3333-333333333333", "arm64_32")
        with patch.object(symbols, "uuids", side_effect=lambda p: {
                watch_uuid if p.name == "Watch" else DART if p.name in ("App", "App.framework.dSYM") else MAIN}):
            with self.assertRaisesRegex(ValueError, "Missing matching dSYM.*Watch"):
                symbols.archive_symbols(self.archive, self.output, "flutter")

    def test_upload_failure_blocks_release_but_keeps_recovery_artifacts(self):
        with patch.object(symbols, "upload_tool", return_value=Path("upload-symbols")), \
                patch.object(symbols.subprocess, "run", side_effect=subprocess.CalledProcessError(1, "upload")):
            with self.assertRaises(subprocess.CalledProcessError):
                symbols.process(self.source, self.output, "flutter")
        self.assertTrue((self.output / "release.dSYM.zip").is_file())
        self.assertEqual("pending", json.loads((self.output / "symbols.json").read_text())["crashlytics"])

    def test_rejects_missing_dart_symbols_even_when_runner_matches(self):
        with patch.object(symbols, "uuids", side_effect=lambda p: {DART if p.name == "App" else MAIN}):
            with self.assertRaisesRegex(ValueError, "Missing matching dSYM"):
                symbols.process(self.source, self.output, "flutter")

    def test_requires_symbols_for_each_extension_and_architecture(self):
        extension = self.app / "PlugIns/Widget.appex"
        extension.mkdir(parents=True)
        (extension / "Info.plist").write_bytes(plistlib.dumps({"CFBundleExecutable": "Widget"}))
        (extension / "Widget").write_bytes(b"extension")
        with patch.object(symbols, "uuids", side_effect=lambda p: {
                ("33333333-3333-3333-3333-333333333333", "arm64") if p.name == "Widget" else
                DART if p.name in ("App", "App.framework.dSYM") else MAIN}):
            with self.assertRaisesRegex(ValueError, "Widget"):
                symbols.process(self.source, self.output, "flutter")
        with patch.object(symbols, "uuids", side_effect=lambda p: {
                (MAIN[0], "arm64e") if p.name == "Runner" else
                DART if p.name in ("App", "App.framework.dSYM") else MAIN}):
            with self.assertRaisesRegex(ValueError, "Runner"):
                symbols.process(self.source, self.output, "flutter")

    def test_rejects_missing_archive_or_dsyms(self):
        with self.assertRaisesRegex(ValueError, "exactly one Xcode archive"):
            symbols.process(self.source / "other", self.output, "flutter")
        with self.assertRaisesRegex(ValueError, "no dSYMs"):
            symbols.archive_symbols(self.source, self.output, "flutter")

    def test_rejects_wrong_firebase_app_before_upload(self):
        (self.app / "GoogleService-Info.plist").write_bytes(plistlib.dumps({
            "GOOGLE_APP_ID": "1:123:ios:abc", "BUNDLE_ID": "com.example.other"}))
        with patch.object(symbols, "upload_tool") as tool:
            with self.assertRaisesRegex(ValueError, "does not match"):
                symbols.process(self.source, self.output, "flutter")
        tool.assert_not_called()

    def test_app_without_crashlytics_still_preserves_symbols(self):
        (self.source / "pubspec.lock").write_text("other: dependency")
        with patch.object(symbols, "upload_tool") as tool:
            symbols.process(self.source, self.output, "capacitor")
        tool.assert_not_called()
        self.assertEqual("not_configured", json.loads((self.output / "symbols.json").read_text())["crashlytics"])

    def test_missing_tool_is_fatal(self):
        with patch.object(symbols.Path, "home", return_value=self.source):
            with self.assertRaisesRegex(ValueError, "found 0"):
                symbols.upload_tool(self.source)

    def test_finds_cocoapods_and_spm_tools(self):
        for relative in ("ios/Pods/FirebaseCrashlytics/upload-symbols",
                         "build/ios/SourcePackages/checkouts/firebase-ios-sdk/Crashlytics/upload-symbols",
                         "Library/Developer/Xcode/DerivedData/Runner/SourcePackages/checkouts/firebase-ios-sdk/Crashlytics/upload-symbols"):
            with self.subTest(relative=relative):
                file = self.source / relative
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_bytes(b"tool")
                with patch.object(symbols.Path, "home", return_value=self.source), \
                        patch.object(symbols.os, "access", return_value=True):
                    self.assertEqual(file.resolve(), symbols.upload_tool(self.source))
                file.unlink()


class UuidTests(unittest.TestCase):
    def test_parses_uuid_and_architecture_from_native_tool(self):
        with patch.object(symbols.subprocess, "run", return_value=subprocess.CompletedProcess(
                [], 0, stdout="UUID: abcdef01-1234-5678-abcd-ef0123456789 (arm64) /path with spaces/Runner\n")):
            self.assertEqual({("ABCDEF01-1234-5678-ABCD-EF0123456789", "arm64")}, symbols.uuids(Path("Runner")))

    def test_empty_or_failed_native_tool_blocks_release(self):
        with patch.object(symbols.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, stdout="")):
            with self.assertRaisesRegex(ValueError, "No Mach-O UUIDs"):
                symbols.uuids(Path("Runner"))
        with patch.object(symbols.subprocess, "run", side_effect=subprocess.CalledProcessError(1, "dwarfdump")):
            with self.assertRaises(subprocess.CalledProcessError):
                symbols.uuids(Path("Runner"))


if __name__ == "__main__":
    unittest.main()
