import {paintQRCode} from './photo-share.mjs';

export function printGeometry(width,height,photoWidth,photoHeight,withQRCode=false){
  const unit=Math.min(width,height);
  const border=unit*.022, footer=unit*.092;
  const maxPhotoWidth=width*.82-2*border;
  const maxPhotoHeight=height*(withQRCode ? .65 : .76)-2*border-footer;
  const ratio=Math.min(maxPhotoWidth/photoWidth,maxPhotoHeight/photoHeight);
  const imageWidth=photoWidth*ratio, imageHeight=photoHeight*ratio;
  const paperWidth=imageWidth+2*border, paperHeight=imageHeight+2*border+footer;
  const x=(width-paperWidth)/2, y=(height*(withQRCode ? .73 : .86)-paperHeight)/2;
  return {unit,border,footer,x,y,paperWidth,paperHeight,imageWidth,imageHeight};
}

export function drawWeddingPrint(ctx,width,height,photo,secondsLeft,qr=null,split=false){
  const background=ctx.createRadialGradient(width*.5,height*.40,0,width*.5,height*.40,Math.max(width,height)*.66);
  background.addColorStop(0,'#241a13'); background.addColorStop(1,'#070605');
  ctx.fillStyle=background; ctx.fillRect(0,0,width,height);
  if(!photo || !photo.width || !photo.height) return;

  const box=printGeometry(width,height,photo.width,photo.height,Boolean(qr));
  const {unit,border,footer,x,y,paperWidth,paperHeight,imageWidth,imageHeight}=box;
  const imageX=x+border, imageY=y+border;
  const footerCenter=imageY+imageHeight+border*.50;
  const paper=ctx.createLinearGradient(x,y,x+paperWidth,y+paperHeight);
  paper.addColorStop(0,'#f5ebd5'); paper.addColorStop(.55,'#e8dac0'); paper.addColorStop(1,'#d3bd96');
  ctx.save();
  ctx.shadowColor='#000b'; ctx.shadowBlur=unit*.047; ctx.shadowOffsetY=unit*.025;
  ctx.fillStyle=paper; ctx.beginPath(); ctx.roundRect(x,y,paperWidth,paperHeight,unit*.004); ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.lineWidth=Math.max(1,unit*.0012);
  ctx.strokeStyle='#f5e8cabe';
  const inset=border*.35;
  ctx.strokeRect(x+inset,y+inset,paperWidth-2*inset,paperHeight-2*inset);
  ctx.drawImage(photo,imageX,imageY,imageWidth,imageHeight);
  ctx.strokeStyle='#4d382b'; ctx.strokeRect(imageX,imageY,imageWidth,imageHeight);
  ctx.textAlign='center'; ctx.textBaseline='middle';
  const serif='"Noto Serif KR","Nanum Myeongjo","Batang",serif';
  const titleY=footerCenter+footer*.43;
  ctx.strokeStyle='#af9473'; ctx.beginPath();
  const mark=paperWidth*.10;
  ctx.moveTo(x+border,titleY); ctx.lineTo(x+border+mark,titleY);
  ctx.moveTo(x+paperWidth-border-mark,titleY); ctx.lineTo(x+paperWidth-border,titleY); ctx.stroke();
  ctx.fillStyle='#392a22'; ctx.font=`700 ${unit*.033}px ${serif}`;
  ctx.fillText('야한(夜限) 사진관',width/2,titleY,paperWidth*.68);
  ctx.fillStyle='#6b5341'; ctx.font=`600 ${unit*.016}px ${serif}`;
  ctx.fillText('동명갤러리 귀신실',width/2,footerCenter+footer*.77,paperWidth*.78);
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
