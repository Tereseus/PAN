"""Build the private kit: everything a friend needs, in one zip they extract and double click.

    python installer/windows/build-kit.py --bundle <folder with release.json and the zip>
        --models <folder with PAN's own .gguf files> --apk <app-release.apk> --out <folder>

    PAN Kit.zip
      PAN Kit/PAN Setup.cmd     double click this
      PAN Kit/files/            release.json, the bundle, pan-setup.ps1, PAN's own models
    PAN.apk                     opened on the phone, by its own link

Nothing is uploaded: where the kit goes, and to whom, is the owner's choice.
"""
import argparse, json, os, shutil, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
CMD = r"""@echo off
title PAN Setup
if not exist "%~dp0files\release.json" (
  echo.
  echo   Please extract the whole zip first: right click it, then Extract All.
  echo   Then open the new folder and double click PAN Setup again.
  echo.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0files\pan-setup.ps1" -Source "%~dp0files" -Voice -OwnModels "%~dp0files" %*
echo.
pause
"""


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    for a in ("--bundle", "--models", "--apk", "--out"):
        ap.add_argument(a, required=True)
    args = ap.parse_args()
    with open(os.path.join(args.bundle, "release.json"), encoding="utf-8") as f:
        release = json.load(f)
    models = sorted(n for n in os.listdir(args.models) if n.endswith(".gguf"))
    if not models:
        raise SystemExit("no .gguf files in " + args.models)
    os.makedirs(args.out, exist_ok=True)
    out = os.path.join(args.out, "PAN Kit.zip")
    put = [(os.path.join(args.bundle, "release.json"), "files/release.json"),
           (os.path.join(args.bundle, release["file"]), "files/" + release["file"]),
           (os.path.join(HERE, "pan-setup.ps1"), "files/pan-setup.ps1"),
           (os.path.join(HERE, "phone-over-cable.ps1"), "files/phone-over-cable.ps1")]
    put += [(os.path.join(args.models, n), "files/" + n) for n in models]
    with zipfile.ZipFile(out, "w", zipfile.ZIP_STORED, allowZip64=True) as z:
        z.writestr("PAN Kit/PAN Setup.cmd", CMD.replace("\n", "\r\n"))
        for src, name in put:
            z.write(src, "PAN Kit/" + name)
            print(" ", name)
    shutil.copy2(args.apk, os.path.join(args.out, "PAN.apk"))
    print(f"{out}  {os.path.getsize(out) / 1e9:.1f} GB, PAN {release['version']}")


if __name__ == "__main__":
    main()
