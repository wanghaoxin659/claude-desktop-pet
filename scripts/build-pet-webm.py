#!/usr/bin/env python3
"""把 aboutme-pets 的静态 WebP 精灵图转成 VP9-alpha WebM，用于插件版瘦身。

- 输入：src/renderer/public/assets/pets/claude/{manifest.json,*.webp}
- 输出：默认 dist-webm/pets/claude/{manifest.json,*.webm}
- 输出 manifest 在原字段基础上加 "video"，并把 "file" 指向 webm
- 画面尺寸、帧数、fps 与原精灵图一致；Alpha 通道保留

用法：
  python3 scripts/build-pet-webm.py                 # 全部 166 个
  python3 scripts/build-pet-webm.py --limit 3       # 只转前 3 个（调试）
  python3 scripts/build-pet-webm.py --crf 45 -j 6   # 质量/并发
"""

import argparse
import json
import os
import subprocess
import sys
from concurrent.futures import ProcessPoolExecutor, as_completed

from PIL import Image

try:
    import imageio_ffmpeg
except ImportError:
    sys.exit("需要 imageio-ffmpeg：pip install imageio-ffmpeg")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC_DIR = os.path.join(ROOT, "src/renderer/public/assets/pets/claude")
PUBLIC_DIR = os.path.join(ROOT, "src/renderer/public")
DEFAULT_OUT = os.path.join(ROOT, "dist-webm/pets/claude")


def encode_one(args):
    key, meta, out_dir, crf, cpu_used = args
    src = os.path.join(PUBLIC_DIR, meta["file"].lstrip("./"))
    out = os.path.join(out_dir, key + ".webm")
    if os.path.exists(out) and os.path.getsize(out) > 0:
        return key, os.path.getsize(src), os.path.getsize(out), "skip"

    fw, fh = meta["frameWidth"], meta["frameHeight"]
    cols = meta["columns"]
    fps = meta["fps"]
    count = meta["frameCount"]

    im = Image.open(src).convert("RGBA")
    cmd = [
        imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{fw}x{fh}", "-r", str(fps), "-i", "-",
        "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", str(crf),
        "-row-mt", "1", "-cpu-used", str(cpu_used), "-auto-alt-ref", "0", "-an", out,
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    try:
        for i in range(count):
            c, r = i % cols, i // cols
            frame = im.crop((c * fw, r * fh, (c + 1) * fw, (r + 1) * fh))
            proc.stdin.write(frame.tobytes())
        proc.stdin.close()
        err = proc.stderr.read().decode("utf-8", "replace")
        if proc.wait() != 0:
            raise RuntimeError(f"{key}: ffmpeg 失败 {err[-400:]}")
    finally:
        if proc.poll() is None:
            proc.kill()
    return key, os.path.getsize(src), os.path.getsize(out), "ok"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=DEFAULT_OUT)
    ap.add_argument("--crf", type=int, default=45)
    ap.add_argument("--cpu-used", type=int, default=4)
    ap.add_argument("-j", "--jobs", type=int, default=5)
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()

    manifest = json.load(open(os.path.join(SRC_DIR, "manifest.json")))
    os.makedirs(args.out, exist_ok=True)

    items = list(manifest.items())
    if args.limit:
        items = items[: args.limit]

    jobs = [(k, m, args.out, args.crf, args.cpu_used) for k, m in items]
    total_src = total_out = 0
    done = 0
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        futures = [pool.submit(encode_one, j) for j in jobs]
        for fut in as_completed(futures):
            key, s, o, state = fut.result()
            total_src += s
            total_out += o
            done += 1
            print(f"[{done}/{len(jobs)}] {state} {key} {s/1048576:.2f}MB -> {o/1048576:.2f}MB", flush=True)

    # 生成瘦身后的 manifest：video 指向 webm，file 同步为 webm
    slim = {}
    for key, meta in manifest.items():
        if args.limit and key not in {k for k, _ in items}:
            continue
        rel = f"./assets/pets/claude/{key}.webm"
        slim[key] = dict(meta, file=rel, video=rel)
    with open(os.path.join(args.out, "manifest.json"), "w") as f:
        json.dump(slim, f, ensure_ascii=False, indent=2)

    print(f"\n合计 {total_src/1048576:.1f}MB -> {total_out/1048576:.1f}MB "
          f"({total_out/max(total_src,1)*100:.1f}%)，输出 {args.out}")


if __name__ == "__main__":
    main()
