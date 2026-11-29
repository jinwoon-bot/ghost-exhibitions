"""Offline production tool. The review and projection use only HTML, JS and MP4."""
import argparse
import json
import math
import subprocess
from pathlib import Path

import cv2
import numpy as np


SIZE = 720
FPS = 24
X, Y = np.meshgrid(np.arange(SIZE, dtype=np.float32), np.arange(SIZE, dtype=np.float32))
Xn, Yn = X / SIZE, Y / SIZE
ACTORS = ("mongdal", "songaksi")


def smooth(value):
    t = np.clip(value, 0, 1)
    return t * t * (3 - 2 * t)


def remap(frame, dx, dy):
    return cv2.remap(frame, X + dx, Y + dy, cv2.INTER_CUBIC, borderMode=cv2.BORDER_CONSTANT)


def black_plate(frame):
    # Remove compression haze in the empty surround without clipping detail in the costume.
    brightest = frame.max(axis=2)
    frame[(brightest <= 5) & ((Xn < .23) | (Xn > .77) | (Yn < .017) | (Yn > .985))] = 0
    return frame


def load_still(path):
    frame = cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_COLOR)
    if frame is None or frame.shape[0] != frame.shape[1]:
        raise ValueError(f"Expected a square reference: {path}")
    return black_plate(cv2.resize(frame, (SIZE, SIZE), interpolation=cv2.INTER_AREA))


def video_frames(ffmpeg, path, start, stop, framing="null"):
    command = [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-threads", "2", "-i", str(path),
        "-an", "-vf", f"trim=start_frame={start}:end_frame={stop},setpts=PTS-STARTPTS,{framing},scale={SIZE}:{SIZE}:flags=lanczos",
        "-f", "rawvideo", "-pix_fmt", "bgr24", "-",
    ]
    stream = subprocess.check_output(command)
    output = np.frombuffer(stream, dtype=np.uint8).reshape((-1, SIZE, SIZE, 3))
    if len(output) != stop - start:
        raise ValueError(f"{path} yielded {len(output)} frames, expected {stop-start}")
    return output


def encode(ffmpeg, frames, output, width=SIZE, height=SIZE):
    command = [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo",
        "-pixel_format", "bgr24", "-video_size", f"{width}x{height}", "-framerate", str(FPS), "-i", "-",
        "-an", "-c:v", "libx264", "-preset", "fast", "-crf", "17", "-threads", "4", "-pix_fmt", "yuv420p",
        "-g", "24", "-keyint_min", "12", "-movflags", "+faststart", str(output),
    ]
    with subprocess.Popen(command, stdin=subprocess.PIPE) as process:
        try:
            for frame in frames:
                process.stdin.write(np.ascontiguousarray(frame).tobytes())
        finally:
            process.stdin.close()
        if process.wait():
            raise RuntimeError(f"Encode failed: {output}")


def footmark(frame):
    mask = frame.max(axis=2)[int(SIZE * .81):, int(SIZE * .26):int(SIZE * .74)] > 24
    rows = np.flatnonzero(mask.sum(axis=1) > 12)
    bottom = rows[-1]
    _, columns = np.where(mask[max(0, bottom-22):bottom+1])
    return np.array([int(SIZE*.26) + np.median(columns), int(SIZE*.81) + bottom])


def registration(frame, reference):
    dx, dy = np.clip(footmark(reference)-footmark(frame), -19, 19)
    return np.float32([[1, 0, dx], [0, 1, dy]])


def aligned(frame, matrix):
    return black_plate(cv2.warpAffine(frame, matrix, (SIZE, SIZE), flags=cv2.INTER_CUBIC))


def flow(start, end):
    half = SIZE // 2
    left, right = [cv2.resize(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), (half, half), interpolation=cv2.INTER_AREA)
                   for frame in (start, end)]
    motion = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM).calc(left, right, None)
    return np.clip(cv2.resize(motion, (SIZE, SIZE), interpolation=cv2.INTER_CUBIC)*2, -142, 142)


def bridge(start, end, count, edge_width=.26):
    """Connect matching references by moving matching features before dissolving their residuals."""
    forward, backward = flow(start, end), flow(end, start)
    for index in range(count):
        if index == 0:
            yield start
        elif index == count - 1:
            yield end
        else:
            progress = float(smooth(index/(count-1)))
            before = remap(start, -forward[:,:,0]*progress, -forward[:,:,1]*progress)
            after = remap(end, -backward[:,:,0]*(1-progress), -backward[:,:,1]*(1-progress))
            # Favor one mapped source around poorly corresponding silhouette details.
            mismatch = np.max(cv2.absdiff(before, after), axis=2)
            bias = smooth((mismatch.astype(np.float32)-25)/70)
            edge_mix = float(smooth((progress-(1-edge_width)/2)/edge_width))
            weight = (progress*(1-bias)+edge_mix*bias)[:,:,None]
            yield black_plate(np.clip(before*(1-weight)+after*weight+.5, 0, 255).astype(np.uint8))


def blend_region(frame, anchor, factor):
    weight = np.broadcast_to(factor, (SIZE, SIZE))[:, :, None]
    return np.clip(frame.astype(np.float32)*weight+anchor*(1-weight)+.5, 0, 255).astype(np.uint8)


def mongdal_attention(ffmpeg, path, front):
    # User footage first leans the wrong way. Its later 5.21–5.83 s passage
    # shows the center-facing side. Transfer movement only, not face texture.
    samples = video_frames(ffmpeg, path, 125, 141, "pad=ih:ih:(ow-iw)/2:0:black")
    matrix = registration(samples[0], front)
    motion = flow(aligned(samples[0], matrix), aligned(samples[-1], matrix))
    attention = 1-smooth((Yn-.23)/.16)
    distance = (1-smooth((np.abs(Xn-.50)-.17)/.14))*attention
    return black_plate(remap(front, -motion[:,:,0]*distance, -motion[:,:,1]*distance))


def build_motion(actor, ffmpeg, inputs, output):
    bride = actor == "songaksi"
    covered, front, lean = [load_still(inputs / f"{actor}_{pose}.png") for pose in ("covered", "front", "lean")]
    lean = blend_region(lean, front, 1-smooth((Yn-.79)/.12))
    if bride:
        down = load_still(inputs / "songaksi_down.png")
        gaze = blend_region(aligned(down, registration(down, front)), front, 1-smooth((Yn-.24)/.13))
    else:
        gaze = mongdal_attention(ffmpeg, inputs / "mongdal_head_extra.mp4", front)

    for name, frame in {"covered":covered, "front":front, "gaze":gaze, "lean":lean}.items():
        cv2.imwrite(str(output / f"{actor}_{name}.png"), frame)

    # Retain the real hand, scroll and fabric motions. Stop each take once
    # the covering has descended and before unplanned movement or a reset.
    start, stop = (19, 107) if bride else (18, 91)
    raw = video_frames(ffmpeg, inputs / f"published/video_final/{actor}_reveal.mp4", start, stop)
    matrix = registration(raw[0], covered)
    reveal_lock = 1-smooth((Yn-.84)/.06)
    if bride:
        apron_edge = smooth((np.abs(Xn-.50)-.104)/.07)*smooth((Yn-.61)/.20)
        reveal_lock = np.minimum(reveal_lock,1-apron_edge)

    def shot(index):
        return blend_region(aligned(raw[index], matrix), covered, reveal_lock)

    def reveal():
        yield from bridge(covered, shot(0), 20 if bride else 10, .46 if bride else .26)
        for index in range(1, len(raw)-1):
            yield shot(index)
        yield from bridge(shot(-1), front, 15 if bride else 16)

    reveal_frames = len(raw)-2+(35 if bride else 26)
    encode(ffmpeg, reveal(), output / f"{actor}_reveal.mp4")
    del raw
    encode(ffmpeg, bridge(front, gaze, 35), output / f"{actor}_gaze.mp4")
    encode(ffmpeg, bridge(gaze, lean, 82), output / f"{actor}_lean.mp4")
    return {"reveal":reveal_frames, "gaze":35, "lean":82}


def breathing(actor, lean):
    count = 154 if actor == "mongdal" else 133
    torso = np.exp(-((Xn-.50)/.165)**2-((Yn-.39)/.115)**2)
    sleeves = (np.exp(-((Xn-.37)/.075)**2)+np.exp(-((Xn-.63)/.075)**2))*np.exp(-((Yn-.47)/.14)**2)
    fixed = smooth((Yn-.235)/.10)*(1-smooth((Yn-.57)/.16))
    for index in range(count):
        phase = math.tau * index / (count-1)
        rise = .5-.5*math.cos(phase)
        flutter = math.sin(phase)*rise
        yield black_plate(remap(lean, fixed*(Xn-.50)*(8*rise*torso+5*flutter*sleeves),
                                fixed*(1.5*rise*torso+.9*flutter*sleeves)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ffmpeg", required=True)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--actor", choices=(*ACTORS, "both"), default="both")
    parser.add_argument("--hold-only", action="store_true")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    data = {}
    manifest = args.output / "motion.json"
    if manifest.exists():
        data = json.loads(manifest.read_text(encoding="utf-8"))
    actors = ACTORS if args.actor == "both" else (args.actor,)
    for actor in actors:
        if args.hold_only:
            lean = load_still(args.output / f"{actor}_lean.png")
            encode(args.ffmpeg, breathing(actor, lean), args.output / f"{actor}_hold.mp4")
            data[actor]["hold"] = 154 if actor == "mongdal" else 133
        else:
            data[actor] = build_motion(actor, args.ffmpeg, args.input, args.output)
        print(f"{actor}: {data[actor]}", flush=True)
    manifest.write_text(json.dumps(data, indent=2)+"\n", encoding="utf-8")


if __name__ == "__main__":
    main()
