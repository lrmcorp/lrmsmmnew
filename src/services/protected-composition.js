import sharp from 'sharp';

// One source of truth for the reserved brand header: the prompt promises this
// area, the collision check measures it and the composite fills it.
// Each placement is a box in canvas fractions. hero-center exists because some
// brands build the whole composition around a large centred wordmark; a logo
// confined to a corner band cannot express that layout at all.
// A corner mark is a signature, not a banner: 13% of the width and 4.5% of the
// height, which is roughly a third of the area it used to take. Every corner
// box sits on the same 6% margin as the artwork, and the three bottom boxes end
// exactly on it, so the mark lines up with the frame instead of floating near
// it. hero-center is the one deliberate exception and stays large, though it no
// longer fills a third of the canvas.
const LOGO_BOXES={
 'top-left':{left:.06,top:.06,width:.13,height:.045},
 'top-center':{left:.435,top:.06,width:.13,height:.045},
 'top-right':{left:.81,top:.06,width:.13,height:.045},
 'bottom-left':{left:.06,top:.895,width:.13,height:.045},
 'bottom-center':{left:.435,top:.895,width:.13,height:.045},
 'bottom-right':{left:.81,top:.895,width:.13,height:.045},
 'hero-center':{left:.38,top:.40,width:.24,height:.09},
};
const LOGO_AREAS={'top-left':'upper-left','top-center':'upper-centre','top-right':'upper-right','bottom-left':'lower-left','bottom-center':'lower-centre','bottom-right':'lower-right','hero-center':'centre of the frame, as the hero element'};
export const LOGO_PLACEMENTS=Object.keys(LOGO_BOXES);
const boxOf=slot=>LOGO_BOXES[slot]||LOGO_BOXES['top-right'];
// A watermark sits back from the artwork instead of being stamped on top of it.
const WATERMARK_ALPHA=.55;
export const isHex=value=>typeof value==='string'&&/^#[0-9a-fA-F]{6}$/.test(value);

// The mark's own shape, edges and proportions are never touched: only the alpha
// is scaled, and a tint replaces colour while the original alpha decides every
// pixel's coverage. Authorised by the account owner on 2026-10-28; see
// RULES.md.
async function treatCutout(buffer,{tint='',opacity=1}={}){
 if(!isHex(tint)&&opacity>=1)return buffer;
 const {data,info}=await sharp(buffer).ensureAlpha().raw().toBuffer({resolveWithObject:true});
 const rgb=isHex(tint)?[parseInt(tint.slice(1,3),16),parseInt(tint.slice(3,5),16),parseInt(tint.slice(5,7),16)]:null;
 for(let i=0;i<data.length;i+=4){
  if(rgb){data[i]=rgb[0];data[i+1]=rgb[1];data[i+2]=rgb[2];}
  if(opacity<1)data[i+3]=Math.round(data[i+3]*opacity);
 }
 return sharp(data,{raw:{width:info.width,height:info.height,channels:4}}).png().toBuffer();
}
// Greyscale spread inside the reserved band. A calm wall, gradient or sky sits
// well below this; headline lettering, faces or product detail sit far above it.
const BUSY_STDEV=18, CLEARLY_CALMER=.75;
// Seating the mark only when its slot is outright busy left it sitting in a
// merely-adequate corner while a genuinely emptier one went unused. A margin
// this far above the calmest reading is enough to move on its own.
const PREFER_CALMER_BY=5;
// hero-center is a deliberate layout decision, never a fallback to drift into.
const CORNER_PLACEMENTS=Object.keys(LOGO_BOXES).filter(k=>k!=='hero-center');
const pct=value=>Math.round(value*100);

export function protectedLayout(assets,hasVisualReference=false,logoPlacement='top-right',logoWidthPct=null){
 const logo=assets.some(a=>a.role==='logo'),exact=assets.some(a=>a.role==='product');
 const logoArea=LOGO_AREAS[logoPlacement]||LOGO_AREAS['top-right'];
 return [hasVisualReference?'REFERENCE PRIORITY: Build the slide from the attached visual references. Match their observable palette, background treatment, subject scale and placement, typography hierarchy, spacing and lighting. Preserve that design language across the campaign while adapting content to this slide; avoid a generic product-ad layout.':'',
  logo?`The server will place the original logo in the ${logoArea} of the finished image, ${Number.isFinite(logoWidthPct)&&logoWidthPct>0?`about ${logoWidthPct}% of the image width and up to as tall, set 5% in from the edges`:`within a ${pct(boxOf(logoPlacement).width)}% wide area roughly ${pct(boxOf(logoPlacement).top)}–${pct(boxOf(logoPlacement).top+boxOf(logoPlacement).height)}% from the top`}.${logoPlacement==='hero-center'?' This slide is built around the mark: it is the largest element and the focal point, so hold the centre of the frame completely empty for it and let the scene, light and any subject arrange themselves around that space. Any eyebrow line sits above it and any supporting line below it, both much smaller than the mark.':''} The mark is a small signature at that size, not a banner: leave it that clear area and no more, and do not open an oversized empty band or a dedicated header strip for it. Treat this location and any headline as one editorial header, with aligned spacing, a shared palette and a calm background that gives the supplied logo colors clear contrast. That area must contain no lettering, headline, face, hand or product detail whatsoever: start the headline below it or place it on the opposite side, because the logo is stamped over whatever you draw there. Compose the headline and scene around it.
NO SECOND BRAND MARK: the server stamps the one official logo after generation, so any brand lettering you draw becomes a duplicate in the finished slide. Do not draw the brand name, a wordmark or a logo lockup anywhere as a design element: not in a corner, header, badge, watermark, caption or sign-off. The brand name may appear only where it is genuinely printed on the physical product or its packaging within the scene. The attached style references were made by this same brand and therefore show its wordmark: that is the part the server supplies, so treat the position it occupies as reserved empty space and reproduce only its placement, scale and spacing, never its lettering.`:'',
  exact?'Products explicitly set to EXACT CUTOUT receive an original-source overlay; reserve a clean lower area for those products.':'',
  'Products in PRODUCT MOCKUP mode must be rendered naturally in the approved scene, never as a pasted photo or catalog rectangle. Preserve recognizable product details and flag any uncertainty for review.'].filter(Boolean).join(' ');
}

function slotBox(slot,width,height){
 const box=boxOf(slot),left=Math.round(width*box.left),top=Math.round(height*box.top);
 return {left,top,width:Math.max(1,Math.min(Math.round(width*box.width),width-left)),height:Math.max(1,Math.min(Math.round(height*box.height),height-top))};
}

// The image model is asked to keep the reserved header clear, but generative
// models regularly fill it with the headline anyway. Measure the finished
// background before stamping the original logo over that lettering.
export async function resolveLogoPlacement(background,requested='top-right'){
 const slot=LOGO_BOXES[requested]===undefined?'top-right':requested;
 const {width,height}=await sharp(background).metadata();
 const readings={};
 for(const name of LOGO_PLACEMENTS){
  // sharp's stats() describes the input image and ignores extract(), so read
  // the cropped pixels directly instead of measuring the whole slide.
  const pixels=await sharp(background).extract(slotBox(name,width,height)).greyscale().raw().toBuffer();
  let sum=0,squares=0;
  for(const value of pixels){sum+=value;squares+=value*value;}
  const mean=sum/pixels.length;
  readings[name]=Math.round(Math.sqrt(Math.max(0,squares/pixels.length-mean*mean))*10)/10;
 }
 const calmest=CORNER_PLACEMENTS.reduce((a,b)=>readings[b]<readings[a]?b:a);
 const occupied=readings[slot]>BUSY_STDEV;
 // A hero mark owns the centre by design, so it is never relocated.
 const moved=slot!=='hero-center'&&calmest!==slot&&(
  (occupied&&readings[calmest]<readings[slot]*CLEARLY_CALMER)||
  readings[slot]-readings[calmest]>=PREFER_CALMER_BY);
 const applied=moved?calmest:slot;
 // A flat reading only means the area is quiet, not that the logo's colors
 // contrast with it. Contrast stays a human review point.
 return {requested:slot,applied,moved,occupied,still_occupied:readings[applied]>BUSY_STDEV,readings};
}

// Mean brightness (0-255) of the visible pixels of a cutout, weighted by alpha.
async function cutoutLuminance(path){
 const {data}=await sharp(path).ensureAlpha().resize({width:96,height:96,fit:'inside'}).raw().toBuffer({resolveWithObject:true});
 let sum=0,weight=0;
 for(let i=0;i<data.length;i+=4){const a=data[i+3]/255;if(a<.2)continue;sum+=a*(.2126*data[i]+.7152*data[i+1]+.0722*data[i+2]);weight+=a;}
 return weight?sum/weight:128;
}
async function regionLuminance(background,box){
 const pixels=await sharp(background).extract(box).greyscale().raw().toBuffer();
 let sum=0;for(const v of pixels)sum+=v;return pixels.length?sum/pixels.length:128;
}
// Fixed-size mark in a corner, sized to a share of the image width.
function fixedLogoBox(slot,width,height,info){
 const margin=Math.round(width*.05);
 const [row,column]=slot==='hero-center'?['middle','center']:String(slot).split('-');
 const left=column==='left'?margin:column==='center'?Math.round((width-info.width)/2):width-margin-info.width;
 const top=row==='top'?margin:row==='middle'?Math.round((height-info.height)/2):height-margin-info.height;
 return {left:Math.max(0,left),top:Math.max(0,top)};
}

// Identity assets never pass through generative repainting in the final output.
// Prepared cutout bounds/alpha are retained; only proportional resizing/positioning.
// Several logo assets are colour variants of one mark (for example a dark
// monogram for light backgrounds and a light one for dark backgrounds): exactly
// one is stamped, the one that contrasts most with the background behind it.
// logoWidthPct sizes the mark to that share of the image width; logoFixed keeps
// the requested corner instead of moving to a calmer one.
export async function composeProtectedAssets(background,assets,{logoPlacement='top-right',logoTint='',logoSoft=false,logoWidthPct=null,logoFixed=false}={}){
 if(!assets.length)return {buffer:background,placements:[],logo:null};
 const meta=await sharp(background).metadata(),width=meta.width,height=meta.height;
 const logos=assets.filter(a=>a.role==='logo');
 const logoCheck=logos.length?(logoFixed?{requested:logoPlacement,applied:logoPlacement,moved:false,fixed:true}:await resolveLogoPlacement(background,logoPlacement)):null;
 const placement=logoCheck?logoCheck.applied:logoPlacement;
 const sized=Number.isFinite(logoWidthPct)&&logoWidthPct>0;
 const fit=async path=>sharp(path).rotate().resize(sized?{width:Math.max(1,Math.round(width*logoWidthPct/100)),height:Math.round(height*.3),fit:'inside'}:{width:Math.max(1,Math.floor(width*boxOf(placement).width)),height:Math.max(1,Math.floor(height*boxOf(placement).height)),fit:'inside',withoutEnlargement:true}).png().toBuffer({resolveWithObject:true});
 if(logos.length>1){
  // Measure the background where the mark will sit and keep the variant whose
  // brightness differs from it the most.
  let best=null;
  for(const logo of logos){
   const {info}=await fit(logo.path);
   const at=sized?fixedLogoBox(placement,width,height,info):(()=>{const b=slotBox(placement,width,height);return {left:b.left,top:b.top};})();
   const box={left:at.left,top:at.top,width:Math.max(1,Math.min(info.width,width-at.left)),height:Math.max(1,Math.min(info.height,height-at.top))};
   const contrast=Math.abs(await regionLuminance(background,box)-await cutoutLuminance(logo.path));
   if(!best||contrast>best.contrast)best={logo,contrast};
  }
  assets=[...assets.filter(a=>a.role!=='logo'),best.logo];
  if(logoCheck)logoCheck.variant={media_id:best.logo.media_id,contrast:Math.round(best.contrast),of:logos.length};
 }
 const placements=[],overlays=[];
 for(const role of ['product','logo']){
  const sources=assets.filter(a=>a.role===role),n=sources.length;if(!n)continue;
  if(role==='logo'&&sized){
   const source=sources[0],{data,info}=await fit(source.path),{left,top}=fixedLogoBox(placement,width,height,info);
   const treated=await treatCutout(data,{tint:logoTint,opacity:logoSoft?WATERMARK_ALPHA:1});
   overlays.push({input:treated,left,top});placements.push({media_id:source.media_id,role,left,top,width:info.width,height:info.height,tint:isHex(logoTint)?logoTint:null,soft:!!logoSoft,width_pct:logoWidthPct});
   continue;
  }
  const margin=width*.06,gap=width*.025;
  const logo=role==='logo';
  const box=boxOf(placement);
  const areaLeft=logo?width*box.left:margin,areaWidth=logo?width*box.width:width-2*margin;
  const cell=(areaWidth-gap*(n-1))/n,top=height*(logo ? box.top : .34),boxHeight=height*(logo ? box.height : .60);
  for(const [i,source] of sources.entries()){
   const {data,info}=await sharp(source.path).rotate().resize({width:Math.max(1,Math.floor(cell)),height:Math.max(1,Math.floor(boxHeight)),fit:'inside',withoutEnlargement:true}).png().toBuffer({resolveWithObject:true});
   const column=placement==='hero-center'?'center':String(placement).split('-')[1];
   const left=logo&&n===1?(column==='left'?Math.round(areaLeft):column==='center'?Math.round((width-info.width)/2):Math.floor(width*.94-info.width)):Math.round(areaLeft+i*(cell+gap)+(cell-info.width)/2),y=Math.round(top+(boxHeight-info.height)/2);
   const treated=logo?await treatCutout(data,{tint:logoTint,opacity:logoSoft?WATERMARK_ALPHA:1}):data;
   overlays.push({input:treated,left,top:y});placements.push({media_id:source.media_id,role,left,top:y,width:info.width,height:info.height,...(logo?{tint:isHex(logoTint)?logoTint:null,soft:!!logoSoft}:{})});
  }
 }
 // JPEG is required for Instagram publishing. No AI generation, cropping,
 // background removal or lettering replacement touches sources. A logo may be
 // set back in opacity and flattened to one authorised tint; its shape, edges
 // and proportions are the original's.
 return {buffer:await sharp(background).composite(overlays).flatten({background:'#fff'}).jpeg({quality:100,chromaSubsampling:'4:4:4'}).toBuffer(),placements,logo:logoCheck};
}
