#!/usr/bin/env python3
"""Build prebuilt release archives without host metadata."""
import gzip
import hashlib
import io
import json
from pathlib import Path
import tarfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
CONFIG = json.loads((ROOT / "release.json").read_text())
DIST = ROOT / "dist"

def zip_payload(path: Path, files: dict[str, bytes], prefix: str) -> None:
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name, data in sorted(files.items()):
            info = zipfile.ZipInfo(prefix + "/" + name, (1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = (0o100644 << 16)
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, data)

def main() -> None:
    DIST.mkdir(exist_ok=True)
    name, version = CONFIG.get("artifact", CONFIG["name"]), CONFIG["version"]
    metadata = json.loads((ROOT / "package.json").read_text())
    if metadata["version"] != version:
        raise SystemExit("Package and release versions disagree")
    payload = {p: (ROOT / p).read_bytes() for p in ("install.py", "release.json", "README.md", "LICENSE", "DEPENDENCIES.md", "RELEASING.md")}
    for path in sorted((ROOT / "docs").rglob("*")):
        if path.is_file():
            payload[path.relative_to(ROOT).as_posix()] = path.read_bytes()
    for p in ("fleet", "ui.js", "package.json"):
        payload[p] = (ROOT / p).read_bytes()
    with (DIST / f"{name}-{version}.tgz").open("wb") as output:
        with gzip.GzipFile(fileobj=output, mode="wb", filename="", mtime=0) as stream:
            with tarfile.open(fileobj=stream, mode="w", format=tarfile.USTAR_FORMAT) as archive:
                for filename in CONFIG["npm_files"]:
                    path = ROOT / filename
                    paths = sorted(path.rglob("*")) if path.is_dir() else [path]
                    for item in paths:
                        if not item.is_file():
                            continue
                        data = item.read_bytes()
                        info = tarfile.TarInfo("package/" + item.relative_to(ROOT).as_posix())
                        info.size = len(data)
                        info.mode = 0o755 if item.name == "fleet" else 0o644
                        info.mtime = 0
                        info.uid = info.gid = 0
                        info.uname = info.gname = ""
                        archive.addfile(info, io.BytesIO(data))
    zip_payload(DIST / f"{name}-{version}.zip", payload, f"{name}-{version}")
    artifacts = sorted(p for p in DIST.iterdir() if p.suffix in {".zip", ".whl", ".tgz"})
    (DIST / "SHA256SUMS").write_text("".join(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}\n" for p in artifacts))
    print("Built release assets; nothing was published.")

if __name__ == "__main__":
    main()
