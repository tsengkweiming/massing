"""Print fields, encoding guess, record count and extent of SHP files inside zips.

    uv run python -I scripts/tw/inspect_shp.py <zip> [...]

Zip member names in Taipei downloads are Big5 (cp950) without the UTF-8 flag;
DBF text may be cp950 or UTF-8. Both are tried.
"""

from __future__ import annotations

import io
import sys
import zipfile

import shapefile  # pyshp


def open_zip(path: str) -> zipfile.ZipFile:
    """Taipei zips store Big5 names without the UTF-8 flag; Python 3.11+ can decode them as cp950."""
    return zipfile.ZipFile(path, metadata_encoding="cp950")


def member_name(info: zipfile.ZipInfo) -> str:
    return info.filename


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    for path in sys.argv[1:]:
        with open_zip(path) as z:
            infos = {member_name(i): i for i in z.infolist()}
            stems = sorted({n.rsplit(".", 1)[0] for n in infos if n.lower().endswith(".shp")})
            for stem in stems:
                def read(ext: str) -> io.BytesIO | None:
                    for n, i in infos.items():
                        if n.lower() == f"{stem}.{ext}".lower():
                            return io.BytesIO(z.read(i))
                    return None
                cpg = read("cpg")
                enc_hint = cpg.read().decode("ascii", "replace").strip() if cpg else None
                for enc in [e for e in (enc_hint, "utf-8", "cp950") if e]:
                    try:
                        r = shapefile.Reader(shp=read("shp"), shx=read("shx"), dbf=read("dbf"), encoding=enc)
                        recs = r.records()
                        break
                    except (UnicodeDecodeError, shapefile.ShapefileException):
                        continue
                prj = read("prj")
                print(f"== {path} :: {stem}  encoding={enc} (cpg={enc_hint})  shapes={len(r)} type={r.shapeTypeName} bbox={[round(v, 1) for v in r.bbox]}")
                print("   prj:", prj.read().decode("utf-8", "replace")[:120] if prj else None)
                print("   fields:", [f[0] for f in r.fields[1:]])
                for rec in recs[:3]:
                    print("   ", list(rec))


if __name__ == "__main__":
    main()
