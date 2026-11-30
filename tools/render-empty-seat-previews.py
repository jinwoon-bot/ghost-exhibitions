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
SOURCE_FPS = production["FPS"]
OUTPUT_FPS = 60
ACTORS = production["ACTORS"]
DEMO_HOLD = 6.4
PLATE = 540
LEFT, RIGHT = 92, 448
X, Y = np.meshgrid(np.arange(RIGHT-LEFT,dtype=np.float32),np.arange(PLATE,dtype=np.float32))
cv2.setNumThreads(2)


class MotionFrames:
    def __init__(self, frames):
        self.frames=frames
        self.cached_pair=None
        self.maps=None
        self.solver=cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_FAST)
        self.reveal_clock=None

    def __len__(self):
        return len(self.frames)

    def reveal_position(self, progress):
        if self.reveal_clock is None:
            lumas=np.array([cv2.resize(cv2.cvtColor(frame[:,LEFT:RIGHT],cv2.COLOR_BGR2GRAY),
                                      (72,108),interpolation=cv2.INTER_AREA) for frame in self.frames],dtype=np.float32)
            activity=np.mean(np.abs(np.diff(lumas,axis=0)),axis=(1,2))
            smooth=np.convolve(np.pad(activity,(2,2),mode="edge"),[.10,.22,.36,.22,.10],mode="valid")
            typical=max(float(np.percentile(smooth,55)),.08)
            # Leave more time for the fast part of the cloth move without
            # letting one source frame introduce an isolated slow-down.
            cost=1+np.clip((smooth/typical-1)*.40,0,.75)
            clock=np.concatenate(([0],np.cumsum(cost)))
            self.reveal_clock=clock/clock[-1]
        return float(np.interp(progress,self.reveal_clock,np.arange(len(self.frames))))

    def sample(self, position, optical=True):
        index=min(int(position),len(self.frames)-1)
        fraction=position-index
        first=self.frames[index]
        if fraction<.001 or index==len(self.frames)-1:
            return first
        second=self.frames[index+1]
        if fraction>.999:
            return second
        if not optical:
            return cv2.addWeighted(first,1-fraction,second,fraction,0)
        a,b=(frame[:,LEFT:RIGHT] for frame in (first,second))
        if self.cached_pair!=index:
            self.cached_pair=index
            small=[cv2.resize(cv2.cvtColor(frame,cv2.COLOR_BGR2GRAY),(144,216),interpolation=cv2.INTER_AREA)
                   for frame in (a,b)]
            self.maps=None if np.array_equal(small[0],small[1]) else [
                self.motion(small[0],small[1]),self.motion(small[1],small[0])]
        if self.maps is None:
            return cv2.addWeighted(first,1-fraction,second,fraction,0)
        forward,backward=self.maps
        left=self.warp(a,forward,fraction)
        right=self.warp(b,backward,1-fraction)
        result=cv2.addWeighted(first,1-fraction,second,fraction,0)
        result[:,LEFT:RIGHT]=cv2.addWeighted(left,1-fraction,right,fraction,0)
        return result

    def motion(self, start, end):
        field=self.solver.calc(start,end,None)
        field=cv2.resize(field,(RIGHT-LEFT,PLATE),interpolation=cv2.INTER_LINEAR)
        field*=np.float32([(RIGHT-LEFT)/start.shape[1],PLATE/start.shape[0]])
        return np.clip(field,-18,18)

    @staticmethod
    def warp(frame, field, weight):
        return cv2.remap(frame,X-weight*field[:,:,0],Y-weight*field[:,:,1],cv2.INTER_LINEAR,
                         borderMode=cv2.BORDER_REPLICATE)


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
        out[key] = MotionFrames(frames)
    return out


def stages(timing, actor):
    offset = timing["offset"] if actor == "songaksi" else 0
    return [(phase,timing[phase]+(offset*.54 if phase=="wait" else offset*.46 if phase=="front" else 0))
            for phase in ("wait","appear","reveal","front","gaze","lean","inspect")]


def phase_progress(value,start_speed,end_speed):
    return value*(start_speed+value*(3-2*start_speed-end_speed+value*(start_speed+end_speed-2)))


def gaze_position(progress,length,last):
    # Make the brief change of takes slow enough to read, then join the
    # continuing head turn at a common speed rather than jumping speeds.
    lead=min(.175/length,.27)
    first_speed=1/lead
    rest_speed=(last-1)/(1-lead)
    join_speed=2*first_speed*rest_speed/(first_speed+rest_speed)
    if progress<lead:
        return phase_progress(progress/lead,.22,join_speed/first_speed)
    position=(progress-lead)/(1-lead)
    return 1+(last-1)*phase_progress(position,join_speed/rest_speed,.86)


def source_position(phase, progress, length, frames):
    last=len(frames)-1
    if phase=="reveal":
        return frames.reveal_position(phase_progress(progress,.68,.58))
    if phase=="gaze":
        return gaze_position(progress,length,last)
    if phase=="lean":
        progress=phase_progress(progress,.92,.66)
    elif phase=="inspect":
        progress=phase_progress(progress,.74,.10)
    return last*progress


def sample(motion, chart, second):
    for phase, length in chart:
        if second<length:
            progress = second/length
            if phase == "wait":
                return None, 0
            if phase == "appear":
                return motion["reveal"].frames[0], progress*progress*(3-2*progress)
            if phase == "front":
                return motion["reveal"].frames[-1], 1
            frames = motion[phase]
            return frames.sample(source_position(phase,progress,length,frames)), 1
        second -= length
    hold=motion["hold"]
    return hold.sample((second*SOURCE_FPS)%(len(hold)-1),optical=False), 1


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
    total = math.ceil((exit_start+timing["exit"]+.55)*OUTPUT_FPS)
    size = int(height*(.48 if combined else .82))
    centers = {"mongdal":(.21*width,.53*height),"songaksi":(.79*width,.53*height)} if combined else {
        who:(width/2,height/2) for who in motions}

    def frames():
        for index in range(total):
            second = index/OUTPUT_FPS
            canvas = np.zeros((height,width,3),dtype=np.uint8)
            exit_phase=min(1,max(0,(second-exit_start)/timing["exit"]))
            fade=1-exit_phase*exit_phase*(3-2*exit_phase)
            if fade>0:
                for who, motion in motions.items():
                    frame, opacity = sample(motion,charts[who],second)
                    blit(canvas,frame,size,centers[who],opacity*fade)
            yield canvas

    encode(ffmpeg,frames(),output/f"{name}_preview.mp4",width,height,frame_rate=OUTPUT_FPS)
    return {"width":width,"height":height,"fps":OUTPUT_FPS,"frames":total,"exit":exit_start,
            "stages":{who:[{"phase":key,"start":sum(v for _,v in chart[:index]),"duration":duration}
                           for index,(key,duration) in enumerate(chart)] for who,chart in charts.items()}}


def projection_clips(ffmpeg, directory, output, timing, frame_counts):
    """Bake the approved 60 fps motion into separate projectable plates."""
    entries={}
    for actor in ACTORS:
        plates=load_motion(ffmpeg,directory,actor,frame_counts[actor])
        for phase,plate in plates.items():
            duration=(len(plate)-1)/SOURCE_FPS if phase=="hold" else timing[phase]
            count=round(duration*OUTPUT_FPS)
            key=f"{actor}_{'breath_loop' if phase=='hold' else phase}"
            if phase=="hold":
                frames=(plate.sample(i*SOURCE_FPS/OUTPUT_FPS,optical=False) for i in range(count))
            else:
                frames=(plate.sample(source_position(phase,i/count,duration,plate)) for i in range(count))
            encode(ffmpeg,(cv2.resize(frame,(720,720),interpolation=cv2.INTER_CUBIC) for frame in frames),
                   output/f"{key}.mp4",frame_rate=OUTPUT_FPS,quality=16)
            entries[key]={"durationMs":round(1000*count/OUTPUT_FPS)}
            print(f"{key}: {count} projection frames",flush=True)
    return {"take":"center-gaze","fps":OUTPUT_FPS,"clips":entries}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ffmpeg",required=True)
    parser.add_argument("--motion",type=Path,required=True)
    parser.add_argument("--review-sequence",type=Path,required=True)
    parser.add_argument("--output",type=Path,required=True)
    mode=parser.add_mutually_exclusive_group()
    mode.add_argument("--combined-only",action="store_true")
    mode.add_argument("--projection-clips",action="store_true")
    args=parser.parse_args()
    args.output.mkdir(parents=True,exist_ok=True)
    timing = json.loads(subprocess.check_output(["node","-e","console.log(JSON.stringify(require(process.argv[1]).defaults))",
                                                 str(args.review_sequence.resolve())]))
    frame_counts = json.loads((args.motion/"motion.json").read_text())
    if args.projection_clips:
        manifest=projection_clips(args.ffmpeg,args.motion,args.output,timing,frame_counts)
        (args.output/"media.json").write_text(json.dumps(manifest,indent=2)+"\n")
        return
    results={}
    if not args.combined_only:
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
