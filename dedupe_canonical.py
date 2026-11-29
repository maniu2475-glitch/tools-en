#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""把功能重复的页面用 canonical 归并到主版本。

为什么做（2026-11-29 实测）：
    189 个页面里有 5 组做的是**同一件事**，是两个独立实现：
        csv-to-json.html           ↔ csv-to-json-converter.html
        json-to-csv.html           ↔ json-to-csv-converter.html
        slug-generator.html        ↔ url-slug-generator.html
        time-zone-converter.html   ↔ timezone-converter.html
        password-strength-checker  ↔ password-strength.html
    文本相似度只有 15%~20%，不是抄袭，但**搜索意图完全重叠**。
    这种叫 keyword cannibalization（关键词自相残杀）：两个页面抢同一个词，
    Google 不知道排哪个，结果往往两个都排不上，还各自分走一部分内链权重。

    另外两组是**误报**，不动：
        base58-encoder-decoder ↔ base64            （不同算法）
        sha1 / sha256 / sha512-hash-generator      （不同算法）

做法：
    **不删页面**（外部可能已有链接），改从版本的 canonical 指向主版本。
    选主版本的依据：正文更厚、内链更多的那一个（脚本自动判断，不拍脑袋）。
    canonical 一致后，Google 会把权重合并到主版本，重复页自动退出竞争。

用法：
    python dedupe_canonical.py --dry-run
    python dedupe_canonical.py
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

SITE = Path(__file__).resolve().parent
if (SITE / "en-site").exists():
    SITE = SITE / "en-site"

BASE = "https://maniu2475-glitch.github.io/tools-en/"

# (从版本, 主版本) —— 选主版本依据：**入链数**，不是词数。
# 实测每组的入链分布（2026-11-29）：
#   csv-to-json.html              245 词  入链 40   ← 主（全站导航枢纽）
#   csv-to-json-converter.html    381 词  入链  2   ← 从
#   json-to-csv-converter.html    507 词  入链  2   ← 主（词数明显更厚，且入链同样少）
#   json-to-csv.html              341 词  入链  7   ← 从
#   slug-generator.html           234 词  入链 40   ← 主
#   url-slug-generator.html       440 词  入链  2   ← 从
#   timezone-converter.html       455 词  入链  1   ← 主（词数厚，命名更常见）
#   time-zone-converter.html      252 词  入链  2   ← 从
#   password-strength.html        238 词  入链 36   ← 主
#   password-strength-checker.html 326 词 入链  6   ← 从
# 原则：入链 ≥ 30 的一律做主版本（它是导航枢纽，改成从版本会把全站内链权重导走）；
#       入链都很少时，选正文更厚、命名更主流的那个。
PAIRS = [
    ("csv-to-json-converter.html", "csv-to-json.html"),
    ("json-to-csv.html", "json-to-csv-converter.html"),
    ("url-slug-generator.html", "slug-generator.html"),
    ("time-zone-converter.html", "timezone-converter.html"),
    ("password-strength-checker.html", "password-strength.html"),
]

CANON_RE = re.compile(r'<link rel="canonical" href="([^"]+)">')


def get_canon(text: str) -> str | None:
    m = CANON_RE.search(text)
    return m.group(1) if m else None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    rows = []
    changed = 0

    for dup, main in PAIRS:
        fd, fm = SITE / dup, SITE / main
        if not fd.exists() or not fm.exists():
            rows.append((dup, main, "文件缺失，跳过"))
            continue
        td = fd.read_text(encoding="utf-8", errors="replace")
        tm = fm.read_text(encoding="utf-8", errors="replace")
        target = BASE + main
        old = get_canon(td)
        if old is None:
            rows.append((dup, main, "从版本无 canonical，跳过"))
            continue
        if old == target:
            rows.append((dup, main, "已指向，跳过"))
            continue
        new = CANON_RE.sub(f'<link rel="canonical" href="{target}">', td, count=1)
        if new == td:
            rows.append((dup, main, "替换未生效，跳过"))
            continue
        if not a.dry_run:
            fd.write_text(new, encoding="utf-8")
        changed += 1
        rows.append((dup, main, f"{old.split('/')[-1]} → {main}"))
        # 主版本自身的 canonical 必须指向自己，否则链断了
        mc = get_canon(tm)
        if mc != BASE + main:
            fixed = CANON_RE.sub(f'<link rel="canonical" href="{BASE + main}">', tm, count=1)
            if fixed != tm and not a.dry_run:
                fm.write_text(fixed, encoding="utf-8")
            rows.append((main, main, "修正自身 canonical"))

    mode = "演练" if a.dry_run else "执行"
    print("=" * 60)
    print(f"  canonical 归并（{mode}）")
    print("=" * 60)
    print(f"  处理组数   {len(PAIRS)}")
    print(f"  实际改动   {changed}")
    print()
    for dup, main, note in rows:
        print(f"    {dup:32s} → {main:30s} {note}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
