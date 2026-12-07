#!/usr/bin/env python3
"""
sync_hf.py — Pipeline chuẩn hóa, nén và đẩy dữ liệu 3D/Video lên Hugging Face Dataset.

Hỗ trợ:
  1. Kiểm tra file mapping bên trong pano-head (kể cả khi còn là file .zip):
       python sync_hf.py --inspect-pano
  2. Chuẩn hóa & nén toàn bộ dữ liệu vào thư mục tạm (.hf_staging):
       python sync_hf.py --prepare
     - images/              : giữ nguyên ảnh gốc 2D
     - hq-head-generation/  : giữ nguyên pc.ply (~2.5 MB)
     - facelift/            : GIỮ CẢ HAI:
                              + nén gaussians.ply (~41 MB) -> gaussians.splat (~5 MB)
                              + nén video turntable -> turntable.mp4 (H.264 web-ready)
     - pano-head/           : giải nén & nén video 360° (~25 MB -> ~1 MB) theo file mapping ID
  3. Đẩy lên Hugging Face Dataset (DuowgDao/Result_infer_3D):
       python sync_hf.py --upload
  4. Tạo lại data/manifest.json trực tiếp từ Hugging Face (tiện khi đẩy model mới từ A100):
       python sync_hf.py --manifest-from-hf
  5. Chạy trọn gói (prepare -> upload -> manifest-from-hf):
       python sync_hf.py --all
"""

import argparse
import csv
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

ROOT = Path(__file__).resolve().parent
DEFAULT_SOURCE = Path(r"D:\Dataset\results_dataset")
DEFAULT_STAGING = ROOT / ".hf_staging"
DEFAULT_REPO_ID = "DuowgDao/Result_infer_3D"

MODEL_EXTS = {".ply", ".obj", ".glb", ".gltf", ".splat", ".ksplat", ".spz", ".fbx", ".stl"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif", ".avif"}
VIDEO_EXTS = {".mp4", ".webm", ".mov", ".m4v", ".mkv", ".ogv", ".avi"}
IGNORED_DIRS = {"high_stage", "low_stage", "__pycache__", ".git", ".vscode"}

PLY_TYPE_MAP = {
    "char": "i1", "int8": "i1",
    "uchar": "u1", "uint8": "u1",
    "short": "<i2", "int16": "<i2",
    "ushort": "<u2", "uint16": "<u2",
    "int": "<i4", "int32": "<i4",
    "uint": "<u4", "uint32": "<u4",
    "float": "<f4", "float32": "<f4",
    "double": "<f8", "float64": "<f8",
}

SH_C0 = 0.28209479177387814


# ==============================================================================
# 1. Nén 3D Gaussian Splatting (.ply -> .splat) bằng NumPy thuần
# ==============================================================================

def is_gaussian_ply(ply_path: Path) -> bool:
    """Kiểm tra nhanh header file .ply xem có phải 3D Gaussian Splatting không."""
    try:
        with open(ply_path, "rb") as f:
            head = f.read(4096).decode("ascii", errors="ignore")
        return bool(re.search(r"property\s+\w+\s+(f_dc_0|scale_0|rot_0)", head))
    except Exception:
        return False


def convert_3dgs_ply_to_splat(ply_path: Path, splat_path: Path) -> bool:
    """
    Chuyển file 3DGS .ply (binary_little_endian) sang chuẩn .splat (32 byte/splat)
    tương thích @mkkellogg/gaussian-splats-3d. Giảm ~7.7x dung lượng (41 MB -> ~5 MB).
    """
    try:
        import numpy as np
    except ImportError:
        print("   [!] Chưa cài numpy (`pip install numpy`). Bỏ qua nén .splat, giữ nguyên .ply.")
        return False

    with open(ply_path, "rb") as f:
        header_lines = []
        while True:
            line = f.readline()
            if not line:
                return False
            decoded = line.decode("ascii", errors="ignore").strip()
            header_lines.append(decoded)
            if decoded == "end_header":
                break
        body = f.read()

    if not any("format binary_little_endian" in l for l in header_lines):
        return False

    num_vertices = 0
    in_vertex = False
    fields = []
    for line in header_lines:
        parts = line.split()
        if not parts:
            continue
        if parts[0] == "element":
            if len(parts) >= 3 and parts[1] == "vertex":
                num_vertices = int(parts[2])
                in_vertex = True
            else:
                in_vertex = False
        elif parts[0] == "property" and in_vertex and len(parts) >= 3:
            if parts[1] == "list":
                continue
            np_t = PLY_TYPE_MAP.get(parts[1])
            if not np_t:
                return False
            fields.append((parts[2], np_t))

    field_names = {name for name, _ in fields}
    required = {"x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity",
                "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"}
    if num_vertices <= 0 or not required.issubset(field_names):
        return False

    v_dtype = np.dtype(fields)
    verts = np.frombuffer(body, dtype=v_dtype, count=num_vertices)

    pos = np.stack([verts["x"], verts["y"], verts["z"]], axis=1).astype(np.float32)
    scales_raw = np.stack([verts["scale_0"], verts["scale_1"], verts["scale_2"]], axis=1).astype(np.float32)
    opacity_raw = verts["opacity"].astype(np.float32)
    f_dc = np.stack([verts["f_dc_0"], verts["f_dc_1"], verts["f_dc_2"]], axis=1).astype(np.float32)
    rot = np.stack([verts["rot_0"], verts["rot_1"], verts["rot_2"], verts["rot_3"]], axis=1).astype(np.float32)

    # Lọc các điểm NaN/Inf để tránh lỗi render WebGL
    valid = (
        np.isfinite(pos).all(axis=1)
        & np.isfinite(scales_raw).all(axis=1)
        & np.isfinite(opacity_raw)
        & np.isfinite(f_dc).all(axis=1)
        & np.isfinite(rot).all(axis=1)
    )
    if not valid.all():
        pos = pos[valid]
        scales_raw = scales_raw[valid]
        opacity_raw = opacity_raw[valid]
        f_dc = f_dc[valid]
        rot = rot[valid]

    scales = np.exp(np.clip(scales_raw, -20.0, 20.0))
    alpha = 1.0 / (1.0 + np.exp(-np.clip(opacity_raw, -20.0, 20.0)))

    # Sắp xếp giảm dần theo độ quan trọng (chuẩn antimatter15)
    importance = scales[:, 0] * scales[:, 1] * scales[:, 2] * alpha
    order = np.argsort(-importance)

    pos = pos[order]
    scales = scales[order]
    f_dc = f_dc[order]
    alpha = alpha[order]
    rot = rot[order]

    rgb = np.clip((0.5 + SH_C0 * f_dc) * 255.0, 0.0, 255.0).astype(np.uint8)
    a_u8 = np.clip(alpha * 255.0, 0.0, 255.0).astype(np.uint8)[:, None]
    rgba = np.concatenate([rgb, a_u8], axis=1)

    rot_norm = np.linalg.norm(rot, axis=1, keepdims=True)
    rot_norm = np.where(rot_norm < 1e-8, 1.0, rot_norm)
    rot_u8 = np.clip((rot / rot_norm) * 128.0 + 128.0, 0.0, 255.0).astype(np.uint8)

    out_dtype = np.dtype([
        ("pos", "<f4", 3),
        ("scale", "<f4", 3),
        ("rgba", "u1", 4),
        ("rot", "u1", 4),
    ])
    out = np.empty(len(pos), dtype=out_dtype)
    out["pos"] = pos
    out["scale"] = scales
    out["rgba"] = rgba
    out["rot"] = rot_u8

    splat_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = splat_path.with_suffix(splat_path.suffix + ".tmp")
    out.tofile(tmp_path)
    tmp_path.replace(splat_path)
    return True


# ==============================================================================
# 2. Nén Video chuẩn Web bằng FFmpeg (H.264 + yuv420p + faststart)
# ==============================================================================

def find_ffmpeg() -> str | None:
    return shutil.which("ffmpeg")


def compress_video(src: Path, dst: Path, crf: int = 24, max_dim: int = 720) -> bool:
    """
    Nén video sang MP4 chuẩn trình duyệt (H.264, yuv420p, +faststart).
    Giảm ~25 MB -> ~0.8-1.5 MB và đảm bảo phát được trên mọi trình duyệt.
    """
    ffmpeg = find_ffmpeg()
    dst.parent.mkdir(parents=True, exist_ok=True)
    if not ffmpeg:
        shutil.copy2(src, dst)
        return False

    # Đảm bảo chiều rộng/cao chia hết cho 2 và không vượt quá max_dim
    vf = f"scale='min({max_dim},iw)':'min({max_dim},ih)':force_original_aspect_ratio=decrease,pad=ceil(iw/2)*2:ceil(ih/2)*2"
    tmp = dst.with_name(dst.stem + ".tmp.mp4")
    cmd = [
        ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
        "-i", str(src),
        "-c:v", "libx264",
        "-preset", "medium",
        "-crf", str(crf),
        "-pix_fmt", "yuv420p",
        "-vf", vf,
        "-an",  # video 360° không cần âm thanh
        "-movflags", "+faststart",
        str(tmp),
    ]
    res = subprocess.run(cmd)
    if res.returncode == 0 and tmp.exists() and tmp.stat().st_size > 0:
        tmp.replace(dst)
        return True
    if tmp.exists():
        tmp.unlink()
    return False


# ==============================================================================
# 3. Kiểm tra & ánh xạ PanoHead (hỗ trợ cả .zip lẫn thư mục đã giải nén)
# ==============================================================================

def _parse_mapping_bytes(name: str, raw: bytes, valid_ids: set[str]) -> dict[str, str]:
    """
    Cố gắng đọc file mapping (.json / .csv / .txt) thành dict {video_stem_or_index: id_name}.
    """
    text = raw.decode("utf-8", errors="ignore").strip()
    ext = Path(name).suffix.lower()
    mapping: dict[str, str] = {}

    def clean_id(val: str) -> str:
        val = str(val).strip().replace("\\", "/")
        stem = Path(val).stem
        if stem in valid_ids:
            return stem
        # Thử tìm phần khớp trong valid_ids
        for vid in valid_ids:
            if vid == val or vid == stem or vid in val:
                return vid
        return stem

    if ext == ".json":
        try:
            obj = json.loads(text)
            if isinstance(obj, dict):
                # Hỗ trợ PanoHead/EG3D dataset.json: {"labels": [["img_name.jpg", [...]], ...]}
                # QUAN TRỌNG: PanoHead ImageFolderDataset đánh số 0.mp4, 1.mp4... theo thứ tự
                # Python sorted() (ASCII/lexicographical) của toàn bộ danh sách ảnh trong dataset.json,
                # KHÔNG phải thứ tự ngẫu nhiên ban đầu trong mảng labels!
                if "labels" in obj and isinstance(obj["labels"], list):
                    raw_fnames = [
                        item[0]
                        for item in obj["labels"]
                        if isinstance(item, (list, tuple)) and item and isinstance(item[0], str)
                    ]
                    if raw_fnames:
                        for idx, fname in enumerate(sorted(raw_fnames)):
                            mapping[str(idx)] = clean_id(fname)
                        obj = None
                    else:
                        obj = obj["labels"]
                elif "mapping" in obj and isinstance(obj["mapping"], dict):
                    obj = obj["mapping"]
                elif "files" in obj and isinstance(obj["files"], list):
                    obj = obj["files"]
                if isinstance(obj, dict):
                    for k, v in obj.items():
                        if isinstance(v, dict):
                            v = v.get("id") or v.get("name") or v.get("image") or v.get("file") or ""
                        if isinstance(v, str) and v:
                            mapping[Path(str(k)).stem] = clean_id(v)
                elif isinstance(obj, list):
                    for idx, item in enumerate(obj):
                        if isinstance(item, str):
                            mapping[str(idx)] = clean_id(item)
                        elif isinstance(item, (list, tuple)) and item and isinstance(item[0], str):
                            mapping[str(idx)] = clean_id(item[0])
                        elif isinstance(item, dict):
                            k = item.get("index", item.get("video", item.get("video_id", idx)))
                            v = item.get("id") or item.get("name") or item.get("image") or item.get("input") or ""
                            if v:
                                mapping[Path(str(k)).stem] = clean_id(v)
            elif isinstance(obj, list):
                for idx, item in enumerate(obj):
                    if isinstance(item, str):
                        mapping[str(idx)] = clean_id(item)
                    elif isinstance(item, dict):
                        k = item.get("index", item.get("video", item.get("video_id", idx)))
                        v = item.get("id") or item.get("name") or item.get("image") or item.get("input") or ""
                        if v:
                            mapping[Path(str(k)).stem] = clean_id(v)
        except Exception:
            pass

    elif ext == ".csv":
        try:
            rows = list(csv.reader(text.splitlines()))
            if rows:
                header = [c.strip().lower() for c in rows[0]]
                has_header = any(h in {"id", "index", "idx", "video", "image", "name", "filename"} for h in header)
                data_rows = rows[1:] if has_header else rows
                for idx, row in enumerate(data_rows):
                    if not row:
                        continue
                    if len(row) == 1:
                        mapping[str(idx)] = clean_id(row[0])
                    else:
                        mapping[Path(row[0].strip()).stem] = clean_id(row[1])
        except Exception:
            pass

    else:  # .txt / .log
        for idx, line in enumerate(text.splitlines()):
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = re.split(r"[\t,;:\s]+", line, maxsplit=1)
            if len(parts) == 2 and (parts[0].isdigit() or parts[0].endswith(".mp4")):
                mapping[Path(parts[0]).stem] = clean_id(parts[1])
            else:
                mapping[str(idx)] = clean_id(line)

    # Chỉ giữ các entry khớp ID hợp lệ nếu valid_ids không rỗng
    if valid_ids:
        matched = {k: v for k, v in mapping.items() if v in valid_ids}
        if matched:
            return matched
    return mapping


def inspect_pano_head(source_path: Path):
    """Kiểm tra nội dung thư mục pano-head (kể cả bên trong file .zip)."""
    pano_dir = source_path / "pano-head"
    if not pano_dir.exists():
        print(f"[!] Không tìm thấy thư mục: {pano_dir}")
        return

    print("=" * 65)
    print(f" KIỂM TRA CẤU TRÚC PANO-HEAD: {pano_dir}")
    print("=" * 65)

    for item in sorted(pano_dir.rglob("*")):
        rel = item.relative_to(pano_dir)
        if item.is_file() and item.suffix.lower() == ".zip":
            size_gb = item.stat().st_size / (1024 ** 3)
            print(f"\n[ZIP] {rel} ({size_gb:.2f} GB)")
            with zipfile.ZipFile(item, "r") as zf:
                names = zf.namelist()
                videos = [n for n in names if Path(n).suffix.lower() in VIDEO_EXTS]
                meta = [n for n in names if Path(n).suffix.lower() in {".json", ".txt", ".csv", ".tsv", ".yaml", ".yml"}]
                others = [n for n in names if not n.endswith("/") and n not in videos and n not in meta]
                print(f"  - Số lượng video : {len(videos)} (ví dụ: {videos[:3]})")
                print(f"  - File metadata  : {meta or 'KHÔNG CÓ'}")
                if others:
                    print(f"  - File khác      : {others[:10]}")
                for m in meta[:5]:
                    print(f"\n  --- Xem thử đầu file {m} ---")
                    sample = zf.read(m)[:600].decode("utf-8", errors="ignore")
                    print("  " + sample.replace("\n", "\n  "))
        elif item.is_file() and item.suffix.lower() in {".json", ".txt", ".csv", ".tsv"}:
            print(f"\n[META] {rel}")
            sample = item.read_bytes()[:600].decode("utf-8", errors="ignore")
            print("  " + sample.replace("\n", "\n  "))

    mp4s = [p for p in pano_dir.rglob("*") if p.is_file() and p.suffix.lower() in VIDEO_EXTS]
    if mp4s:
        print(f"\n[THƯ MỤC ĐÃ GIẢI NÉN] Tìm thấy {len(mp4s)} video (ví dụ: {[str(p.relative_to(pano_dir)) for p in mp4s[:3]]})")


def find_pano_mapping(pano_dir: Path, valid_ids: set[str], explicit_map: Path | None) -> tuple[dict[str, str], str]:
    """Tìm file mapping cho pano-head (từ tham số, từ thư mục, hoặc từ bên trong .zip)."""
    if explicit_map and explicit_map.is_file():
        m = _parse_mapping_bytes(explicit_map.name, explicit_map.read_bytes(), valid_ids)
        return m, str(explicit_map)

    # Tìm trong thư mục pano-head
    for p in sorted(pano_dir.rglob("*")):
        if p.is_file() and p.suffix.lower() in {".json", ".csv", ".txt"}:
            m = _parse_mapping_bytes(p.name, p.read_bytes(), valid_ids)
            if len(m) >= 5:
                return m, str(p)

    # Tìm bên trong file .zip
    for zp in sorted(pano_dir.rglob("*.zip")):
        with zipfile.ZipFile(zp, "r") as zf:
            for name in zf.namelist():
                if Path(name).suffix.lower() in {".json", ".csv", ".txt"}:
                    m = _parse_mapping_bytes(name, zf.read(name), valid_ids)
                    if len(m) >= 5:
                        return m, f"{zp.name}::{name}"

    return {}, ""


# ==============================================================================
# 4. Chuẩn hóa & nén toàn bộ dataset vào thư mục staging
# ==============================================================================

def prepare_staging(
    source_path: Path,
    staging_path: Path,
    only_models: set[str] | None = None,
    crf: int = 24,
    max_dim: int = 720,
    workers: int = 4,
    raw_ply: bool = False,
    pano_map_path: Path | None = None,
    force: bool = False,
):
    if not source_path.exists():
        print(f"[!] Không tìm thấy thư mục nguồn: {source_path}")
        sys.exit(1)

    ffmpeg = find_ffmpeg()
    print("=" * 68)
    print(" CHUẨN HÓA & NÉN DỮ LIỆU ĐỂ ĐẨY LÊN HUGGING FACE DATASET")
    print(f" Nguồn   : {source_path}")
    print(f" Staging : {staging_path}")
    print(f" FFmpeg  : {ffmpeg or 'CHƯA CÀI (video sẽ được copy nguyên gốc!)'}")
    print("=" * 68)
    if not ffmpeg:
        print(" [!] Gợi ý cài FFmpeg trên Windows: winget install Gyan.FFmpeg")

    data_root = staging_path / "data"
    images_dst = data_root / "images"
    models_dst = data_root / "models"
    images_dst.mkdir(parents=True, exist_ok=True)
    models_dst.mkdir(parents=True, exist_ok=True)

    # 1. Đồng bộ ảnh gốc images/
    valid_ids: set[str] = set()
    images_src = source_path / "images"
    if images_src.is_dir():
        img_copied = 0
        for img in sorted(images_src.iterdir()):
            if img.is_file() and img.suffix.lower() in IMAGE_EXTS:
                valid_ids.add(img.stem)
                dst = images_dst / img.name
                if not dst.exists() or dst.stat().st_size != img.stat().st_size:
                    shutil.copy2(img, dst)
                    img_copied += 1
        print(f"[✓] images/: {len(valid_ids)} ảnh gốc (copy mới {img_copied})")
    else:
        print("[!] Không tìm thấy thư mục images/ trong nguồn.")

    # 2. Quét từng thư mục model
    for m_dir in sorted(source_path.iterdir()):
        if not m_dir.is_dir() or m_dir.name.lower() in {"images", "videos"} or m_dir.name in IGNORED_DIRS:
            continue
        model_name = m_dir.name
        if only_models and model_name not in only_models:
            continue

        print(f"\n>>> Đang xử lý model: [{model_name}]")
        target_model_dir = models_dst / model_name
        target_model_dir.mkdir(parents=True, exist_ok=True)

        # Trường hợp đặc biệt: pano-head (video đánh số 0.mp4, 1.mp4... hoặc nằm trong nhiều file .zip)
        if model_name.lower() in {"pano-head", "panohead"}:
            process_pano_head(
                m_dir,
                target_model_dir,
                valid_ids,
                pano_map_path,
                crf,
                max_dim,
                workers,
                force=force,
            )
            continue

        # Trường hợp chuẩn: <model>/<ID>/<files...> (hq-head-generation, facelift, và các model mới)
        tasks = []
        for id_dir in sorted(m_dir.iterdir()):
            if not id_dir.is_dir() or id_dir.name in IGNORED_DIRS:
                continue
            id_name = id_dir.name
            dst_id_dir = target_model_dir / id_name

            for f in sorted(id_dir.iterdir()):
                if not f.is_file():
                    continue
                ext = f.suffix.lower()
                if ext in MODEL_EXTS:
                    tasks.append(("model", f, dst_id_dir))
                elif ext in VIDEO_EXTS:
                    tasks.append(("video", f, dst_id_dir))

        if not tasks:
            print(f"    [i] Không thấy file 3D/video cấp 1 trong {m_dir}")
            continue

        done_count = 0
        skipped_count = 0
        bytes_in = 0
        bytes_out = 0

        def run_task(item):
            kind, src_file, dst_id_dir = item
            in_sz = src_file.stat().st_size
            dst_id_dir.mkdir(parents=True, exist_ok=True)

            if kind == "video":
                dst_file = dst_id_dir / (src_file.stem + ".mp4")
                if dst_file.exists() and dst_file.stat().st_size > 0:
                    return ("skip", in_sz, dst_file.stat().st_size)
                compress_video(src_file, dst_file, crf=crf, max_dim=max_dim)
                return ("done", in_sz, dst_file.stat().st_size if dst_file.exists() else 0)

            # kind == "model"
            if src_file.suffix.lower() == ".ply" and not raw_ply and in_sz > 5 * 1024 * 1024 and is_gaussian_ply(src_file):
                dst_file = dst_id_dir / (src_file.stem + ".splat")
                if dst_file.exists() and dst_file.stat().st_size > 0:
                    return ("skip", in_sz, dst_file.stat().st_size)
                ok = convert_3dgs_ply_to_splat(src_file, dst_file)
                if ok:
                    return ("done", in_sz, dst_file.stat().st_size)
                # Fallback copy nguyên gốc nếu không convert được
            dst_file = dst_id_dir / src_file.name
            if dst_file.exists() and dst_file.stat().st_size == in_sz:
                return ("skip", in_sz, in_sz)
            shutil.copy2(src_file, dst_file)
            return ("done", in_sz, dst_file.stat().st_size)

        with ThreadPoolExecutor(max_workers=workers) as ex:
            futs = [ex.submit(run_task, t) for t in tasks]
            for i, fut in enumerate(as_completed(futs), 1):
                status, sz_in, sz_out = fut.result()
                bytes_in += sz_in
                bytes_out += sz_out
                if status == "skip":
                    skipped_count += 1
                else:
                    done_count += 1
                if i % 50 == 0 or i == len(futs):
                    print(f"    Tiến độ [{model_name}]: {i}/{len(futs)} (mới: {done_count}, bỏ qua đã có: {skipped_count})")

        print(
            f"    [✓] Hoàn tất [{model_name}]: "
            f"{bytes_in / (1024**3):.2f} GB -> {bytes_out / (1024**3):.2f} GB"
        )


def process_pano_head(
    pano_dir: Path,
    target_model_dir: Path,
    valid_ids: set[str],
    explicit_map: Path | None,
    crf: int,
    max_dim: int,
    workers: int,
    force: bool = False,
):
    # Thu thập danh sách video từ thư mục đã giải nén hoặc từ TẤT CẢ file .zip
    extracted_videos = [
        p for p in sorted(pano_dir.rglob("*"))
        if p.is_file() and p.suffix.lower() in VIDEO_EXTS
    ]
    zip_files = sorted(pano_dir.rglob("*.zip"), key=lambda p: (p.stat().st_mtime, p.name))

    jobs_by_id: dict[str, tuple[str, Path, str | None]] = {}

    # 1. Nếu tên video đã là ID (không phải số 0, 1, 2...)
    direct_id_videos = [p for p in extracted_videos if p.stem in valid_ids]
    if direct_id_videos:
        print(f"    [i] Phát hiện {len(direct_id_videos)} video đã mang tên ID chuẩn.")
        for p in direct_id_videos:
            jobs_by_id[p.stem] = (p.stem, p, None)

    # 2. Xử lý từng file .zip độc lập (mỗi file .zip có thể có dataset.json riêng!)
    if not jobs_by_id and zip_files:
        for zp in zip_files:
            z_mapping: dict[str, str] = {}
            z_map_src = ""
            if explicit_map and explicit_map.is_file() and len(zip_files) == 1:
                z_mapping = _parse_mapping_bytes(explicit_map.name, explicit_map.read_bytes(), valid_ids)
                z_map_src = str(explicit_map)
            else:
                with zipfile.ZipFile(zp, "r") as zf:
                    for name in zf.namelist():
                        if Path(name).suffix.lower() in {".json", ".csv", ".txt"}:
                            m = _parse_mapping_bytes(name, zf.read(name), valid_ids)
                            if len(m) >= 1:
                                z_mapping = m
                                z_map_src = f"{zp.name}::{name}"
                                break

            if not z_mapping:
                print(f"    [!] Bỏ qua {zp.name}: không tìm thấy file mapping hợp lệ bên trong.")
                continue

            matched_in_zip = 0
            with zipfile.ZipFile(zp, "r") as zf:
                for member in zf.namelist():
                    if Path(member).suffix.lower() in VIDEO_EXTS:
                        target_id = z_mapping.get(Path(member).stem)
                        if target_id and (not valid_ids or target_id in valid_ids):
                            jobs_by_id[target_id] = (target_id, zp, member)
                            matched_in_zip += 1
            print(f"    [✓] {z_map_src}: khớp {matched_in_zip} video với data3 (tổng tích lũy: {len(jobs_by_id)}/{len(valid_ids)})")

    # 3. Fallback: video đã giải nén + file mapping rời
    if not jobs_by_id and extracted_videos:
        mapping, map_source = find_pano_mapping(pano_dir, valid_ids, explicit_map)
        if mapping:
            print(f"    [✓] Đã đọc bảng ánh xạ ({len(mapping)} mục) từ: {map_source}")
            for p in extracted_videos:
                target_id = mapping.get(p.stem)
                if target_id and (not valid_ids or target_id in valid_ids):
                    jobs_by_id[target_id] = (target_id, p, None)

    jobs = [jobs_by_id[k] for k in sorted(jobs_by_id.keys())]
    if not jobs:
        print("    [!] CHƯA THỂ XỬ LÝ TỰ ĐỘNG PANO-HEAD VÌ THIẾU FILE MAPPING ID!")
        print("        -> Hãy chạy: python sync_hf.py --inspect-pano")
        print("        -> Hoặc truyền file mapping: python sync_hf.py --prepare --pano-map <duong_dan_file_mapping>")
        return

    if valid_ids:
        missing_ids = sorted(valid_ids - set(jobs_by_id.keys()))
        print(f"    [i] Độ phủ PanoHead trên data3: {len(jobs)}/{len(valid_ids)} ID (chưa có infer: {len(missing_ids)} ID)")

    if force and target_model_dir.exists():
        print(f"    [!] --force: Xóa dữ liệu staging cũ của pano-head tại {target_model_dir} để nén lại chuẩn ID...")
        shutil.rmtree(target_model_dir)
        target_model_dir.mkdir(parents=True, exist_ok=True)

    print(f"    -> Sẽ nén {len(jobs)} video PanoHead sang chuẩn Web (CRF={crf}, max={max_dim}px, force={force})...")
    done_count = 0
    skipped_count = 0
    bytes_in = 0
    bytes_out = 0

    def run_pano_job(job):
        target_id, src_path, zip_member = job
        dst_file = target_model_dir / target_id / "video_360.mp4"
        if not force and dst_file.exists() and dst_file.stat().st_size > 0:
            return ("skip", 0, dst_file.stat().st_size)

        if zip_member is None:
            in_sz = src_path.stat().st_size
            compress_video(src_path, dst_file, crf=crf, max_dim=max_dim)
            return ("done", in_sz, dst_file.stat().st_size if dst_file.exists() else 0)
        else:
            with tempfile.TemporaryDirectory() as td:
                tmp_in = Path(td) / Path(zip_member).name
                with zipfile.ZipFile(src_path, "r") as zf:
                    with zf.open(zip_member) as zsrc, open(tmp_in, "wb") as out_f:
                        shutil.copyfileobj(zsrc, out_f)
                in_sz = tmp_in.stat().st_size
                compress_video(tmp_in, dst_file, crf=crf, max_dim=max_dim)
                return ("done", in_sz, dst_file.stat().st_size if dst_file.exists() else 0)

    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = [ex.submit(run_pano_job, j) for j in jobs]
        for i, fut in enumerate(as_completed(futs), 1):
            status, sz_in, sz_out = fut.result()
            bytes_in += sz_in
            bytes_out += sz_out
            if status == "skip":
                skipped_count += 1
            else:
                done_count += 1
            if i % 25 == 0 or i == len(futs):
                print(f"    Tiến độ [pano-head]: {i}/{len(futs)} (mới: {done_count}, đã có: {skipped_count})")

    print(
        f"    [✓] Hoàn tất [pano-head]: "
        f"{bytes_in / (1024**3):.2f} GB -> {bytes_out / (1024**3):.2f} GB"
    )


# ==============================================================================
# 5. Upload lên Hugging Face Dataset & tạo data/manifest.json
# ==============================================================================

def upload_to_hf(
    staging_path: Path,
    repo_id: str,
    workers: int = 8,
    only_models: set[str] | None = None,
    force: bool = False,
):
    try:
        import inspect
        from huggingface_hub import CommitOperationAdd, HfApi
    except ImportError:
        print("[!] Chưa cài huggingface_hub. Hãy chạy: pip install -U huggingface_hub")
        sys.exit(1)

    data_dir = staging_path / "data"
    if not data_dir.exists():
        print(f"[!] Không thấy thư mục {data_dir}. Hãy chạy --prepare trước.")
        sys.exit(1)

    print("=" * 68)
    print(f" ĐẨY DỮ LIỆU LÊN HUGGING FACE DATASET: {repo_id}")
    print(f" Thư mục nguồn: {staging_path}")
    if only_models:
        print(f" Chỉ model    : {', '.join(sorted(only_models))}")
    if force:
        print(" Chế độ       : GHI ĐÈ (--force) các file đã có trên HF")
    print("=" * 68)

    api = HfApi()

    # Kiểm tra danh sách file đã có trên HF để hỗ trợ resume (bỏ qua file đã upload nếu không --force)
    print("-> Đang kiểm tra các file đã có trên Hugging Face...")
    try:
        existing = set(api.list_repo_files(repo_id=repo_id, repo_type="dataset"))
    except Exception as e:
        print(f"[!] Không kết nối được tới repo {repo_id}: {e}")
        print("    Hãy chắc chắn bạn đã đăng nhập bằng token quyền Write.")
        sys.exit(1)

    all_local = sorted(p for p in data_dir.rglob("*") if p.is_file())
    if only_models:
        filtered_local = []
        for p in all_local:
            rel = p.relative_to(staging_path).as_posix()
            parts = rel.split("/")
            if len(parts) >= 4 and parts[1] == "models" and parts[2] in only_models:
                filtered_local.append(p)
        all_local = filtered_local

    pending: list[tuple[str, Path, int]] = []
    for p in all_local:
        rel = p.relative_to(staging_path).as_posix()
        if force or rel not in existing:
            pending.append((rel, p, p.stat().st_size))

    already_cnt = len(all_local) - len(pending)
    total_bytes = sum(sz for _, _, sz in pending)
    print(f"-> Tổng file cục bộ : {len(all_local)} (đã có trên HF: {already_cnt}, cần đẩy: {len(pending)}, {total_bytes / (1024**3):.2f} GB)")

    if not pending:
        print("\n[✓] Toàn bộ dữ liệu đã có sẵn trên Hugging Face!")
        return

    # Gom batch tối đa 200 file hoặc 400 MB mỗi commit (tương thích mọi phiên bản huggingface_hub)
    MAX_FILES_PER_BATCH = 200
    MAX_BYTES_PER_BATCH = 400 * 1024 * 1024
    batches: list[list[tuple[str, Path, int]]] = []
    cur_batch: list[tuple[str, Path, int]] = []
    cur_bytes = 0
    for item in pending:
        _, _, sz = item
        if cur_batch and (len(cur_batch) >= MAX_FILES_PER_BATCH or cur_bytes + sz > MAX_BYTES_PER_BATCH):
            batches.append(cur_batch)
            cur_batch = []
            cur_bytes = 0
        cur_batch.append(item)
        cur_bytes += sz
    if cur_batch:
        batches.append(cur_batch)

    commit_params = inspect.signature(api.create_commit).parameters
    uploaded_files = 0
    uploaded_bytes = 0

    for idx, batch in enumerate(batches, 1):
        b_bytes = sum(sz for _, _, sz in batch)
        print(
            f"\n-> [Đợt {idx}/{len(batches)}] Đang tải lên {len(batch)} file "
            f"({b_bytes / (1024**2):.1f} MB)..."
        )
        ops = [
            CommitOperationAdd(path_in_repo=rel, path_or_fileobj=str(local_p))
            for rel, local_p, _ in batch
        ]
        kwargs = {
            "repo_id": repo_id,
            "repo_type": "dataset",
            "operations": ops,
            "commit_message": f"Upload 3D results batch {idx}/{len(batches)} ({len(batch)} files)",
        }
        if "num_threads" in commit_params:
            kwargs["num_threads"] = workers
        api.create_commit(**kwargs)
        uploaded_files += len(batch)
        uploaded_bytes += b_bytes
        print(
            f"   [✓] Xong đợt {idx}/{len(batches)} | "
            f"Tổng tiến độ: {uploaded_files}/{len(pending)} file "
            f"({uploaded_bytes / (1024**3):.2f}/{total_bytes / (1024**3):.2f} GB)"
        )

    print("\n[✓] ĐÃ ĐẨY TOÀN BỘ DỮ LIỆU LÊN HUGGING FACE THÀNH CÔNG!")


def build_manifest_from_hf(repo_id: str, include_all_hf: bool = False):
    """Đọc danh sách file trực tiếp từ Hugging Face Dataset và ghi ra manifest.json.
    Mặc định chỉ giữ các ID có trong thư mục data/images/ cục bộ (tập data3 hiện hành)
    để tránh gộp nhầm ảnh/ID cũ trên HF. Truyền --include-all-hf nếu muốn lấy tất cả.
    """
    try:
        from huggingface_hub import HfApi
    except ImportError:
        print("[!] Chưa cài huggingface_hub. Hãy chạy: pip install -U huggingface_hub")
        sys.exit(1)

    local_images_dir = ROOT / "data" / "images"
    allowed_img_names: set[str] | None = None
    allowed_ids: set[str] | None = None
    if not include_all_hf and local_images_dir.is_dir():
        local_imgs = [
            f for f in local_images_dir.iterdir()
            if f.is_file() and f.suffix.lower() in IMAGE_EXTS
        ]
        if local_imgs:
            allowed_img_names = {f.name for f in local_imgs}
            allowed_ids = {f.stem for f in local_imgs}
            print(f"-> Lọc manifest theo {len(allowed_ids)} ảnh hiện hành trong data/images/ (tập data3).")

    print(f"-> Đang đọc danh sách file từ Hugging Face Dataset: {repo_id}...")
    api = HfApi()
    repo_files = api.list_repo_files(repo_id=repo_id, repo_type="dataset")

    supported = MODEL_EXTS | IMAGE_EXTS | VIDEO_EXTS | {".mtl", ".bin"}
    files_list = []
    models_set = set()

    for p in sorted(repo_files):
        p = p.replace("\\", "/").lstrip("/")
        if not p.startswith("data/"):
            continue
        ext = Path(p).suffix.lower()
        if ext not in supported:
            continue
        parts = p.split("/")
        if allowed_ids is not None:
            if len(parts) == 3 and parts[1] == "images":
                if allowed_img_names is not None and parts[2] not in allowed_img_names:
                    continue
            elif len(parts) >= 5 and parts[1] == "models":
                if parts[3] not in allowed_ids:
                    continue
        if len(parts) >= 4 and parts[1] == "models":
            models_set.add(parts[2])
        files_list.append(p)

    if not files_list:
        print("[!] Chưa tìm thấy file nào trong thư mục data/ trên Hugging Face.")
        print("    Giữ nguyên data/manifest.json hiện tại. Hãy chạy --upload trước!")
        return

    base_url = f"https://huggingface.co/datasets/{repo_id}/resolve/main/"
    manifest = {
        "version": 2,
        "baseUrl": base_url,
        "models": sorted(models_set),
        "files": files_list,
    }

    manifest_path = ROOT / "public" / "data" / "manifest.json"
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)

    print("=" * 68)
    print(" CẬP NHẬT public/data/manifest.json TỪ HUGGING FACE THÀNH CÔNG!")
    print(f" - Base URL   : {base_url}")
    print(f" - Tổng file  : {len(files_list)}")
    print(f" - Các Model  : {', '.join(manifest['models']) or 'Chưa có'}")
    print("=" * 68)


def main():
    parser = argparse.ArgumentParser(description="Chuẩn hóa, nén và đồng bộ dữ liệu 3D/Video lên Hugging Face Dataset.")
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE, help="Thư mục gốc results_dataset")
    parser.add_argument("--staging", type=Path, default=DEFAULT_STAGING, help="Thư mục tạm sau khi nén")
    parser.add_argument("--repo", type=str, default=DEFAULT_REPO_ID, help="Hugging Face Dataset repo_id")
    parser.add_argument("--models", type=str, default="", help="Chỉ xử lý các model cụ thể, cách nhau bởi dấu phẩy")
    parser.add_argument("--pano-map", type=Path, default=None, help="Đường dẫn file mapping ID cho pano-head")
    parser.add_argument("--crf", type=int, default=24, help="Chất lượng nén video FFmpeg CRF (nhỏ hơn = nét hơn, mặc định 24)")
    parser.add_argument("--max-dim", type=int, default=720, help="Kích thước cạnh lớn nhất của video sau nén (mặc định 720)")
    parser.add_argument("--workers", type=int, default=4, help="Số luồng xử lý song song")
    parser.add_argument("--raw-ply", action="store_true", help="Giữ nguyên file .ply gốc, không nén sang .splat")
    parser.add_argument("--force", action="store_true", help="Nén lại và ghi đè cả file đã có trong staging / trên HF")

    parser.add_argument("--inspect-pano", action="store_true", help="Kiểm tra file mapping trong pano-head / .zip")
    parser.add_argument("--prepare", action="store_true", help="Chuẩn hóa và nén dữ liệu vào thư mục staging")
    parser.add_argument("--upload", action="store_true", help="Đẩy thư mục staging lên Hugging Face Dataset")
    parser.add_argument("--manifest-from-hf", action="store_true", help="Tạo data/manifest.json từ Hugging Face Dataset")
    parser.add_argument("--include-all-hf", action="store_true", help="Không lọc theo data/images/ cục bộ mà lấy toàn bộ file trên HF")
    parser.add_argument("--all", action="store_true", help="Chạy tuần tự: --prepare -> --upload -> --manifest-from-hf")

    args = parser.parse_args()

    if not any([args.inspect_pano, args.prepare, args.upload, args.manifest_from_hf, args.all]):
        parser.print_help()
        return

    only_models = {m.strip() for m in args.models.split(",") if m.strip()} or None

    if args.inspect_pano:
        inspect_pano_head(args.source)
    if args.prepare or args.all:
        prepare_staging(
            source_path=args.source,
            staging_path=args.staging,
            only_models=only_models,
            crf=args.crf,
            max_dim=args.max_dim,
            workers=args.workers,
            raw_ply=args.raw_ply,
            pano_map_path=args.pano_map,
            force=args.force,
        )
    if args.upload or args.all:
        upload_to_hf(
            args.staging,
            args.repo,
            workers=max(4, args.workers),
            only_models=only_models,
            force=args.force,
        )
    if args.manifest_from_hf or args.all:
        build_manifest_from_hf(args.repo, include_all_hf=args.include_all_hf)


if __name__ == "__main__":
    main()
