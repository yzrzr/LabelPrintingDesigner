#!/usr/bin/env python3
"""Build the default-font subset of Source Han Sans CN (Regular and Bold).

Coverage is GB2312-80 (6763 hanzi + 682 symbols), ASCII, the punctuation
ranges below, characters already used in the repository, and the extra
characters listed in fonts/extra-characters.txt. Glyphs missing from the
upstream font are skipped.

The subset is a modified font. SIL OFL 1.1 reserves the font name "Source",
so every name that identifies the font is rewritten to "LabelKit Hei GB2312".
The copyright and trademark strings that state the reservation are kept,
as are name IDs 13 and 14 (the OFL statement and URL) and name ID 5 (the
upstream version record). Glyph outlines and horizontal advances of kept
characters are checked against the upstream files and must match exactly.

CFF hints are dropped. The Go rasterizer loads unhinted outlines
(golang.org/x/image/font/sfnt.LoadGlyph does not apply hints) and measures
advances with HintingNone. The designer reads opentype.js path commands;
hintmask only skips mask bytes and does not move the outline.

Reproducible bytes need fontTools 4.68.0. head.modified is left as it is in
the upstream file (recalcTimestamp=False). The kept code points still include
a scan of the repository, so a later edit that introduces a new character
changes the subset on the next run. fonts/extra-characters.txt is the list
meant to be appended by hand.

Upstream files (Source Han Sans CN, version 2.005, the bytes previously
shipped in this repo):

  Regular  e2bc8a2e7f37474b774fff8db758681ece40bb6947a90d571bce9dd60671a8e4
  Bold     62383707c086a32f3afd5e293f34c7eff64c7fea31f579fdc6cbe34d920519a6

See fonts/README.md and fonts/extra-characters.txt.
"""

from __future__ import annotations

import argparse
import hashlib
import sys
from pathlib import Path

import fontTools
from fontTools.pens.recordingPen import RecordingPen
from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont

# Subset bytes were checked with this release. A different fontTools can
# change the file even when the glyph set is the same.
FONTTOOLS_VERSION = "4.68.0"
# Kept through subsetting and through the rename: version, OFL statement, OFL URL.
LICENSE_NAME_IDS = (5, 13, 14)

UPSTREAM_SHA256 = {
    "regular": "e2bc8a2e7f37474b774fff8db758681ece40bb6947a90d571bce9dd60671a8e4",
    "bold": "62383707c086a32f3afd5e293f34c7eff64c7fea31f579fdc6cbe34d920519a6",
}

FAMILY_EN = "LabelKit Hei GB2312"
FAMILY_ZH = "LabelKit 黑体 GB2312"
PS_FAMILY = "LabelKitHeiGB2312"

# Punctuation and symbols that show up on labels but are not all inside GB2312.
PUNCT_RANGES = [
    (0x00A0, 0x00BF),  # Latin-1 punctuation and symbols
    (0x2000, 0x206F),  # General Punctuation
    (0x20A0, 0x20CF),  # Currency Symbols
    (0x2190, 0x2199),  # arrows (the calibration label uses ←)
    (0x2E00, 0x2E7F),  # Supplemental Punctuation
    (0x3000, 0x303F),  # CJK Symbols and Punctuation
    (0xFE10, 0xFE1F),  # Vertical Forms
    (0xFE30, 0xFE4F),  # CJK Compatibility Forms
    (0xFF00, 0xFFEF),  # Halfwidth and Fullwidth Forms
]

SCAN_SUFFIXES = {".json", ".go", ".ts", ".vue", ".js", ".md"}
SKIP_DIRS = {".git", "node_modules", "dist", "fonts"}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def gb2312_codepoints() -> set[int]:
    """GB2312-80 (6763 hanzi + 682 symbols) plus ASCII."""
    cps: set[int] = set(range(0x20, 0x7F))
    for b1 in range(0xA1, 0xF8):
        for b2 in range(0xA1, 0xFF):
            try:
                s = bytes([b1, b2]).decode("gb2312")
            except UnicodeDecodeError:
                continue
            if len(s) == 1:
                cps.add(ord(s))
    return cps


def listed_codepoints(path: Path) -> set[int]:
    """Characters in the plain-text extra list. '#' starts a comment."""
    if not path.is_file():
        raise SystemExit(f"missing extra character list: {path}")
    cps: set[int] = set()
    for line in path.read_text(encoding="utf-8").splitlines():
        body = line.split("#", 1)[0].strip()
        for ch in body:
            if ch.isspace():
                continue
            cps.add(ord(ch))
    return cps


def punct_codepoints() -> set[int]:
    cps: set[int] = set()
    for lo, hi in PUNCT_RANGES:
        cps.update(range(lo, hi + 1))
    return cps


def repo_codepoints(root: Path) -> set[int]:
    cps: set[int] = set()
    for path in root.rglob("*"):
        if not path.is_file() or path.suffix.lower() not in SCAN_SUFFIXES:
            continue
        if any(part in SKIP_DIRS for part in path.parts):
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        cps.update(ord(ch) for ch in text if ord(ch) >= 0x80)
    return cps


def coverage(cmap: dict[int, str], repo: Path) -> tuple[set[int], list[str], list[str]]:
    base = gb2312_codepoints() | punct_codepoints()
    present = set(cmap)
    from_repo = sorted((repo_codepoints(repo) & present) - base)
    listed = listed_codepoints(repo / "fonts" / "extra-characters.txt")
    skipped = sorted(cp for cp in listed if cp not in present)
    requested = (base & present) | set(from_repo) | (listed & present)
    notes = [f"U+{cp:04X} {chr(cp)}" for cp in from_repo]
    skipped_notes = [f"U+{cp:04X} {chr(cp)}" for cp in skipped]
    return requested, notes, skipped_notes


def subset_options() -> Options:
    opt = Options()
    # Keep the cmap glyphs only. The renderer does not apply GSUB/GPOS.
    opt.layout_features = []
    opt.layout_closure = False
    opt.bidi_closure = False
    opt.desubroutinize = False
    # Neither rasterizer applies CFF hints. Dropping them keeps the outline.
    opt.hinting = False
    opt.notdef_glyph = True
    opt.notdef_outline = True
    opt.recalc_bounds = False
    opt.recalc_timestamp = False
    opt.name_IDs = [0, 1, 2, 3, 4, 5, 6, 7, 13, 14]
    opt.name_languages = [0x0409, 0x0804]
    opt.drop_tables = opt.drop_tables + ["GSUB", "GPOS", "GDEF", "BASE", "VORG", "vhea", "vmtx"]
    return opt


def rewrite_names(font: TTFont, weight: str) -> None:
    ps = f"{PS_FAMILY}-{weight}"
    full_en = f"{FAMILY_EN} {weight}"
    full_zh = f"{FAMILY_ZH} {weight}"
    name = font["name"]
    kept = [rec for rec in name.names if rec.nameID in (0, 7, *LICENSE_NAME_IDS)]
    name.names = kept
    name.setName(FAMILY_EN, 1, 3, 1, 0x409)
    name.setName(weight, 2, 3, 1, 0x409)
    name.setName(f"1.000;LKIT;{ps}", 3, 3, 1, 0x409)
    name.setName(full_en, 4, 3, 1, 0x409)
    name.setName(ps, 6, 3, 1, 0x409)
    name.setName(FAMILY_ZH, 1, 3, 1, 0x804)
    name.setName(weight, 2, 3, 1, 0x804)
    name.setName(full_zh, 4, 3, 1, 0x804)

    cff = font["CFF "].cff
    cff.fontNames[0] = ps
    top = cff.topDictIndex[0]
    top.FamilyName = FAMILY_EN
    top.FullName = full_en
    top.Weight = weight
    prefix = "SourceHanSansCN-Regular" if weight == "Regular" else "SourceHanSansCN-Bold"
    for fd in top.FDArray:
        fd.FontName = (fd.FontName or "").replace(prefix, ps)


def assert_no_reserved_name(font: TTFont, path: Path) -> None:
    for rec in font["name"].names:
        if rec.nameID in (0, 7, 13, 14):
            continue
        text = rec.toUnicode()
        if "Source" in text:
            raise SystemExit(f"{path}: name {rec.nameID} still contains Source: {text}")
    raw = path.read_bytes()
    if b"SourceHan" in raw or b"Source Han" in raw:
        raise SystemExit(f"{path}: font bytes still contain the original font name")


def glyph_path(glyphset, name: str):
    pen = RecordingPen()
    glyphset[name].draw(pen)
    return pen.value


def same_path(a, b) -> bool:
    if a == b:
        return True
    if type(a) is not type(b):
        if isinstance(a, float) and isinstance(b, int):
            return a == b
        if isinstance(b, float) and isinstance(a, int):
            return a == b
        return False
    if isinstance(a, (list, tuple)):
        return len(a) == len(b) and all(same_path(x, y) for x, y in zip(a, b))
    return False


def verify(src: Path, out: Path, requested: set[int]) -> None:
    orig = TTFont(src, lazy=False)
    sub = TTFont(out, lazy=False)
    try:
        oh = orig["hhea"]
        sh = sub["hhea"]
        if (orig["head"].unitsPerEm, oh.ascent, oh.descent, oh.lineGap) != (
            sub["head"].unitsPerEm,
            sh.ascent,
            sh.descent,
            sh.lineGap,
        ):
            raise SystemExit(f"{out.name}: font-wide metrics changed")
        ocmap = orig.getBestCmap()
        scmap = sub.getBestCmap()
        missing = sorted(cp for cp in requested if cp in ocmap and cp not in scmap)
        if missing:
            raise SystemExit(f"{out.name}: dropped {len(missing)} requested characters, first U+{missing[0]:04X}")
        oset = orig.getGlyphSet()
        sset = sub.getGlyphSet()
        ohmtx = orig["hmtx"]
        shmtx = sub["hmtx"]
        bad = 0
        sample = ""
        for cp in sorted(requested):
            og = ocmap.get(cp)
            if og is None:
                continue
            sg = scmap[cp]
            if ohmtx[og][0] != shmtx[sg][0]:
                bad += 1
                if not sample:
                    sample = f"U+{cp:04X} advance {ohmtx[og][0]} -> {shmtx[sg][0]}"
                continue
            if not same_path(glyph_path(oset, og), glyph_path(sset, sg)):
                bad += 1
                if not sample:
                    sample = f"U+{cp:04X} outline differs"
        if bad:
            raise SystemExit(f"{out.name}: {bad} glyphs differ from upstream ({sample})")
        print(f"  verified {len(scmap)} cmap entries, metrics unchanged")
    finally:
        orig.close()
        sub.close()


def license_records(font: TTFont) -> dict[tuple[int, int, int, int], str]:
    out: dict[tuple[int, int, int, int], str] = {}
    for rec in font["name"].names:
        if rec.nameID in LICENSE_NAME_IDS:
            out[(rec.nameID, rec.platformID, rec.platEncID, rec.langID)] = rec.toUnicode()
    return out


def assert_license_kept(src: TTFont, out: TTFont, path: Path) -> None:
    before = license_records(src)
    after = license_records(out)
    if not any(name_id == 13 for name_id, _, _, _ in before) or not any(name_id == 14 for name_id, _, _, _ in before):
        raise SystemExit(f"{path}: upstream font has no OFL name ID 13/14 to keep")
    if before != after:
        raise SystemExit(f"{path}: name IDs {LICENSE_NAME_IDS} changed:\n  upstream {before}\n  subset   {after}")


def build_one(src: Path, dest: Path, weight: str, requested: set[int]) -> None:
    print(f"subset {src.name} -> {dest.name}")
    font = TTFont(src, lazy=False, recalcTimestamp=False)
    try:
        original_license = license_records(font)
        subsetter = Subsetter(options=subset_options())
        subsetter.populate(unicodes=requested)
        subsetter.subset(font)
        rewrite_names(font, weight)
        # Subsetter.subset does not replace the font, but save() rewrites
        # head.modified unless this flag stays off. Pin it again in case a
        # future fontTools resets the constructor flag during subsetting.
        font.recalcTimestamp = False
        if license_records(font) != original_license:
            raise SystemExit(f"{dest.name}: name IDs {LICENSE_NAME_IDS} were dropped before save")
        dest.parent.mkdir(parents=True, exist_ok=True)
        font.save(dest)
    finally:
        font.close()
    saved = TTFont(dest, recalcTimestamp=False)
    try:
        assert_no_reserved_name(saved, dest)
        with TTFont(src, lazy=False, recalcTimestamp=False) as upstream:
            assert_license_kept(upstream, saved, dest)
    finally:
        saved.close()
    verify(src, dest, requested)
    digest = sha256_file(dest)
    print(f"  {dest.name} {dest.stat().st_size} bytes sha256 {digest}")


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--regular", type=Path, required=True)
    p.add_argument("--bold", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--repo", type=Path, default=Path("."))
    p.add_argument("--allow-different-upstream", action="store_true")
    args = p.parse_args()
    if fontTools.__version__ != FONTTOOLS_VERSION:
        print(
            f"fontTools {fontTools.__version__} != {FONTTOOLS_VERSION}; "
            "subset bytes are only reproducible on that version",
            file=sys.stderr,
        )
        return 1
    for key, path in ("regular", args.regular), ("bold", args.bold):
        digest = sha256_file(path)
        expect = UPSTREAM_SHA256[key]
        if digest != expect and not args.allow_different_upstream:
            print(f"{path} sha256 {digest} != upstream {expect}", file=sys.stderr)
            return 1
        print(f"upstream {key} {digest}")
    probe = TTFont(args.regular, lazy=True)
    try:
        requested, extras, skipped = coverage(probe.getBestCmap() or {}, args.repo)
    finally:
        probe.close()
    base = gb2312_codepoints()
    print(f"gb2312+ascii {len(base)} codepoints; keeping {len(requested)} that exist in the font")
    if extras:
        print("extra repository characters:", ", ".join(extras))
    else:
        print("no repository characters outside GB2312 + ASCII + punctuation + the extra list")
    if skipped:
        print("skipped, not in the upstream font:", ", ".join(skipped))
    else:
        print("every character in fonts/extra-characters.txt exists in the upstream font")
    build_one(args.regular, args.out / "LabelKitHeiGB2312-Regular.otf", "Regular", requested)
    build_one(args.bold, args.out / "LabelKitHeiGB2312-Bold.otf", "Bold", requested)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
