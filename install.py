#!/usr/bin/env python3
"""Install a prebuilt release into a user-owned prefix; never builds source."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess

ROOT = Path(__file__).resolve().parent
PROJECT = json.loads((ROOT / "release.json").read_text())
def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prefix", type=Path, default=Path.home() / ".local")
    parser.add_argument("--force", action="store_true", help="replace an existing installation")
    args = parser.parse_args()
    prefix = args.prefix.expanduser().resolve()
    binary_dir = prefix / "bin"
    program_dir = prefix / "share" / PROJECT["name"] / PROJECT["version"]
    if program_dir.exists() and not args.force:
        raise RuntimeError(f"{program_dir} already exists; use --force to reinstall")
    for command in PROJECT["commands"]:
        launcher = binary_dir / (command + (".cmd" if os.name == "nt" else ""))
        if (launcher.exists() or launcher.is_symlink()) and not args.force:
            raise RuntimeError(f"Refusing to replace {launcher}; use --force after reviewing it")
    binary_dir.mkdir(parents=True, exist_ok=True)
    program_dir.mkdir(parents=True, exist_ok=True)
    node = shutil.which("node")
    if not node:
        raise RuntimeError("Node.js 20+ is required")
    major = int(subprocess.check_output([node, "-p", "process.versions.node.split('.')[0]"], text=True).strip())
    if major < 20:
        raise RuntimeError("Node.js 20+ is required")
    for filename in ("fleet", "ui.js", "package.json", "README.md", "LICENSE", "DEPENDENCIES.md", "RELEASING.md"):
        shutil.copyfile(ROOT / filename, program_dir / filename)
    if (ROOT / "docs").is_dir():
        shutil.copytree(ROOT / "docs", program_dir / "docs", dirs_exist_ok=True)
    (program_dir / "fleet").chmod(0o755)
    if os.name == "nt":
        (binary_dir / "fleet.cmd").write_text(f'@"{node}" "{program_dir / "fleet"}" %*\n')
    else:
        launcher = binary_dir / "fleet"
        if launcher.exists() or launcher.is_symlink():
            launcher.unlink()
        launcher.symlink_to(program_dir / "fleet")
    print(f'Installed {PROJECT["name"]} {PROJECT["version"]}. Add {binary_dir} to PATH.')
    print("User data and agent configuration were not imported.")

if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error))
