import {actors} from './core.mjs';

export async function verifyAnchors(media) {
  const paths=Object.values(media.anchors??{}).flatMap(Object.values);
  const result=await Promise.allSettled(paths.map(async path=>{
    const image=new Image();
    image.src=path;
    await image.decode();
    if(image.naturalWidth!==720||image.naturalHeight!==720)throw Error('정지 프레임 규격 불일치');
  }));
  return paths.filter((_,index)=>result[index].status==='rejected');
}

export function mediaError(video) {
  const problem={1:'재생 요청 취소',2:'동영상 수신 실패',3:'동영상 디코딩 실패',4:'지원하지 않는 MP4 또는 파일 경로 오류'}[video.error?.code];
  return [problem,video.error?.message].filter(Boolean).join(' · ') || '동영상 오류';
}

function waitFor(video, signal, events, ready, start) {
  return new Promise((resolve,reject)=>{
    const watch=[...events,'error'];
    const clean=()=>{
      for(const event of watch)video.removeEventListener(event,check);
      signal.removeEventListener('abort',cancel);
      clearInterval(poll);
    };
    const end=error=>{clean();error?reject(error):resolve();};
    const cancel=()=>end(signal.reason);
    const check=()=>{
      if(video.error)end(Error(mediaError(video)));
      else if(ready())end();
    };
    for(const event of watch)video.addEventListener(event,check);
    signal.addEventListener('abort',cancel,{once:true});
    const poll=setInterval(check,80);
    if(signal.aborted){cancel();return;}
    try{start?.();check();}catch(error){end(error);}
  });
}

async function verifyClip(video,clip) {
  const abort=new AbortController();
  let phase='재생 시작';
  const timeout=setTimeout(()=>abort.abort(Error(`${phase} 시간 초과 · readyState ${video.readyState}, networkState ${video.networkState}`)),10000);
  const ready=(events,check,start)=>waitFor(video,abort.signal,events,check,start);
  const play=()=>video.play().catch(error=>abort.abort(Error(`${phase} 실패 · ${error.name}: ${error.message}`)));
  try{
    await ready(['loadedmetadata','loadeddata','canplay','playing'],()=>video.readyState>=2,()=>{
      video.src=clip.url;
      video.load();
      play();
    });
    if(video.videoWidth!==720 || video.videoHeight!==720 || Math.abs(video.duration*1000-clip.duration)>150){
      throw Error(`영상 규격 불일치 · ${video.videoWidth}×${video.videoHeight}, ${video.duration.toFixed(2)}초`);
    }
    phase='프레임 재생';
    const rendered=()=>video.getVideoPlaybackQuality?.().totalVideoFrames??0;
    const first=rendered();
    await ready(['timeupdate','playing','canplay'],()=>video.currentTime>.12&&rendered()>first);
    video.pause();
    phase='영상 탐색';
    const target=video.duration*.63;
    await ready(['seeked','loadeddata','canplay'],()=>!video.seeking&&Math.abs(video.currentTime-target)<.10&&video.readyState>=2,()=>{video.currentTime=target;});
    phase='영상 재개';
    const sought=rendered();
    await ready(['playing','timeupdate'],()=>!video.paused&&video.currentTime>target+.12&&rendered()>sought,play);
    return `${video.videoWidth}×${video.videoHeight} · ${video.duration.toFixed(2)}초 · 재생·탐색 확인`;
  } finally {
    clearTimeout(timeout);
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}

export async function verifyMedia(media, onResult) {
  const video=document.createElement('video');
  video.className='media-probe';
  video.setAttribute('aria-hidden','true');
  video.muted=true;
  video.playsInline=true;
  video.preload='auto';
  document.body.append(video);
  const results=[];
  try{
    for(const actor of actors){
      for(const kind of media.kinds){
        const name=`${actor}_${kind}`,clip=media.clips[actor][kind];
        let result={name,status:'missing',info:'미등록'};
        if(clip){
          try{result={name,status:'ready',info:await verifyClip(video,clip)};}
          catch(error){result={name,status:'error',info:error.message};}
        }
        results.push(result);
        onResult?.(result);
      }
    }
  } finally {video.remove();}
  return results;
}
