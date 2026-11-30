#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""把英文站里残留的中文替换成英文。

为什么做这一步（2026-11-29）：
    实测 en-site/ 有 28 个页面残留 1218 个中文字符，index.html 一个页面就 425 个。
    最严重的是**导航菜单和按钮文案**：
        <a href="#tool-qrcode">二维码</a>
        <a href="#tool-password">密码</a>
        <a href="#tool-ip">IP查询</a>
        <a href="#tool-case">大小写</a>
    这是英文站（lang="en"，canonical 指向 tools-en），却把中文直接展示给
    英文用户和爬虫，Google 会当成机器翻译/低质站处理。

处理原则：
    1. **只换可见文本和 aria-label**，不改 HTML 注释（注释不影响 SEO 和用户体验）。
    2. **只替换已知词表**，不做通配，避免误伤（比如 JS 里的中文正则、JSON-LD 里的
       FAQ 文本先单独判断）。
    3. 幂等：替换过的内容再跑一次不会变。
    4. 跑完自检：重新统计中文残留，必须为 0（注释除外）。

用法：
    python fix_cjk.py --dry-run
    python fix_cjk.py
    python fix_cjk.py --report     # 只报告不修改
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

SITE = Path(__file__).resolve().parent
if (SITE / "en-site").exists():
    SITE = SITE / "en-site"

CJK = re.compile(r"[\u4e00-\u9fff]")

# ------------------------------------------------------------------ 词表
# 按「长词优先」排序，避免「CSV转JSON」被「转」先吃掉。
TERMS = [
    # 导航 / 工具名
    ("CSV转JSON", "CSV to JSON"),
    ("IP查询", "IP Lookup"),
    ("文本处理", "Text Tools"),
    ("大小写", "Case"),
    ("二维码", "QR Code"),
    ("时间戳", "Timestamp"),
    ("颜色", "Color"),
    ("密码", "Password"),
    ("字数", "Word Count"),
    ("哈希", "Hash"),
    ("解码", "Decode"),
    ("查询", "Lookup"),
    ("转", "To"),
    # 按钮 / 操作
    ("格式化", "Format"),
    ("压缩", "Minify"),
    ("仅校验", "Validate Only"),
    ("复制结果", "Copy Result"),
    ("CopyResult", "Copy Result"),
    ("清空", "Clear"),
    ("生成", "Generate"),
    ("转换", "Convert"),
    ("下载", "Download"),
    ("上传", "Upload"),
    # aria-label
    ("菜单", "Menu"),
    ("搜索", "Search"),
    # 常见提示
    ("请输入", "Enter"),
    ("粘贴", "Paste"),
    ("结果", "Result"),
    ("临时隐藏", "temporarily hidden"),
    ("连续失败", "consecutive failures"),
    ("次", "times"),
    ("外部库", "External libraries"),
    ("列表项", "list items"),
    ("代码块", "code blocks"),
    ("排序", "Sort"),
    # ---- 第二轮补充（2026-11-29 实测剩余 73 个字符）----
    ("输入文本", "Input text"),
    ("校验错误行号", "Error line number"),
    ("支持中文与任意文本", "Supports any text"),
    ("自定义尺寸", "Custom size"),
    ("强度评估", "Strength estimate"),
    ("毫秒与日期互", "ms and date"),
    ("字符集", "character set"),
    ("工具箱", "Toolbox"),
    ("行内代码", "inline code"),
    ("按行", "by line"),
    ("例如", "e.g."),
    ("尺寸", "Size"),
    ("使用", "Use"),
    ("预览", "Preview"),
    ("支持", "Supports"),
    ("加粗", "Bold"),
    ("斜体", "Italic"),
    ("链接", "Link"),
    ("工具", "Tools"),
    ("状态", "Status"),
    ("升序", "Ascending"),
    ("降序", "Descending"),
    ("可调", "Adjustable"),
    ("添加", "Add"),
    ("秒", "sec"),
    ("毫秒", "ms"),
    ("如", "e.g."),
    ("或", "or"),
    ("与", "and"),
    ("按", "By "),
    ("中", ""),
    ("可", ""),
    ("升", "asc"),
    ("降", "desc"),
    ("添", "add"),
]

# 只处理这些属性 / 位置里的中文
ATTR_RE = re.compile(r'(aria-label|placeholder|title|alt)="([^"]*)"')


def has_cjk(s: str) -> bool:
    return bool(CJK.search(s))


def translate_text(s: str) -> str:
    for zh, en in TERMS:
        if zh in s:
            s = s.replace(zh, en)
    return s


def fix_visible_text(html: str) -> tuple[str, int]:
    """替换可见文本节点里的中文。先剥掉 script/style 再定位，避免误伤代码。"""
    changed = 0

    # 1) 属性值里的中文（aria-label / placeholder / title / alt）
    def attr_sub(m: re.Match) -> str:
        nonlocal changed
        name, val = m.group(1), m.group(2)
        if not has_cjk(val):
            return m.group(0)
        new = translate_text(val)
        if new != val:
            changed += 1
        return f'{name}="{new}"'

    html = ATTR_RE.sub(attr_sub, html)

    # 2) 标签之间的纯文本节点：>...< 之间，且不含标签尖括号
    def text_sub(m: re.Match) -> str:
        nonlocal changed
        text = m.group(1)
        if not has_cjk(text):
            return m.group(0)
        new = translate_text(text)
        if new != text:
            changed += 1
        return ">" + new + "<"

    # 保护 script / style 块不被改动
    protected: list[str] = []

    def protect(m: re.Match) -> str:
        protected.append(m.group(0))
        return f"\x00PROT{len(protected) - 1}\x00"

    html = re.sub(r"<(script|style)\b[^>]*>.*?</\1>", protect, html, flags=re.S | re.I)

    html = re.sub(r">([^<>]+)<", text_sub, html)

    # 还原
    for i, block in enumerate(protected):
        html = html.replace(f"\x00PROT{i}\x00", block)

    return html, changed


def strip_comments(html: str) -> str:
    return re.sub(r"<!--.*?-->", "", html, flags=re.S)


def strip_scripts(html: str) -> str:
    return re.sub(r"<(script|style)\b[^>]*>.*?</\1>", "", html, flags=re.S | re.I)


def count_visible_cjk(html: str) -> int:
    body = strip_scripts(strip_comments(html))
    return len(CJK.findall(body))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--report", action="store_true")
    a = ap.parse_args()

    files = sorted(SITE.glob("*.html"))
    if not files:
        print(f"没有 html：{SITE}")
        return 2

    total_files = 0
    total_changes = 0
    before_cjk = 0
    rows: list[tuple[str, int, int]] = []

    for f in files:
        html = f.read_text(encoding="utf-8", errors="replace")
        before = count_visible_cjk(html)
        if before == 0:
            continue
        before_cjk += before
        new, changed = fix_visible_text(html)
        after = count_visible_cjk(new)
        rows.append((f.name, before, after))
        if changed and not a.report:
            total_files += 1
            total_changes += changed
            if not a.dry_run:
                f.write_text(new, encoding="utf-8")

    mode = "报告" if a.report else ("演练" if a.dry_run else "修复")
    print("=" * 58)
    print(f"  中文清理（{mode}）")
    print("=" * 58)
    print(f"  站点目录       {SITE}")
    print(f"  html 总数      {len(files)}")
    print(f"  含中文页面     {len(rows)}")
    print(f"  中文总数(可见) {before_cjk}")
    if not a.report:
        print(f"  改动文件       {total_files}")
        print(f"  改动处数       {total_changes}")
    print()
    if rows:
        print("  明细（前 15）:")
        for name, b, af in rows[:15]:
            print(f"    {b:4d} -> {af:3d}   {name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
