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
    # Leave the portrait within a clean surround, including the lower outer corners.
    frame[(Xn < .12) | (Xn > .88) | ((Yn > .96) & ((Xn < .30) | (Xn > .70)))] = 0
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


def encode(ffmpeg, frames, output, width=SIZE, height=SIZE, quality=17, frame_rate=FPS):
    command = [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo",
        "-pixel_format", "bgr24", "-video_size", f"{width}x{height}", "-framerate", str(frame_rate), "-i", "-",
        "-an", "-c:v", "libx264", "-preset", "fast", "-crf", str(quality), "-threads", "4", "-pix_fmt", "yuv420p",
        "-g", str(frame_rate), "-keyint_min", str(frame_rate//2), "-movflags", "+faststart", str(output),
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


def blend_region(frame, anchor, factor):
    weight = np.broadcast_to(factor, (SIZE, SIZE))[:, :, None]
    return np.clip(frame.astype(np.float32)*weight+anchor*(1-weight)+.5, 0, 255).astype(np.uint8)


def portrait_thumb(frame):
    return cv2.resize(frame,(144,144),interpolation=cv2.INTER_AREA).astype(np.float32)


def choose_join(reveal, attention, reference, min_reveal, options):
    """Find two frontal frames with matching face, sleeves, and prop before cutting."""
    weights=np.full((144,144,1),.22,dtype=np.float32)
    weights[12:38,53:91]=2.6
    weights[36:83,45:98]=1.4
    weights[81:119,36:108]=.70
    def matched(frame):
        return portrait_thumb(aligned(frame,registration(frame,reference)))
    ending={index:matched(reveal[index]) for index in range(min_reveal,len(reveal))}
    beginning={index:matched(attention[index]) for index in options}
    return min(((i,j) for i in ending for j in beginning),
               key=lambda pair:float(np.mean(np.abs(ending[pair[0]]-beginning[pair[1]])*weights))
               + .012*(pair[0]-min_reveal) + .010*(pair[1]-options.start))


def scroll_shift(previous, registered):
    """Register the fabric and both hands as one object across the frontal cut."""
    before,after=(cv2.cvtColor(frame,cv2.COLOR_BGR2GRAY) for frame in (previous,registered))
    window=after[305:426,279:439]
    template=before[340:384,304:414]
    correlation=cv2.matchTemplate(window,template,cv2.TM_CCOEFF_NORMED)
    _,score,_,(x,y)=cv2.minMaxLoc(correlation)
    if score<.72:
        return 0,0
    mask=(1-smooth((np.abs(Xn-.50)-.12)/.10))*smooth((Yn-.38)/.078)*(1-smooth((Yn-.58)/.11))
    return (x-25)*mask,(y-35)*mask


def stabilize_incoming(previous, frames, count=9, match_scroll=False):
    """Short single-layer registration at the join. Each moving face comes from one take."""
    first=frames[0]
    displacement=cv2.GaussianBlur(flow(previous,first),(0,0),3.5)
    motion_limit=1-smooth((Yn-.76)/.15)
    dx,dy=(np.clip(displacement[:,:,axis],-23,23)*motion_limit for axis in (0,1))
    registered=remap(first,dx,dy)
    if match_scroll:
        cloth_x,cloth_y=scroll_shift(previous,registered)
        dx+=cloth_x
        dy+=cloth_y
        registered=remap(first,dx,dy)
    gap=previous.astype(np.float32)-registered.astype(np.float32)
    # Ease exposure at the cut. Only the costume gets the shorter tonal patch.
    # Face and ornaments retain the incoming take's pixels throughout.
    light=cv2.GaussianBlur(gap,(0,0),19)
    light=np.clip(light,-12,12)
    cloth_tone=np.clip(cv2.GaussianBlur(gap,(0,0),5)-light,-23,23)
    cloth_tone*=smooth((Yn-.23)/.13)[:,:,None]
    for index, frame in enumerate(frames):
        if index>=count:
            yield frame
            continue
        strength=float(1-smooth(index/count))
        detail=float(1-smooth(index/4))
        corrected=remap(frame,dx*strength,dy*strength)
        yield black_plate(np.clip(corrected+light*strength+cloth_tone*detail+.5,0,255).astype(np.uint8))


def lengthen_ends(frames, leading, trailing):
    return [frames[0]]*leading + frames + [frames[-1]]*trailing


def soften_short_look(frames, count):
    """Slow an uninterrupted take, interpolating only between adjacent source frames."""
    for step in range(count):
        index=step/(count-1)*(len(frames)-1)
        before=int(index)
        after=min(before+1,len(frames)-1)
        fraction=index-before
        yield cv2.addWeighted(frames[before],1-fraction,frames[after],fraction,0)


def songaksi_inward_gaze(frame, source_index):
    """Use the original face texture and bias the turn toward the lower left."""
    first_turn=.71*float(smooth((source_index-62)/35))
    second_turn=.29*float(smooth((source_index-105)/20))
    turn=first_turn+second_turn
    if turn==0:
        return frame
    # Full-resolution positions in the fixed, aligned Songaksi take.
    track=np.array([(62,331,104),(77,309,106),(85,292,111),(94,276,119),
                    (106,265,130),(116,255,139),(125,257,149)])
    face_x,face_y=(float(np.interp(source_index,track[:,0],track[:,axis])) for axis in (1,2))
    across=(X-face_x)/35
    down=(Y-face_y)/40
    features=np.exp(-((across-.13)**2+((down+.13)*1.05)**2)*1.37)
    head=(1-smooth((np.abs(X-face_x-6)-30)/42))*(1-smooth((Y-face_y+1)/55))
    # Move the eyes/nose more than the ear-side contour to suggest turning.
    # The original black eye sockets and carved texture remain in the image.
    dx=turn*(3.9*head+11.1*features)
    dy=-turn*(2.0*head+5.0*features)
    return black_plate(remap(frame,dx,dy))


def mongdal_follow_through(frame, progress):
    """Let the upper body follow after the original downward look has begun."""
    flex=float(smooth((progress-.31)/.69))
    if flex==0:
        return frame
    angle=math.radians(5.5*flex)
    x,y=X-366,Y-401
    upper=1-smooth((Yn-.43)/.22)
    dx=upper*(x*(math.cos(angle)-1)+y*math.sin(angle))
    dy=upper*(-x*math.sin(angle)+y*(math.cos(angle)-1)-10.5*flex)
    return black_plate(remap(frame,dx,dy))


def build_motion(actor, ffmpeg, inputs, output):
    bride = actor == "songaksi"
    reference=load_still(inputs / f"{actor}_front.png")
    assets=inputs / "published/video_final"
    reveal_start,reveal_stop=(31,151) if bride else (23,92)
    reveal=video_frames(ffmpeg, assets / f"{actor}_reveal.mp4", reveal_start, reveal_stop)
    if bride:
        look_start,split,lean_end,look_stop=(52,77,106,126)
        attention=video_frames(ffmpeg,assets/"songaksi_lean.mp4",look_start,look_stop)
    else:
        # The first half leans away from the chair. Use the real return to front
        # and the continuous inward move from the supplied portrait take.
        look_start,split,lean_end,look_stop=(123,148,180,190)
        attention=video_frames(ffmpeg,inputs/"mongdal_head_extra.mp4",look_start,look_stop,
                               "pad=ih:ih:(ow-iw)/2:0:black")
    minimum=(127 if bride else 87)-reveal_start
    left,right=choose_join(reveal,attention,reference,minimum,range(0,9))
    reveal_alignment=registration(reveal[left],reference)
    look_alignment=registration(attention[right],reference)
    ground=aligned(reveal[left],reveal_alignment)
    foot_lock=1-smooth((Yn-.84)/.095)
    reveal_frames=[blend_region(aligned(frame,reveal_alignment),ground,foot_lock) for frame in reveal[:left+1]]
    look_frames=[blend_region(aligned(frame,look_alignment),ground,foot_lock) for frame in attention[right:]]
    look_frames=list(stabilize_incoming(reveal_frames[-1],look_frames,match_scroll=not bride))
    if bride:
        look_frames=[songaksi_inward_gaze(frame,look_start+right+index) for index,frame in enumerate(look_frames)]
    boundary=max(3,split-look_start-right)
    lean_cut=lean_end-look_start-right
    second_look=list(soften_short_look(look_frames[lean_cut:],22))
    if not bride:
        second_look=[mongdal_follow_through(frame,index/(len(second_look)-1)) for index,frame in enumerate(second_look)]
    clips={
        "reveal":lengthen_ends(reveal_frames,1,2),
        "gaze":[reveal_frames[-1]]+look_frames[:boundary+1],
        "lean":look_frames[boundary:lean_cut+1],
        "inspect":second_look,
    }
    anchors={"covered":clips["reveal"][0],"front":clips["reveal"][-1],
             "gaze":clips["gaze"][-1],"lean":clips["lean"][-1],"inspect":clips["inspect"][-1]}
    for name,frame in anchors.items():
        cv2.imwrite(str(output / f"{actor}_{name}.png"),frame)
    for name,frames in clips.items():
        encode(ffmpeg,frames,output / f"{actor}_{name}.mp4",quality=15)
    print(f"{actor} source join {(reveal_start+left)/FPS:.3f}s -> {(look_start+right)/FPS:.3f}s",flush=True)
    return {name:len(frames) for name,frames in clips.items()}


def breath_frames(actor):
    return 89 if actor == "mongdal" else 101


def breath_envelope(position, delay=0):
    elapsed=min(1,max(0,(position-delay)/(1-delay)))
    # A short inhale, followed by a longer release.
    span=elapsed/.36 if elapsed<.36 else (1-elapsed)/.64
    return float(smooth(span))


def breathing(actor, pose):
    count=breath_frames(actor)
    axis=.56 if actor=="mongdal" else .445
    chest=np.exp(-((Xn-axis)/.18)**2-((Yn-.36)/.13)**2)
    shoulders=np.exp(-((Yn-.323)/.076)**2)*(
        np.exp(-((Xn-axis+.107)/.064)**2)+np.exp(-((Xn-axis-.104)/.068)**2))
    left_sleeve=np.exp(-((Xn-axis+.158)/.070)**2-((Yn-.47)/.145)**2)
    right_sleeve=np.exp(-((Xn-axis-.139)/.071)**2-((Yn-.505)/.152)**2)
    # Keep the downward gaze, hands around the prop and planted feet stable.
    upper=smooth((Yn-.258)/.083)*(1-smooth((Yn-.555)/.14))
    cloth=smooth((Yn-.342)/.108)*(1-smooth((Yn-.62)/.12))
    grip=np.exp(-((Xn-axis)/.135)**2-((Yn-.49)/.081)**2)
    upper=upper*(1-.74*grip)
    for index in range(count):
        position=index/(count-1)
        inhale=breath_envelope(position)
        fabric_left=breath_envelope(position,.075)*left_sleeve
        fabric_right=breath_envelope(position,.12)*right_sleeve
        dx=-47*(Xn-axis)*chest*upper*inhale+cloth*(6.0*fabric_left-5.6*fabric_right)
        dy=(8.0*chest+4.8*shoulders)*upper*inhale+cloth*(3.0*fabric_left+3.3*fabric_right)
        yield black_plate(remap(pose,dx,dy))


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
            pose=load_still(args.output / f"{actor}_inspect.png")
            encode(args.ffmpeg, breathing(actor, pose), args.output / f"{actor}_hold.mp4",quality=15)
            data[actor]["hold"]=breath_frames(actor)
        else:
            data[actor] = build_motion(actor, args.ffmpeg, args.input, args.output)
        print(f"{actor}: {data[actor]}", flush=True)
    manifest.write_text(json.dumps(data, indent=2)+"\n", encoding="utf-8")


if __name__ == "__main__":
    main()
