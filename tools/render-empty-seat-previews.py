"""Render deterministic vertical review exports from the event-driven motion assets."""
import argparse
import json
import math
import runpy
import subprocess
from pathlib import Path

import cv2
import numpy as np

production = runpy.run_path(str(Path(__file__).with_name("build-empty-seat-animation.py")))
encode = production["encode"]
FPS = production["FPS"]
ACTORS = production["ACTORS"]
DEMO_HOLD = 6.4


def load_motion(ffmpeg, directory, actor, counts):
    out = {}
    for key, count in counts.items():
        raw = subprocess.check_output([
            ffmpeg,"-hide_banner","-loglevel","error","-i",str(directory/f"{actor}_{key}.mp4"),
            "-an","-vf","scale=540:540:flags=lanczos","-pix_fmt","bgr24","-f","rawvideo","-",
        ])
        frames = np.frombuffer(raw,dtype=np.uint8).reshape(-1,540,540,3)
        if len(frames) != count:
            raise ValueError((actor, key, len(frames), count))
        out[key] = frames
    return out


def stages(timing, actor):
    offset = timing["offset"] if actor == "songaksi" else 0
    return [(phase,timing[phase]+(offset*.54 if phase=="wait" else offset*.46 if phase=="front" else 0))
            for phase in ("wait","appear","reveal","front","gaze","lean","inspect")]


def sample(motion, timing, chart, second):
    for phase, length in chart:
        if second<length:
            progress = second/length
            if phase == "wait":
                return None, 0
            if phase == "appear":
                return motion["reveal"][0], progress*progress*(3-2*progress)
            if phase == "front":
                return motion["reveal"][-1], 1
            frames = motion[phase]
            return frames[min(len(frames)-1,int(progress*len(frames)))], 1
        second -= length
    return motion["hold"][int(second*FPS)%len(motion["hold"])], 1


def blit(canvas, frame, size, center, opacity):
    if frame is None or opacity <= 0:
        return
    layer = cv2.resize(frame,(size,size),interpolation=cv2.INTER_CUBIC)
    if opacity < 1:
        layer = np.round(layer*opacity).astype(np.uint8)
    x, y = int(center[0]-size/2), int(center[1]-size/2)
    x2, y2 = min(x+size,canvas.shape[1]), min(y+size,canvas.shape[0])
    left, top = max(0,x), max(0,y)
    if left >= x2 or top >= y2:
        return
    region = canvas[top:y2,left:x2]
    np.maximum(region,layer[top-y:y2-y,left-x:x2-x],out=region)


def preview(ffmpeg, output, name, motions, timing):
    combined = len(motions)==2
    width, height = (1080,1920) if combined else (720,1280)
    charts = {who:stages(timing,who) for who in motions}
    exit_start = max(sum(value for _,value in chart) for chart in charts.values()) + DEMO_HOLD
    total = math.ceil((exit_start+timing["exit"]+.55)*FPS)
    exit_frames = {who:sample(motion,timing,charts[who],exit_start)[0] for who,motion in motions.items()}
    size = int(height*(.48 if combined else .82))
    centers = {"mongdal":(.21*width,.53*height),"songaksi":(.79*width,.53*height)} if combined else {
        who:(width/2,height/2) for who in motions}

    def frames():
        for index in range(total):
            second = index/FPS
            canvas = np.zeros((height,width,3),dtype=np.uint8)
            for who, motion in motions.items():
                if second<exit_start:
                    frame, opacity = sample(motion,timing,charts[who],second)
                else:
                    t = min(1,(second-exit_start)/timing["exit"])
                    frame, opacity = exit_frames[who], 1-t*t*(3-2*t)
                blit(canvas,frame,size,centers[who],opacity)
            yield canvas

    encode(ffmpeg,frames(),output/f"{name}_preview.mp4",width,height)
    return {"width":width,"height":height,"frames":total,"exit":exit_start,
            "stages":{who:[{"phase":key,"start":sum(v for _,v in chart[:index]),"duration":duration}
                           for index,(key,duration) in enumerate(chart)] for who,chart in charts.items()}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ffmpeg",required=True)
    parser.add_argument("--motion",type=Path,required=True)
    parser.add_argument("--review-sequence",type=Path,required=True)
    parser.add_argument("--output",type=Path,required=True)
    args=parser.parse_args()
    args.output.mkdir(parents=True,exist_ok=True)
    timing = json.loads(subprocess.check_output(["node","-e","console.log(JSON.stringify(require(process.argv[1]).defaults))",
                                                 str(args.review_sequence.resolve())]))
    frame_counts = json.loads((args.motion/"motion.json").read_text())
    results={}
    for actor in ACTORS:
        frames=load_motion(args.ffmpeg,args.motion,actor,frame_counts[actor])
        results[actor]=preview(args.ffmpeg,args.output,actor,{actor:frames},timing)
        print(f"{actor}: {results[actor]['frames']} portrait frames",flush=True)
        del frames
    motions={actor:load_motion(args.ffmpeg,args.motion,actor,frame_counts[actor]) for actor in ACTORS}
    results["combined"]=preview(args.ffmpeg,args.output,"combined",motions,timing)
    print(f"combined: {results['combined']['frames']} portrait frames",flush=True)
    (args.output/"preview_timing.json").write_text(json.dumps(results,indent=2)+"\n")


if __name__=="__main__":
    main()
