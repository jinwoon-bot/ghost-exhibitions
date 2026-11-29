export const cameraAngles=['auto','high','eye','low','side'];
const groups={head:[0],shoulders:[11,12],hips:[23,24],knees:[25,26],feet:[27,28]};
const angleWeights={auto:[1,1.4,1.6,1,.8],high:[1.5,1.7,1.2,.65,.45],eye:[1,1.4,1.6,1,.85],
  low:[.55,1.05,1.4,1.45,1.2],side:[.90,1.45,1.6,1.15,.85]};
const round=value=>Math.round(value*1000)/1000;
const bounded=(value,min,max)=>Number.isFinite(value)&&value>=min&&value<=max;
const clamp01=value=>Math.max(0,Math.min(1,value));
const median=values=>values.sort((a,b)=>a-b)[Math.floor(values.length/2)];

export function seatFeatures(points,roi) {
  const features={};
  for(const [key,indices] of Object.entries(groups)){
    const visible=indices.map(index=>points[index]).filter(p=>p&&p.visibility>=.35&&Number.isFinite(p.x)&&Number.isFinite(p.y));
    if(!visible.length)continue;
    const mean=key=>visible.reduce((sum,p)=>sum+p[key],0)/visible.length;
    features[key]={x:round((mean('x')-roi.x)/roi.w),y:round((mean('y')-roi.y)/roi.h),quality:round(mean('visibility')*(visible.length===indices.length?1:.72))};
  }
  return features;
}

export function insideChair(features) {
  const core=[features.head,features.shoulders,features.hips].filter(Boolean);
  return core.filter(item=>item.x>=-.10&&item.x<=1.10&&item.y>=-.10&&item.y<=1.12).length>=2;
}

export function featureSimilarity(sample,reference,angle='auto') {
  const weights=angleWeights[angle]??angleWeights.auto;
  let total=0,error=0,matched=0;
  for(const [index,key] of Object.keys(groups).entries()){
    const a=sample?.[key],b=reference?.[key];
    if(!a||!b)continue;
    const weight=weights[index]*Math.min(a.quality,b.quality);
    const offsetX=Math.max(0,Math.abs(a.x-b.x)-.04);
    const offsetY=Math.max(0,Math.abs(a.y-b.y)-.035);
    error+=weight*Math.hypot(offsetX*1.7,offsetY*2.6);
    total+=weight;matched++;
  }
  if(matched<2||!(sample?.shoulders&&reference?.shoulders||sample?.hips&&reference?.hips)||total<.45)return null;
  return clamp01(1-error/total);
}

export function referenceScore(features,reference,foreground,roi,angle) {
  const similarity=featureSimilarity(features,reference?.features,angle);
  if(similarity===null||!foreground.evidenceBox)return null;
  const {center,top,height,width}=relativeBox(foreground.evidenceBox,roi);
  const saved=reference.foreground;
  const shape=clamp01(1-(Math.abs(center-saved.center)*1.6+Math.abs(top-saved.top)+Math.abs(height-saved.height)*.65+Math.abs(width-saved.width)*.45));
  return {similarity,shape,score:.82*similarity+.18*shape};
}

function relativeBox(box,roi) {
  return {center:clamp01((box.x+box.width/2-roi.x)/roi.w),top:clamp01((box.y-roi.y)/roi.h),
    height:clamp01(box.height/roi.h),width:clamp01(box.width/roi.w)};
}

export function seatedSample(person,frame,roi) {
  if(!person?.inChair||!insideChair(person.features)||!frame?.evidenceBox||frame.suspended||frame.coverage<.035||!Number.isFinite(frame.brightness))return null;
  const box=relativeBox(frame.evidenceBox,roi);
  const anchor=person.features.hips??person.features.shoulders;
  if(!anchor||Math.abs(anchor.x-box.center)>.48)return null;
  return {features:person.features,foreground:{...box,
    coverage:frame.coverage,brightness:frame.brightness}};
}

export function buildSeatReference(samples,geometry) {
  if(samples.length<6||samples.at(-1).at-samples[0].at<2000)return null;
  const features={};
  for(const key of Object.keys(groups)){
    const seen=samples.map(sample=>sample.features[key]).filter(Boolean);
    if(seen.length<samples.length*.60)continue;
    features[key]=Object.fromEntries(['x','y','quality'].map(axis=>[axis,round(median(seen.map(item=>item[axis])))]));
  }
  if(!insideChair(features)||samples.some(sample=>(featureSimilarity(sample.features,features)??0)<.72))return null;
  const foreground=Object.fromEntries(['center','top','height','width','coverage','brightness'].map(key=>[key,round(median(samples.map(item=>item.foreground[key])))]));
  if(samples.some(item=>Math.abs(item.foreground.center-foreground.center)>.24||
    Math.abs(item.foreground.coverage-foreground.coverage)>.24||Math.abs(item.foreground.brightness-foreground.brightness)>24))return null;
  return normalizeSeatReference({features,foreground,...geometry},geometry.roi);
}

export function normalizeSeatReference(value,key) {
  if(!value||value.roi!==key||!Number.isInteger(value.width)||!Number.isInteger(value.height)||
     !bounded(value.width,160,7680)||!bounded(value.height,120,4320)||!bounded(value.width/value.height,.35,4))return null;
  const features={};
  for(const key of Object.keys(groups)){
    const p=value.features?.[key];
    if(p&&bounded(p.x,-2,3)&&bounded(p.y,-2,3)&&bounded(p.quality,.2,1))features[key]={x:p.x,y:p.y,quality:p.quality};
  }
  if(!insideChair(features)||!(features.shoulders||features.hips))return null;
  const f=value.foreground;
  if(!f||!['center','top','height','width','coverage'].every(key=>bounded(f[key],0,1))||!bounded(f.brightness,0,255)||f.coverage<.035)return null;
  return {roi:key,width:value.width,height:value.height,features,foreground:{center:f.center,top:f.top,height:f.height,width:f.width,coverage:f.coverage,brightness:f.brightness}};
}

export function matchesCamera(reference,{roi,width,height}) {
  return Boolean(reference&&reference.roi===roi&&reference.width===width&&reference.height===height);
}
