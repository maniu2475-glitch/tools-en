#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""给缺失结构化数据的工具页补 WebApplication JSON-LD。

为什么做（2026-11-29）：
    实测 189 个页面里有 10 个缺 application/ld+json，其中 8 个是真实工具页：
        ascii-table / curl-to-code / html-table-generator / online-notepad
        prime-number-checker / screen-resolution-checker / text-to-speech
        user-agent-parser
    其余 179 个工具页都有 WebApplication + FAQPage 结构化数据。
    结构化数据影响 Google 对页面类型的识别，也影响富摘要展示；
    同站页面不一致本身就是质量信号。

    404.html 和 all-tools.html 不需要 WebApplication（不是工具页），跳过。

做法：
    1. 从每页已有的 <title> 和 meta description 生成 name/description，
       不自己编内容。
    2. 插在 </head> 前，格式与其它页一致（offers price 0）。
    3. 幂等：已有 ld+json 的跳过。
    4. 顺便修 image-to-pdf.html 里 `<img src="'+url+'">` 的缺 alt——那是
       JS 字符串拼接出来的，alt 也要拼进去。

用法：
    python add_jsonld.py --dry-run
    python add_jsonld.py
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

SITE = Path(__file__).resolve().parent
if (SITE / "en-site").exists():
    SITE = SITE / "en-site"

BASE = "https://maniu2475-glitch.github.io/tools-en/"

# 需要补的工具页（404 和 all-tools 不是工具页，不补）
TARGETS = [
    "ascii-table.html",
    "curl-to-code.html",
    "html-table-generator.html",
    "online-notepad.html",
    "prime-number-checker.html",
    "screen-resolution-checker.html",
    "text-to-speech.html",
    "user-agent-parser.html",
]


def clean(s: str) -> str:
    """把 HTML 实体和多余空白清掉，再做 JSON 转义。"""
    s = s.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
    s = s.replace("&quot;", '"').replace("&#39;", "'")
    s = re.sub(r"\s+", " ", s).strip()
    return s


def build_ld(name: str, desc: str, url: str) -> str:
    obj = {
        "@context": "https://schema.org",
        "@type": "WebApplication",
        "name": name,
        "url": url,
        "description": desc,
        "applicationCategory": "UtilityApplication",
        "operatingSystem": "Any",
        "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"},
        "browserRequirements": "Requires JavaScript",
    }
    return ('<script type="application/ld+json">'
            + json.dumps(obj, ensure_ascii=False)
            + "</script>")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    done = 0
    skipped = 0
    rows = []

    for name in TARGETS:
        f = SITE / name
        if not f.exists():
            rows.append((name, "文件不存在"))
            continue
        t = f.read_text(encoding="utf-8", errors="replace")
        if "application/ld+json" in t:
            skipped += 1
            continue
        tm = re.search(r"<title>([^<]*)</title>", t)
        dm = re.search(r'name="description" content="([^"]*)"', t)
        if not tm or not dm:
            rows.append((name, "缺 title 或 description，跳过"))
            continue
        title = clean(tm.group(1))
        desc = clean(dm.group(1))
        # name 用 title 去掉尾巴的 " - Free Online Tool" 之类
        app_name = re.sub(r"\s*[-|]\s*(Free Online Tool|Free Online Tools)\s*$", "", title)
        ld = build_ld(app_name, desc, BASE + name)
        idx = t.rfind("</head>")
        if idx == -1:
            rows.append((name, "无 </head>，跳过"))
            continue
        new = t[:idx] + ld + "\n" + t[idx:]
        if not a.dry_run:
            f.write_text(new, encoding="utf-8")
        done += 1
        rows.append((name, f"已补 name={app_name[:40]}"))

    # 顺手修 image-to-pdf 的 alt
    alt_fixed = False
    ip = SITE / "image-to-pdf.html"
    if ip.exists():
        t = ip.read_text(encoding="utf-8", errors="replace")
        if "<img src=\"'+url+'\">" in t:
            t2 = t.replace("<img src=\"'+url+'\">", "<img src=\"'+url+'\" alt=\"PDF page preview\">")
            if not a.dry_run:
                ip.write_text(t2, encoding="utf-8")
            alt_fixed = True

    mode = "演练" if a.dry_run else "执行"
    print("=" * 58)
    print(f"  补结构化数据（{mode}）")
    print("=" * 58)
    print(f"  目标页面   {len(TARGETS)}")
    print(f"  已补       {done}")
    print(f"  跳过       {skipped}")
    print(f"  alt 修复   {'是' if alt_fixed else '否'}")
    print()
    for n, s in rows:
        print(f"    {n:34s} {s}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
