"""Write the sampler pack's meshes (public/packs/sampler/*.glb): a checkers board and a pawn.

Plain glTF 2.0 binaries, +Y up, metres, built from code so the pack has no outside art.
Run: uv run tools/make-sampler.py
"""
import json
import math
import struct
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "public/packs/sampler"


def glb(prims, path):
    """prims: list of (positions, normals, indices, rgba) -> one mesh, one material per primitive."""
    blob = bytearray()
    views, accessors, materials, gprims = [], [], [], []

    def add(data: bytes, target):
        while len(blob) % 4:
            blob.append(0)
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(data), "target": target})
        blob.extend(data)
        return len(views) - 1

    for pos, nrm, idx, rgba in prims:
        lo = [min(p[i] for p in pos) for i in range(3)]
        hi = [max(p[i] for p in pos) for i in range(3)]
        pv = add(b"".join(struct.pack("<3f", *p) for p in pos), 34962)
        nv = add(b"".join(struct.pack("<3f", *n) for n in nrm), 34962)
        iv = add(b"".join(struct.pack("<I", i) for i in idx), 34963)
        accessors += [
            {"bufferView": pv, "componentType": 5126, "count": len(pos), "type": "VEC3", "min": lo, "max": hi},
            {"bufferView": nv, "componentType": 5126, "count": len(nrm), "type": "VEC3"},
            {"bufferView": iv, "componentType": 5125, "count": len(idx), "type": "SCALAR"},
        ]
        a = len(accessors) - 3
        materials.append({"pbrMetallicRoughness": {"baseColorFactor": rgba, "metallicFactor": 0, "roughnessFactor": 0.5}})
        gprims.append({"attributes": {"POSITION": a, "NORMAL": a + 1}, "indices": a + 2, "material": len(materials) - 1})
    while len(blob) % 4:
        blob.append(0)
    doc = {
        "asset": {"version": "2.0", "generator": "deckard-web tools/make-sampler.py"},
        "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": gprims}], "materials": materials,
        "buffers": [{"byteLength": len(blob)}], "bufferViews": views, "accessors": accessors,
    }
    js = json.dumps(doc, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    out = struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(blob))
    out += struct.pack("<II", len(js), 0x4E4F534A) + js + struct.pack("<II", len(blob), 0x004E4942) + bytes(blob)
    path.write_bytes(out)
    print(path.name, len(out), "bytes")


def box(x0, y0, z0, x1, y1, z1, acc):
    """Append an axis-aligned box (flat-shaded) to acc = (pos, nrm, idx)."""
    pos, nrm, idx = acc
    faces = [
        ((1, 0, 0), [(x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1)]),
        ((-1, 0, 0), [(x0, y0, z1), (x0, y1, z1), (x0, y1, z0), (x0, y0, z0)]),
        ((0, 1, 0), [(x0, y1, z1), (x1, y1, z1), (x1, y1, z0), (x0, y1, z0)]),
        ((0, -1, 0), [(x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1)]),
        ((0, 0, 1), [(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]),
        ((0, 0, -1), [(x1, y0, z0), (x0, y0, z0), (x0, y1, z0), (x1, y1, z0)]),
    ]
    for n, quad in faces:
        b = len(pos)
        pos += quad
        nrm += [n] * 4
        idx += [b, b + 1, b + 2, b, b + 2, b + 3]


def board():
    sq, n, border, t = 0.04, 8, 0.012, 0.012
    half = sq * n / 2
    frame = ([], [], [])
    box(-half - border, 0, -half - border, half + border, t - 0.0005, half + border, frame)
    light, dark = ([], [], []), ([], [], [])
    for r in range(n):
        for c in range(n):
            x0, z0 = -half + c * sq, -half + r * sq
            box(x0, t - 0.001, z0, x0 + sq, t, z0 + sq, dark if (r + c) % 2 else light)
    glb([(*frame, [0.25, 0.14, 0.07, 1]), (*light, [0.86, 0.78, 0.62, 1]), (*dark, [0.18, 0.12, 0.08, 1])], OUT / "board.glb")


def pawn():
    r, h, seg = 0.011, 0.034, 28
    prof = [(0, 0), (r, 0), (r, h * 0.08), (r * 0.62, h * 0.16), (r * 0.36, h * 0.5), (r * 0.55, h * 0.58), (r * 0.3, h * 0.64)]
    prof += [(math.cos(a) * r * 0.5, h * 0.82 + math.sin(a) * h * 0.18) for a in [-math.pi / 2 + i / 10 * math.pi for i in range(11)]]
    pos, nrm, idx = [], [], []
    for i, (pr, py) in enumerate(prof):
        # Profile normal from neighbours (perpendicular to the profile's tangent).
        a, b = prof[max(i - 1, 0)], prof[min(i + 1, len(prof) - 1)]
        tx, ty = b[0] - a[0], b[1] - a[1]
        ln = math.hypot(tx, ty) or 1
        nr, ny = ty / ln, -tx / ln
        for s in range(seg + 1):
            th = s / seg * 2 * math.pi
            pos.append((pr * math.cos(th), py, pr * math.sin(th)))
            nrm.append((nr * math.cos(th), ny, nr * math.sin(th)))
    for i in range(len(prof) - 1):
        for s in range(seg):
            a, b = i * (seg + 1) + s, (i + 1) * (seg + 1) + s
            idx += [a, b, a + 1, a + 1, b, b + 1]
    glb([(pos, nrm, idx, [0.93, 0.9, 0.84, 1])], OUT / "pawn.glb")


board()
pawn()
