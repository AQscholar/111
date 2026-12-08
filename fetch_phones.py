"""
通过高德地图官方 Web 服务 API 获取企业/商户公开电话，只输出你们现有资料里没有的有效号码。

两种模式:
  1) 按行业搜索:  python fetch_phones.py -k 装修公司 -c 杭州 --exclude 已有客户.csv
  2) 按名单查找:  python fetch_phones.py --names 待查企业.csv -c 杭州 --exclude 已有客户.csv

准备:
    pip install requests
    export AMAP_KEY=你的高德Key        # Windows: set AMAP_KEY=你的高德Key
Key 申请: https://console.amap.com/dev/key/app  (服务平台选 "Web服务")

CSV 说明:
  --exclude  已有资料，任意列结构均可：自动提取所有单元格里的电话，
             以及表头含 "名称"/"公司"/"企业"/"客户" 的列作为已有企业名。
  --names    待查企业名单，取表头含 "名称"/"公司"/"企业" 的列，否则取第一列。
"""
import argparse
import csv
import difflib
import os
import re
import sys
import time

import requests

API = "https://restapi.amap.com/v3/place/text"
PAGE_SIZE = 25      # 高德单页上限
MAX_PAGES = 40      # 单个 关键词+城市 最多翻页数
INTERVAL = 0.35     # 请求间隔（秒），避免超出 QPS 限制
NAME_COLS = ("名称", "公司", "企业", "客户")
FIELDS = ["名称", "电话", "号码类型", "城市", "区县", "地址", "类别", "来源", "匹配度"]

# 中国大陆号码: 手机 / 400·800 / 固话(区号+7~8位)
MOBILE = re.compile(r"^1[3-9]\d{9}$")
SERVICE = re.compile(r"^(400|800)\d{7}$")
LANDLINE = re.compile(r"^0\d{2,3}\d{7,8}$")
PHONE_IN_TEXT = re.compile(r"(?:\+?86[- ]?)?(?:1[3-9]\d{9}|[48]00[- ]?\d{3}[- ]?\d{4}|0\d{2,3}[- ]?\d{7,8})")


# ---------- 号码处理 ----------
def normalize(raw):
    """去掉空格、横线、+86 和分机号，返回纯数字。"""
    s = re.split(r"[转#,，]|ext", raw, flags=re.I)[0]
    s = re.sub(r"\D", "", s)
    if s.startswith("86") and len(s) > 11:
        s = s[2:]
    return s


def classify(num):
    if MOBILE.match(num):
        return "手机"
    if SERVICE.match(num):
        return "400/800"
    if LANDLINE.match(num) and not re.match(r"^0\d{2,3}(\d)\1{6,}$", num):  # 排除 0571-00000000 之类
        return "固话"
    return None


def split_phones(tel):
    """把高德的 tel 字段（多个号码用 ; 分隔）拆成 [(号码, 类型)]，丢弃无效号码。"""
    out = []
    for part in re.split(r"[;；,，/]", tel or ""):
        num = normalize(part)
        kind = classify(num)
        if kind:
            out.append((num, kind))
    return out


# ---------- 企业名处理 ----------
SUFFIX = re.compile(r"(股份)?有限(责任)?公司|集团|分公司|门店|店$|[（(].*?[)）]")


def clean_name(name):
    return SUFFIX.sub("", re.sub(r"\s", "", name or ""))


def similarity(a, b):
    a, b = clean_name(a), clean_name(b)
    if not a or not b:
        return 0.0
    if a in b or b in a:
        return 1.0
    return difflib.SequenceMatcher(None, a, b).ratio()


# ---------- 读写 CSV ----------
def read_csv(path):
    for enc in ("utf-8-sig", "gbk"):
        try:
            with open(path, newline="", encoding=enc) as f:
                return list(csv.reader(f))
        except UnicodeDecodeError:
            continue
    sys.exit(f"无法读取 {path}，请另存为 UTF-8 或 GBK 编码的 CSV")


def name_columns(header):
    return [i for i, h in enumerate(header) if any(k in h for k in NAME_COLS)]


def load_existing(path):
    rows = read_csv(path)
    phones, names = set(), set()
    if not rows:
        return phones, names
    cols = name_columns(rows[0])
    for row in rows[1:]:
        for cell in row:
            for m in PHONE_IN_TEXT.findall(cell):
                phones.add(normalize(m))
        for i in cols:
            if i < len(row) and row[i].strip():
                names.add(clean_name(row[i]))
    return phones, names


def load_names(path):
    rows = read_csv(path)
    if not rows:
        return []
    cols = name_columns(rows[0])
    col, body = (cols[0], rows[1:]) if cols else (0, rows)
    return [r[col].strip() for r in body if col < len(r) and r[col].strip()]


# ---------- 高德 API ----------
def search(key, keyword, city, max_pages=MAX_PAGES):
    for page in range(1, max_pages + 1):
        params = {
            "key": key, "keywords": keyword, "offset": PAGE_SIZE,
            "page": page, "extensions": "all",
        }
        if city:
            params.update(city=city, citylimit="true")
        for attempt in range(3):
            try:
                data = requests.get(API, params=params, timeout=10).json()
                break
            except (requests.RequestException, ValueError) as e:
                print(f"  网络错误，重试 {attempt + 1}/3: {e}", file=sys.stderr)
                time.sleep(2)
        else:
            return

        if data.get("status") != "1":
            sys.exit(f"API 错误: {data.get('info')} ({data.get('infocode')})")

        pois = data.get("pois") or []
        if not pois:
            return
        yield from pois
        time.sleep(INTERVAL)


def text(v):
    return v if isinstance(v, str) else ""  # 高德空字段返回 []


def to_row(poi, source, score=""):
    return {
        "名称": poi.get("name", ""),
        "城市": text(poi.get("cityname")),
        "区县": text(poi.get("adname")),
        "地址": text(poi.get("address")),
        "类别": text(poi.get("type")),
        "来源": source,
        "匹配度": score,
    }


# ---------- 主流程 ----------
def main():
    ap = argparse.ArgumentParser(description="获取企业公开电话，只输出现有资料里没有的有效号码")
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("-k", "--keywords", nargs="+", help="按行业关键词搜索，可多个")
    mode.add_argument("--names", help="按企业名单查找（CSV）")
    ap.add_argument("-c", "--cities", nargs="+", default=[""], help="城市名或 adcode，可多个；名单模式可不填")
    ap.add_argument("--exclude", nargs="*", default=[], help="已有资料 CSV，可多个")
    ap.add_argument("--skip-known-company", action="store_true",
                    help="已有资料里出现过的企业整家跳过（默认只跳过已有号码，同一企业的新号码仍保留）")
    ap.add_argument("--min-score", type=float, default=0.6, help="名单模式下名称匹配度阈值，默认 0.6")
    ap.add_argument("-o", "--output", default="new_phones.csv")
    args = ap.parse_args()

    key = os.environ.get("AMAP_KEY")
    if not key:
        sys.exit("请先设置环境变量 AMAP_KEY")

    known_phones, known_names = set(), set()
    for path in args.exclude:
        p, n = load_existing(path)
        known_phones |= p
        known_names |= n
    print(f"已有资料: {len(known_phones)} 个号码, {len(known_names)} 个企业名")

    results, seen = [], set(known_phones)
    stats = {"无效或无电话": 0, "号码已有": 0, "企业已有": 0, "未匹配": 0}

    def add(poi, source, score=""):
        if args.skip_known_company and clean_name(poi.get("name")) in known_names:
            stats["企业已有"] += 1
            return
        phones = split_phones(text(poi.get("tel")))
        if not phones:
            stats["无效或无电话"] += 1
            return
        for num, kind in phones:
            if num in seen:
                stats["号码已有"] += 1
                continue
            seen.add(num)
            results.append({**to_row(poi, source, score), "电话": num, "号码类型": kind})

    if args.keywords:
        for city in args.cities:
            for kw in args.keywords:
                print(f"搜索: {city or '全国'} / {kw}")
                for poi in search(key, kw, city):
                    add(poi, kw)
    else:
        names = load_names(args.names)
        print(f"待查企业: {len(names)} 家")
        for i, name in enumerate(names, 1):
            best, best_score = None, 0.0
            for city in args.cities:
                for poi in search(key, name, city, max_pages=1):
                    s = similarity(name, poi.get("name"))
                    if s > best_score:
                        best, best_score = poi, s
            if best and best_score >= args.min_score:
                add(best, name, f"{best_score:.2f}")
                print(f"  [{i}/{len(names)}] {name} -> {best.get('name')} ({best_score:.2f})")
            else:
                stats["未匹配"] += 1
                print(f"  [{i}/{len(names)}] {name} -> 未找到匹配")

    with open(args.output, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(results)

    print(f"\n完成: 新号码 {len(results)} 个 -> {args.output}")
    print("跳过: " + ", ".join(f"{k} {v}" for k, v in stats.items() if v))


if __name__ == "__main__":
    main()
