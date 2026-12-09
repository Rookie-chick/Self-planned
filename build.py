"""Build the local Windows x64 portable WordApp directory."""

import hashlib
import json
import os
from pathlib import Path
import struct
import urllib.request
import zipfile


ROOT = Path(os.path.abspath(__file__)).parent
ELECTRON = "45.6.1"
SHA256 = "e7677a96d51a3c6f4eb6b3d9fc68600f50720e31b9d9ce2f5afab1bbe091348d"
ZIP_NAME = f"electron-v{ELECTRON}-win32-x64.zip"
CACHE = ROOT / ".build"
TARGET = ROOT / "dist" / "WordApp"


def checksum(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def runtime_archive():
    CACHE.mkdir(exist_ok=True)
    archive = CACHE / ZIP_NAME
    if archive.exists() and checksum(archive) == SHA256:
        return archive
    url = f"https://github.com/electron/electron/releases/download/v{ELECTRON}/{ZIP_NAME}"
    pending = archive.with_suffix(".download")
    print(f"Downloading Electron {ELECTRON} for Windows x64", flush=True)
    with urllib.request.urlopen(url, timeout=90) as response, pending.open("wb") as stream:
        for chunk in iter(lambda: response.read(1024 * 1024), b""):
            stream.write(chunk)
    if checksum(pending) != SHA256:
        raise RuntimeError("Electron archive failed its pinned SHA-256 checksum")
    pending.replace(archive)
    return archive


def install_runtime():
    marker = TARGET / ".electron-version"
    if marker.exists() and marker.read_text().strip() == ELECTRON and (TARGET / "WordApp.exe").is_file():
        return
    TARGET.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(runtime_archive()) as release:
        release.extractall(TARGET)
    (TARGET / "electron.exe").replace(TARGET / "WordApp.exe")
    marker.write_text(ELECTRON + "\n", encoding="ascii")


def pack_app(files):
    tree = {"files": {}}
    offset = 0
    contents = []
    for path in files:
        *directories, filename = path.relative_to(ROOT).parts
        branch = tree["files"]
        for name in directories:
            branch = branch.setdefault(name, {"files": {}})["files"]
        data = path.read_bytes()
        entry = {"size": len(data), "offset": str(offset)}
        branch[filename] = entry
        offset += len(data)
        contents.append(data)

    header = json.dumps(tree, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    padding = b"\x00" * (-len(header) % 4)
    # ASAR stores the JSON as a Chromium Pickle string preceded by its Pickle size.
    archive = TARGET / "resources" / "app.asar"
    pending = archive.with_suffix(".pending")
    with pending.open("wb") as stream:
        padded_length = len(header) + len(padding)
        stream.write(struct.pack("<4I", 4, 8 + padded_length, 4 + padded_length, len(header)))
        stream.write(header)
        stream.write(padding)
        stream.writelines(contents)
    os.replace(pending, archive)


if __name__ == "__main__":
    install_runtime()
    pack_app([ROOT / "package.json", *sorted(path for path in (ROOT / "src").rglob("*") if path.is_file())])
    print(f"Built {TARGET / 'WordApp.exe'}")
