import {paintQRCode} from './photo-share.mjs';

const serif='"Noto Serif KR","Nanum Myeongjo","Batang",serif';
let frameArt;
export const printFrameReady=typeof Image==='undefined' ? Promise.resolve() : (() => {
  const image=new Image();
  image.src=new URL('./assets/wedding-print-frame.png',import.meta.url);
  return image.decode().then(()=>{frameArt=image;}).catch(error=>console.error('혼례 인화지 에셋을 불러오지 못했습니다.',error));
})();

export function printGeometry(width,height,photoWidth,photoHeight,withQRCode=false){
  const unit=Math.min(width,height);
  const border=unit*.024, footer=unit*.094;
  const ratio=Math.min(width*.86/photoWidth,height*(withQRCode ? .65 : .79)/photoHeight);
  const imageWidth=photoWidth*ratio, imageHeight=photoHeight*ratio;
  const paperWidth=imageWidth, paperHeight=imageHeight;
  const x=(width-paperWidth)/2, y=(height*(withQRCode ? .73 : .88)-paperHeight)/2;
  return {unit,border,footer,x,y,paperWidth,paperHeight,imageWidth,imageHeight};
}

function paintFrame(ctx,width,height,edge,header,footer){
  if(!frameArt){
    ctx.fillStyle='#342317'; ctx.fillRect(0,0,width,height);
    ctx.fillStyle='#b19367'; ctx.fillRect(0,height-footer,width,footer);
    return;
  }
  // Rails are scaled independently. The open rectangle is reserved for the full capture.
  const sx=[0,80/1672,1592/1672,1].map(x=>x*frameArt.width);
  const sy=[0,104/941,716/941,1].map(y=>y*frameArt.height);
  const x=[0,edge,width-edge,width], y=[0,header,height-footer,height];
  for(let row=0;row<3;row++) for(let col=0;col<3;col++){
    if(row===1 && col===1) continue;
    ctx.drawImage(frameArt,sx[col],sy[row],sx[col+1]-sx[col],sy[row+1]-sy[row],
      x[col],y[row],x[col+1]-x[col],y[row+1]-y[row]);
  }
}

export function finishWeddingPrint(source,print,ctx,sepia){
  const unit=Math.min(source.width,source.height);
  const edge=Math.max(1,Math.round(unit*.056)), header=Math.round(unit*.088), footer=Math.round(unit*.185);
  print.width=source.width+2*edge; print.height=source.height+header+footer;
  const {width,height}=print;
  ctx.save();
  paintFrame(ctx,width,height,edge,header,footer);
  ctx.filter=sepia?'sepia(.55) contrast(1.08) brightness(.95)':'none';
  ctx.drawImage(source,edge,header);
  ctx.filter='none';
  const g=ctx.createRadialGradient(width/2,header+source.height/2,source.width*.25,
    width/2,header+source.height/2,source.width*.65);
  g.addColorStop(0,'rgba(0,0,0,0)'); g.addColorStop(1,'rgba(20,8,0,.55)');
  ctx.fillStyle=g; ctx.fillRect(edge,header,source.width,source.height);
  ctx.textAlign='center'; ctx.textBaseline='middle';
  ctx.fillStyle='#622f24'; ctx.font='700 '+header*.64+'px '+serif;
  ctx.fillText('囍',width/2,header*.48,width*.085);
  ctx.fillStyle='#2c1b11'; ctx.font='700 '+footer*.30+'px '+serif;
  ctx.fillText('야한(夜限) 사진관',width/2,height-footer*.68,width*.35);
  ctx.fillStyle='#493120'; ctx.font='600 '+footer*.158+'px '+serif;
  ctx.fillText('동명갤러리 귀신실',width/2,height-footer*.40,width*.34);
  ctx.restore();
}

export function drawWeddingPrint(ctx,width,height,photo,secondsLeft,qr=null,split=false){
  const background=ctx.createRadialGradient(width*.5,height*.40,0,width*.5,height*.40,Math.max(width,height)*.66);
  background.addColorStop(0,'#241a13'); background.addColorStop(1,'#070605');
  ctx.fillStyle=background; ctx.fillRect(0,0,width,height);
  if(!photo || !photo.width || !photo.height) return;

  const {unit,x,y,paperWidth,paperHeight}=printGeometry(width,height,photo.width,photo.height,Boolean(qr));
  ctx.save();
  ctx.shadowColor='#000c'; ctx.shadowBlur=unit*.034; ctx.shadowOffsetY=unit*.018;
  ctx.drawImage(photo,x,y,paperWidth,paperHeight);
  ctx.shadowColor='transparent';
  ctx.textAlign='center'; ctx.textBaseline='middle';
  if(qr){
    const slot=split?Math.floor(width/2):width;
    const size=Math.floor(Math.min(height*.177,slot*.53));
    const wide=slot>=size*2.85, center=slot/2;
    const codeX=wide?center-size*1.20:center-size/2, codeY=height*.742;
    paintQRCode(ctx,qr,codeX,codeY,size);
    ctx.fillStyle='#eee2c9'; ctx.font=`600 ${unit*.027}px ${serif}`;
    ctx.fillText('QR로 사진 저장',wide?center+size*.45:center,wide?codeY+size*.36:codeY+size+unit*.026,slot*.65);
    if(wide){
      ctx.fillStyle='#c8b895'; ctx.font=`400 ${unit*.017}px system-ui,sans-serif`;
      ctx.fillText('전시장 Wi-Fi 연결',center+size*.45,codeY+size*.63,slot*.65);
    }
  }else{
    ctx.fillStyle='#eee2c9'; ctx.font=`600 ${unit*.030}px ${serif}`;
    ctx.fillText('지금 화면을 휴대폰으로 찍어가세요',width/2,height*.902,width*.9);
    ctx.fillStyle='#c8b895'; ctx.font=`400 ${unit*.016}px system-ui,sans-serif`;
    ctx.fillText('Take a photo of the screen with your phone',width/2,height*.94,width*.86);
  }

  const counterX=width-unit*.061, counterY=unit*.056, counterR=unit*.024;
  ctx.beginPath(); ctx.arc(counterX,counterY,counterR,0,Math.PI*2);
  ctx.fillStyle='#21170fe8'; ctx.fill(); ctx.strokeStyle='#b69a67'; ctx.stroke();
  ctx.fillStyle='#ecdbb5'; ctx.font=`600 ${unit*.019}px system-ui,sans-serif`;
  ctx.fillText(String(secondsLeft),counterX,counterY+unit*.001);
  ctx.restore();
}
