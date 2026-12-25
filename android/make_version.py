#!/usr/bin/env python3
"""Build the public content manifest for the native Storage 8763 updater.

The HTML remains the source of truth for display version and content code.
Example (from the repository root):
    python3 android/make_version.py strg_v6.html
Future content release:
    python3 android/make_version.py strg_v7.html --min-shell-code 1
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile

ROOT = Path(__file__).resolve().parents[1]
MARKER = "<!-- STORAGE8763-CONTENT-V1 -->"
HOST = "luckyb0ne.github.io"
PREFIX = "/storage8763/"
MAX_BYTES = 8 * 1024 * 1024


def config_int(name: str) -> int:
    text = (ROOT / "android/app/src/main/java/ru/luckyb0ne/storage8763/GameConfig.java").read_text(encoding="utf-8")
    match = re.search(r"\b" + re.escape(name) + r"\s*=\s*(\d+)\s*;", text)
    if not match:
        raise ValueError(f"Cannot read {name} from GameConfig.java")
    return int(match.group(1))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("html", type=Path, help="self-contained game HTML, for example strg_v6.html")
    parser.add_argument("--output", type=Path, default=ROOT / "version.json")
    parser.add_argument("--min-shell-code", type=int, default=None)
    parser.add_argument("--notes", default="Внутреннее обновление игры. APK заменять не нужно; настройки и полигоны сохранятся.")
    args = parser.parse_args()

    html_path = args.html if args.html.is_absolute() else ROOT / args.html
    data = html_path.read_bytes()
    if not 1024 <= len(data) <= MAX_BYTES:
        raise ValueError(f"HTML size {len(data)} is outside 1024..{MAX_BYTES} bytes")
    text = data.decode("utf-8", errors="strict")
    if MARKER not in text:
        raise ValueError(f"Missing content format marker: {MARKER}")
    for token in ("StorageAndroid", "handleBackAction", "getContentInfo", "checkForUpdates"):
        if token not in text:
            raise ValueError(f"HTML does not contain required Android bridge token: {token}")

    match = re.search(r"const\s+GAME_VERSION\s*=\s*['\"]([0-9]+\.[0-9]+)['\"]\s*,\s*GAME_CONTENT_CODE\s*=\s*(\d+)\s*;", text)
    if not match:
        raise ValueError("Cannot read GAME_VERSION/GAME_CONTENT_CODE from HTML")
    version, code_text = match.groups()
    code = int(code_text)
    if not 1 <= code <= 1_000_000:
        raise ValueError("contentCode is outside 1..1000000")
    file_match = re.fullmatch(r"strg_v([0-9]+)\.html", html_path.name)
    if not file_match or int(file_match.group(1)) != code:
        raise ValueError("HTML filename strg_vN.html must match GAME_CONTENT_CODE")
    if len(version) > 20:
        raise ValueError("version is too long")

    min_shell = config_int("SHELL_CODE") if args.min_shell_code is None else args.min_shell_code
    if not 1 <= min_shell <= 1_000_000:
        raise ValueError("minShellCode is outside 1..1000000")
    url = f"https://{HOST}{PREFIX}{html_path.name}"
    manifest = {
        "contentCode": code,
        "minShellCode": min_shell,
        "version": version,
        "url": url,
        "sha256": hashlib.sha256(data).hexdigest(),
        "bytes": len(data),
        "notes": args.notes,
    }
    # Keep the manifest small and make accidental control characters visible
    # as JSON escapes rather than allowing them into native dialogs.
    if any(ord(char) < 32 and char not in "\n\r\t" for char in manifest["notes"]):
        raise ValueError("notes contains unsupported control characters")
    manifest["notes"] = manifest["notes"].strip()[:500]
    output = args.output if args.output.is_absolute() else ROOT / args.output
    output.parent.mkdir(parents=True, exist_ok=True)
    encoded = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    if len(encoded) > 64 * 1024:
        raise ValueError("manifest exceeds 64 KiB")
    fd, temporary = tempfile.mkstemp(prefix=".version-", suffix=".tmp", dir=output.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, output)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    print(f"Wrote {output}")


if __name__ == "__main__":
    main()
