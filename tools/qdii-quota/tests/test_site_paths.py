#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""页面资源路径回归检查。

短链 /qdii 通过重写到 /tools/qdii-quota/index.html 提供页面，
此时页面内任何相对路径都会被浏览器解析到站点根（/style.css 等 404）。
所以页面资源引用、数据读取都必须基于 /tools/qdii-quota/ 绝对路径或脚本自身位置。
"""
import re
import unittest
from pathlib import Path

BASE = Path(__file__).resolve().parents[1]


class SitePathTests(unittest.TestCase):
    def setUp(self):
        self.html = (BASE / "index.html").read_text(encoding="utf-8")
        self.js = (BASE / "app.js").read_text(encoding="utf-8")

    def test_no_relative_asset_or_data_links_in_html(self):
        refs = re.findall(r'(?:src|href)="([^"]+)"', self.html)
        for ref in refs:
            if ref.startswith(("http://", "https://", "#", "/")):
                continue
            self.fail(f"index.html 含有相对路径引用 {ref!r}，短链 /qdii 下会 404")
        self.assertIn('href="/tools/qdii-quota/style.css"', self.html)
        self.assertIn('src="/tools/qdii-quota/app.js"', self.html)
        for name in ("latest.json", "events.json", "history.json"):
            self.assertIn(f'href="/tools/qdii-quota/data/{name}"', self.html)

    def test_referenced_local_files_exist(self):
        refs = re.findall(r'(?:src|href)="(/[^"]+)"', self.html)
        for ref in refs:
            if not ref.startswith("/tools/qdii-quota/"):
                continue
            target = BASE / ref[len("/tools/qdii-quota/"):]
            self.assertTrue(target.exists(), f"引用文件不存在：{ref}")

    def test_js_fetches_data_from_absolute_script_base(self):
        self.assertIn("document.currentScript", self.js)
        self.assertIn("${DATA_BASE}latest.json", self.js)
        self.assertIn("${DATA_BASE}history.json", self.js)
        self.assertNotIn("fetch('./data/", self.js)
        self.assertNotIn("`./data/", self.js)


if __name__ == "__main__":
    unittest.main()
