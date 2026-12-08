"""
通过高德地图官方 Web 服务 API 批量获取商户公开电话，导出为 Excel 可直接打开的 CSV。

用法:
    pip install requests
    export AMAP_KEY=你的高德Key        # Windows: set AMAP_KEY=你的高德Key
    python fetch_phones.py -k 装修公司 -c 杭州 上海 -o result.csv

Key 申请: https://console.amap.com/dev/key/app  (服务平台选 "Web服务")
"""
import argparse
import csv
import os
import sys
import time

import requests

API = "https://restapi.amap.com/v3/place/text"
PAGE_SIZE = 25      # 高德单页上限
MAX_PAGES = 40      # 单个 关键词+城市 最多翻页数
INTERVAL = 0.35     # 请求间隔（秒），避免超出 QPS 限制


def fetch(key, keyword, city):
    for page in range(1, MAX_PAGES + 1):
        params = {
            "key": key, "keywords": keyword, "city": city, "citylimit": "true",
            "offset": PAGE_SIZE, "page": page, "extensions": "all",
        }
        for attempt in range(3):
            try:
                data = requests.get(API, params=params, timeout=10).json()
                break
            except requests.RequestException as e:
                print(f"  网络错误，重试 {attempt + 1}/3: {e}", file=sys.stderr)
                time.sleep(2)
        else:
            return

        if data.get("status") != "1":
            print(f"  API 错误: {data.get('info')} ({data.get('infocode')})", file=sys.stderr)
            return

        pois = data.get("pois") or []
        if not pois:
            return
        yield from pois
        time.sleep(INTERVAL)


def as_text(v):
    # 高德空字段返回 []，这里统一成字符串
    return v if isinstance(v, str) else ""


def main():
    ap = argparse.ArgumentParser(description="批量获取商户公开电话（高德 API）")
    ap.add_argument("-k", "--keywords", nargs="+", required=True, help="行业关键词，可多个")
    ap.add_argument("-c", "--cities", nargs="+", required=True, help="城市名或 adcode，可多个")
    ap.add_argument("-o", "--output", default="phones.csv")
    ap.add_argument("--only-with-phone", action="store_true", help="只保留有电话的商户")
    args = ap.parse_args()

    key = os.environ.get("AMAP_KEY")
    if not key:
        sys.exit("请先设置环境变量 AMAP_KEY")

    seen, rows = set(), []
    for city in args.cities:
        for kw in args.keywords:
            print(f"抓取: {city} / {kw}")
            count = 0
            for p in fetch(key, kw, city):
                if p["id"] in seen:
                    continue
                tel = as_text(p.get("tel"))
                if args.only_with_phone and not tel:
                    continue
                seen.add(p["id"])
                rows.append({
                    "名称": p.get("name", ""),
                    "电话": tel.replace(";", " / "),
                    "城市": as_text(p.get("cityname")),
                    "区县": as_text(p.get("adname")),
                    "地址": as_text(p.get("address")),
                    "类别": as_text(p.get("type")),
                    "关键词": kw,
                })
                count += 1
            print(f"  新增 {count} 条")

    with open(args.output, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=["名称", "电话", "城市", "区县", "地址", "类别", "关键词"])
        w.writeheader()
        w.writerows(rows)
    print(f"完成，共 {len(rows)} 条，已保存到 {args.output}")


if __name__ == "__main__":
    main()
