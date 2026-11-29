let landmarker;
const resource = path => new URL(`../../../shared/mediapipe/${path}`, self.location.href).href;
const crop=new OffscreenCanvas(1,1);
const cropContext=crop.getContext('2d');

function inspect(bitmap,roi) {
  const x0=Math.max(0,roi.x-roi.w*.40),y0=Math.max(0,roi.y-roi.h*.24);
  const x1=Math.min(1,roi.x+roi.w*1.40),y1=Math.min(1,roi.y+roi.h*1.30);
  const width=bitmap.width*(x1-x0),height=bitmap.height*(y1-y0);
  const ratio=Math.min(1,400/Math.max(width,height));
  const w=Math.max(1,Math.round(width*ratio)),h=Math.max(1,Math.round(height*ratio));
  if(crop.width!==w||crop.height!==h){crop.width=w;crop.height=h;}
  cropContext.drawImage(bitmap,x0*bitmap.width,y0*bitmap.height,width,height,0,0,w,h);
  const local=self.light.prepare(crop);
  let nearby;
  if(!local.unusable){
    const result=landmarker.detect(local.input);
    if(result.landmarks.length){
      nearby={method:'chair',unusable:false,worlds:result.worldLandmarks,
        poses:result.landmarks.map(person=>person.map(p=>({...p,x:x0+p.x*(x1-x0),y:y0+p.y*(y1-y0),z:p.z*(x1-x0)})))};
      if(nearby.poses.some(person=>[0,11,12,23,24].some(i=>{
        const point=person[i];
        return point&&point.visibility>=.38&&point.x>=roi.x&&point.x<=roi.x+roi.w&&point.y>=roi.y&&point.y<=roi.y+roi.h;
      })))return nearby;
    }
  }
  const full=self.light.prepare(bitmap);
  const result=full.unusable?null:landmarker.detect(full.input);
  if(nearby&&!result?.landmarks.length)return nearby;
  return {method:'frame',unusable:local.unusable&&full.unusable,poses:result?.landmarks??[],worlds:result?.worldLandmarks??[]};
}

self.onmessage = async ({data}) => {
  if (data.type === 'init') {
    try {
      const {CameraLight} = await import('../lib/camera-light.mjs');
      self.light = new CameraLight();
      importScripts(resource('vendor/vision_bundle.js'));
      const vision = self.Vision || self.vision;
      const files = await vision.FilesetResolver.forVisionTasks(resource('vendor/wasm'));
      landmarker = await vision.PoseLandmarker.createFromOptions(files, {
        baseOptions: {modelAssetPath: resource('models/pose_landmarker_lite.task'), delegate: 'CPU'},
        runningMode: 'IMAGE', numPoses: 3, minPoseDetectionConfidence: .38,
        minPosePresenceConfidence: .38, minTrackingConfidence: .40,
      });
      self.postMessage({type: 'ready'});
    } catch (error) {
      self.postMessage({type: 'error', message: error.message});
    }
    return;
  }
  if (data.type === 'frame') {
    const started = performance.now();
    try {
      const result=inspect(data.bitmap,data.roi);
      self.postMessage({type:'pose',source:data.source,...result,inferenceMs:result.unusable?null:performance.now()-started});
    } catch (error) {
      self.postMessage({type: 'frame-error', message: error.message});
    } finally {
      data.bitmap.close();
    }
  }
};
