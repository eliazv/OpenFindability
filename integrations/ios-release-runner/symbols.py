"""Preserve archive dSYMs and upload Crashlytics symbols before publishing an IPA.

Runs on the macOS builder, outside Xcode's asynchronous build phase. Failures are
fatal; the ZIP is written first so a failed upload can still be recovered.
"""
import argparse
import json
import os
import plistlib
import re
import subprocess
import zipfile
from pathlib import Path
from bundle_layout import shipped_bundles


def uuids(path):
    result = subprocess.run(["dwarfdump", "--uuid", str(path)],
                            capture_output=True, text=True, check=True)
    found = re.findall(r"UUID: ([0-9A-Fa-f-]{36}) \(([^)]+)\)", result.stdout)
    if not found:
        raise ValueError("No Mach-O UUIDs: " + str(path))
    return {(uuid.upper(), arch) for uuid, arch in found}


def archive_symbols(archive, output, framework):
    bundles = sorted((archive / "dSYMs").glob("*.dSYM"))
    if not bundles:
        raise ValueError("Archive has no dSYMs; refusing to publish this build.")
    available = set()
    manifest = []
    for bundle in bundles:
        ids = uuids(bundle)
        available.update(ids)
        manifest.append({"file": bundle.name, "uuids": sorted(ids)})
    apps = list((archive / "Products" / "Applications").glob("*.app"))
    if len(apps) != 1:
        raise ValueError("Expected exactly one archived application.")
    app = apps[0]
    binaries = []
    for product in shipped_bundles(app):
        with (product / "Info.plist").open("rb") as handle:
            info = plistlib.load(handle)
        binaries.append(product / info["CFBundleExecutable"])
    if framework == "flutter":
        binaries.append(app / "Frameworks" / "App.framework" / "App")
    for binary in binaries:
        if not binary.is_file() or not uuids(binary).issubset(available):
            raise ValueError("Missing matching dSYM for " + str(binary))

    output.mkdir(parents=True, exist_ok=True)
    # Keep only symbols, never the signed archive, provisioning profiles or keys.
    with zipfile.ZipFile(output / "release.dSYM.zip", "w", zipfile.ZIP_DEFLATED) as zipped:
        for bundle in bundles:
            for file in sorted(bundle.rglob("*")):
                if file.is_file():
                    zipped.write(file, file.relative_to(archive))
    receipt = {"sha": os.environ.get("SHA"), "version": os.environ.get("BUILD_NAME"),
               "build": os.environ.get("BUILD_NUMBER"), "symbols": manifest,
               "crashlytics": "pending"}
    write_receipt(output, receipt)
    return app, receipt


def write_receipt(output, receipt):
    (output / "symbols.json").write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")


def requires_crashlytics(source):
    files = [source / "pubspec.lock", *source.glob("ios/**/Podfile.lock"),
             *source.glob("ios/**/*.xcodeproj/project.pbxproj")]
    return any(file.is_file() and re.search(r"firebase_crashlytics:|FirebaseCrashlytics|Crashlytics/run",
                                           file.read_text(encoding="utf-8")) for file in files)


def upload_tool(source):
    candidates = [*source.glob("ios/**/FirebaseCrashlytics/upload-symbols"),
                  *source.glob("ios/**/firebase-ios-sdk/Crashlytics/upload-symbols"),
                  *source.glob("build/ios/**/firebase-ios-sdk/Crashlytics/upload-symbols"),
                  *(Path.home() / "Library/Developer/Xcode/DerivedData").glob(
                      "*/SourcePackages/checkouts/firebase-ios-sdk/Crashlytics/upload-symbols")]
    candidates = sorted({file.resolve() for file in candidates if file.is_file() and os.access(file, os.X_OK)})
    if len(candidates) != 1:
        raise ValueError("Expected one installed Crashlytics upload-symbols tool, found " + str(len(candidates)))
    return candidates[0]


def process(source, output, framework):
    archives = sorted((source / "build" / "ios").glob("**/*.xcarchive"))
    if len(archives) != 1:
        raise ValueError("Expected exactly one Xcode archive.")
    archive = archives[0]
    app, receipt = archive_symbols(archive, output, framework)
    if requires_crashlytics(source):
        plist = app / "GoogleService-Info.plist"
        with plist.open("rb") as handle:
            config = plistlib.load(handle)
        with (app / "Info.plist").open("rb") as handle:
            info = plistlib.load(handle)
        if not config.get("GOOGLE_APP_ID") or config.get("BUNDLE_ID") != info.get("CFBundleIdentifier"):
            raise ValueError("Archived Firebase configuration does not match the application.")
        # No --build-phase: wait for upload completion and propagate its exit code.
        subprocess.run([str(upload_tool(source)), "-gsp", str(plist), "-p", "ios",
                        str(archive / "dSYMs")], check=True)
        receipt["crashlytics"] = "uploaded"
    else:
        receipt["crashlytics"] = "not_configured"
    write_receipt(output, receipt)
    print("Archive UUIDs verified; release.dSYM.zip preserved; Crashlytics: " + receipt["crashlytics"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--framework", choices=["flutter", "capacitor"], required=True)
    args = parser.parse_args()
    process(args.source.resolve(), args.output.resolve(), args.framework)
