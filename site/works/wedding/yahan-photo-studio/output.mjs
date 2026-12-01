import {protectedStageInsets} from './studio-timeline.mjs';

export const outputViews = ['combined', 'left', 'right'];
export const demoViews = ['camera', 'beam', 'both'];
export const demoTitles = {camera:'관객 웹캠', beam:'빔 화면', both:'관객 + 빔'};
export const formats = {
  standard: [16, 9], classic: [4, 3], portrait: [9, 16], wide: [32, 9],
};
export const displayDefaults = {fit:'contain', mirror:false, brightness:100, zoom:100, x:0, y:0};

export function demoPanels(view,width,height){
  const full={x:0,y:0,width,height};
  if(view==='camera') return [{key:'camera',...full}];
  if(view==='beam') return [{key:'beam',...full}];
  if(view!=='both') return [];
  const gutter=Math.max(0,Math.min(Math.max(width,height)-2,Math.max(2,Math.round(Math.min(width,height)*.003))));
  if(width>=height){
    const mid=Math.floor((width-gutter)/2), start=mid+gutter;
    return [{key:'camera',...full,width:mid},{key:'beam',...full,x:start,width:width-start}];
  }
  const mid=Math.floor((height-gutter)/2), start=mid+gutter;
  return [{key:'camera',...full,height:mid},{key:'beam',...full,y:start,height:height-start}];
}

export function stageSize(format, quality) {
  const [x,y] = formats[format] ?? formats.standard;
  const h = {low:540, hd:720, full:1080}[quality] ?? 720;
  return {width:Math.round(h*x/y),height:h};
}

export function composition(view, sourceWidth, sourceHeight, width, height, settings, protect=false) {
  const half=Math.floor(sourceWidth/2);
  const sw = view === 'combined' ? sourceWidth : view==='right' ? sourceWidth-half : half;
  const sx = view === 'right' ? half : 0;
  const requestedScale = (settings.fit === 'cover' ? Math.max : Math.min)(width/sw,height/sourceHeight)*settings.zoom/100;
  const safeX=sw*protectedStageInsets.x, safeTop=sourceHeight*protectedStageInsets.top, safeBottom=sourceHeight*(1-protectedStageInsets.bottom);
  const scale=protect?Math.min(requestedScale,width/(sw-2*safeX),height/(safeBottom-safeTop)):requestedScale;
  const dw = sw*scale, dh = sourceHeight*scale;
  const dx=(width-dw)/2+settings.x*width/100, dy=(height-dh)/2+settings.y*height/100;
  return {sx,sy:0,sw,sh:sourceHeight,
    dx:protect?Math.max(-safeX*scale,Math.min(width-(sw-safeX)*scale,dx)):dx,
    dy:protect?Math.max(-safeTop*scale,Math.min(height-safeBottom*scale,dy)):dy,dw,dh};
}

export class OutputRegistry {
  constructor(lifetime=2100) {
    this.lifetime=lifetime;
    this.windows=new Map();
  }

  receive(view, popup, at) {
    if(!outputViews.includes(view)) return false;
    const previous=this.windows.get(view);
    if(previous?.popup===popup) previous.at=at;
    else this.windows.set(view,{popup,at});
    return true;
  }

  online(at) {
    const live=[];
    for(const [view,client] of this.windows) {
      if(client.popup.closed || at-client.at>this.lifetime) this.windows.delete(view);
      else live.push(view);
    }
    return live;
  }

  ready(mode, at) {
    const live=this.online(at);
    return mode==='pair' ? live.includes('left') && live.includes('right') : live.includes('combined');
  }
}

export function allowAutomatic({armed, blackout, guide, rehearsal, outputReady}) {
  return Boolean(armed && !blackout && !guide && (rehearsal || outputReady));
}
