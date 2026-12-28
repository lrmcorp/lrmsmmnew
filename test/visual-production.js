import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
const tmp=fs.mkdtempSync(os.tmpdir()+'/visual-production-');
Object.assign(process.env,{META_MOCK:'1',DATA_DIR:tmp,DISABLE_WORKER:'1'});
const {app}=await import('../src/server.js'),{createUser,createApiKey}=await import('../src/auth.js'),{run,one}=await import('../src/db.js'),{encrypt}=await import('../src/util.js'),{setAssignments}=await import('../src/services/scope.js'),gen=await import('../src/services/generator.js'),media=await import('../src/services/media.js');
const sharp=(await import('sharp')).default,image=await sharp({create:{width:1024,height:1024,channels:3,background:'#def'}}).png().toBuffer();
const user=createUser({email:'visual@fixture.id',password:'fixture-password',name:'Visual Rep',role:'rep'}),other=createUser({email:'outsider@fixture.id',password:'fixture-password',name:'Other',role:'rep'});
run("INSERT INTO accounts(id,platform,platform_user_id,username,token_enc) VALUES('visual-brand','instagram','connected-brand','brand',?)",encrypt('private-meta-token'));setAssignments(user.id,['visual-brand']);for(const p of ['openai','anthropic','gemini'])gen.saveKey(user,p,'fixture-private-key');
const real=global.fetch,calls=[];let graphCalls=0;
global.fetch=async(url,opts)=>{
 const text=String(url);
 if(text.includes('/__mock/ig/graph/')&&text.includes('/media?')){graphCalls++;return Response.json({data:[{caption:'Brand palette and lighting',media_type:'IMAGE',media_url:'https://fixture.cdninstagram.com/feed.jpg'},{media_type:'IMAGE',media_url:'https://127.0.0.1/private'}]});}
 if(text==='https://fixture.cdninstagram.com/feed.jpg')return new Response(image);
 if(!/^https:\/\/(api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com)/.test(text))return real(url,opts);
 const b=opts.body instanceof FormData?Object.fromEntries(opts.body):JSON.parse(opts.body);const system=b.system||b.messages?.[0]?.content||b.systemInstruction?.parts?.[0]?.text||'';calls.push({url:text,system,body:b,imageFiles:opts.body instanceof FormData?opts.body.getAll('image[]'):[]});
 if(text.includes('/images/'))return Response.json({data:[{b64_json:image.toString('base64')}]});
 let out='Final review: check original logos before approving.';
 if(system.includes('account-aware Conceptor'))out=JSON.stringify({prompt:'Tujuan campaign: melanjutkan arah brand yang konsisten. Audiens: pelanggan baru. Hook: kenali produk asli. Pesan utama: fakta produk tanpa klaim baru. Visual: gunakan palet referensi, logo dan foto produk asli tanpa menggambar ulang. Caption: pembuka, manfaat terverifikasi dan CTA untuk bertanya. '.repeat(5)});
 else if(system.includes('distinct content ideas'))out=JSON.stringify({contents:[{title:'Campaign',brief:'One complete image proposal'}]});
 else if(system.includes('Return ONLY JSON'))out=JSON.stringify({title:'Concept',caption:system.includes('Final visual concept only')?'Forbidden caption change':'Caption kept intact',...(system.includes('Final visual concept only')?{art_direction:{palette:'Warm peach to lilac gradient with deep plum headline text',background:'Soft studio wall with a gentle arch and window light',typography:'High-contrast editorial serif headline over a small sans supporting line',composition:'One hero subject at lower right, upper half deliberately empty',lighting:'Low directional sun with long soft shadows and a glossy finish',avoid:'Flat-lay props, catalog grids and crowded surfaces'},}:{}),slides:[{prompt:system.includes('Final visual concept only')?'REFINED white green layout':'Original concept',...(system.includes('Final visual concept only')?{logo_placement:'top-left',logo_tint:'#7b4a86',logo_soft:true,design_reason:'The supplied visual reference leaves a quiet upper-left header for the brand mark.'}:{})}]});
 return Response.json(text.includes('anthropic')?{content:[{type:'text',text:out}]}:text.includes('googleapis')?{candidates:[{content:{parts:[{text:out}]}}]}:{choices:[{message:{content:out}}]});
};
const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;const {config}=await import('../src/config.js');config.publicUrl=base;
const login=await real(base+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:user.email,password:'fixture-password'})}),cookie=login.headers.get('set-cookie').split(';')[0];
const request=async(body,cred=cookie,machine=false)=>real(base+'/v1/generator/drafts/delete',{method:'POST',headers:{'content-type':'application/json',[machine?'authorization':'cookie']:machine?'Bearer '+cred:cred},body:JSON.stringify(body)});
try{
 // The Conceptor runs on Gemini, so read the user text from whichever shape the
 // provider uses rather than assuming OpenAI's messages array.
 const userTextOf=body=>{const content=body.messages?.find(m=>m.role==='user')?.content;return Array.isArray(content)?content.find(p=>p.type==='text')?.text:body.contents?.[0]?.parts?.[0]?.text||content;};
 await test('one click produces a full reviewed proposal using reference and connected Instagram visuals',async()=>{
  const asset=await media.saveBuffer(user.id,image,{inLibrary:false}),visualRef=await media.saveBuffer(user.id,await sharp({create:{width:800,height:800,channels:3,background:'#c71'}}).png().toBuffer(),{inLibrary:false});
  const stored=media.getMedia(asset.id);assert.deepEqual(fs.readFileSync(stored.source_path),image,'uploaded PNG is retained byte-for-byte for protected composition');assert.ok(!('source_path' in asset),'private original paths are not exposed');
  const r=gen.createRun(user,{request_id:'one-click',brief:'Brand launch',account_ids:['visual-brand'],produce_media:true,reference_media_ids:[asset.id,visualRef.id],reference_roles:{[asset.id]:'logo',[visualRef.id]:'visual'},slide_count:1,confirm_cost:true});
  gen.runGeneratorTick();await gen.waitGenerator();const result=gen.getRun(user,r.id);
  assert.equal(result.status,'review',JSON.stringify({error:result.error,steps:result.steps}));assert.equal(result.caption,'Caption kept intact');assert.equal(result.steps.visual.status,'done');assert.equal(result.steps.visual.profile_context.accounts[0].status,'available');assert.equal(result.steps.visual.profile_context.accounts[0].posts.length,1,'private/non-Meta URLs are never downloaded');
  const visual=calls.find(c=>c.system.includes('Final visual concept only'));
  assert.equal(visual.url,'https://api.anthropic.com/v1/messages','reference inspection runs on a vision model, not the lightweight text default');
  assert.equal(visual.body.model,'claude-opus-5');
  // Anthropic has no per-image detail flag: it reads what it is sent, so the
  // references arrive whole rather than downsampled by a 'low detail' default.
  assert.equal(visual.body.messages[0].content.filter(p=>p.type==='image').length,3,'uploaded visual/logo references and real feed thumbnail reach visual agent');
  assert.ok(visual.body.messages[0].content.filter(p=>p.type==='image').every(p=>p.source?.type==='base64'&&p.source.data.length>100),'each reference is sent as full image data');
  const generation=calls.find(c=>c.url.includes('/images/'));assert.match(generation.body.prompt,/REFINED white green layout/);assert.equal(generation.imageFiles[0].type,'image/jpeg','visual reference is inspected first');assert.equal(generation.imageFiles.length,1,'the image model receives the style reference but not the logo');assert.match(generation.body.prompt,/brand logo is added by the server/);assert.match(generation.body.prompt,/primary art direction/);assert.match(generation.body.prompt,/subject scale and placement/);assert.match(generation.body.prompt,/one editorial header/);assert.ok(generation.body.prompt.indexOf('upper-left')>generation.body.prompt.indexOf('REFINED white green layout'),'chosen logo reservation follows the slide direction');assert.match(visual.system,/REFERENCE-LED VISUAL CRAFT/);assert.match(generation.body.prompt,/REFERENCE-LED VISUAL CRAFT/);assert.match(generation.body.prompt,/Do not impose a universal ban/);
  assert.match(visual.system,/fill art_direction with what you can actually see/,'the visual agent must write down the observed reference traits');
  assert.match(generation.body.prompt,/ART DIRECTION observed in this account/);assert.match(generation.body.prompt,/Warm peach to lilac gradient/,'the observed palette reaches the paid image request');assert.match(generation.body.prompt,/Flat-lay props, catalog grids/,'what would break the look travels with it');
  assert.ok(generation.body.prompt.indexOf('ART DIRECTION observed')<generation.body.prompt.indexOf('REFINED white green layout'),'art direction frames the slide prompt rather than trailing it');
  assert.match(generation.body.prompt,/marketplace or e-commerce listing composite/,'the rejected defaults are named for the image model');
  assert.match(generation.body.prompt,/READING A REFERENCE/,'the craft-versus-identity distinction reaches the image model');
  assert.match(generation.body.prompt,/grid, contact sheet, moodboard or feed mock-up/,'a moodboard reference is read as a system rather than reproduced');
  assert.match(visual.system,/Study a reference that shows another brand rather than discounting it/,'a competitor style reference is studied, not refused');
  assert.equal(result.steps.visual.output.art_direction.lighting,'Low directional sun with long soft shadows and a glossy finish');
  assert.equal(result.steps.image.logo_placement[0].applied,'top-left','a clear reserved header keeps the reference-led slot');assert.match(generation.body.prompt,/DESIGN DECISION: The supplied visual reference/);assert.equal(result.steps.visual.output.slides[0].logo_placement,'top-left');assert.ok(result.steps.image.protected_placements[0][0].left<1024*.36,'source logo uses the chosen slot');assert.equal(result.steps.image.protected_placements[0][0].media_id,asset.id);assert.match(generation.body.prompt,/MANDATORY ASSET PRESERVATION/);assert.equal(result.steps.image.protected_placements[0][0].role,'logo','the original logo is still composited after generation');for(const call of calls.filter(c=>c.system))assert.match(call.system,/MANDATORY ASSET PRESERVATION/);const finalReview=calls.find(c=>c.system.includes('Review the actual supplied images'));const finalParts=finalReview.body.messages?.find(m=>m.role==='user')?.content||finalReview.body.contents?.[0]?.parts||[];assert.equal(finalParts.filter(p=>p.type==='image_url'||p.type==='image'||p.inlineData).length,3,'QC receives generated slide, original logo and visual style reference');assert.match(finalReview.system,/generic layout/);assert.equal(one('SELECT COUNT(*) n FROM posts').n,0);assert.equal(graphCalls,1);
 });
 await test('the logo stamp uses the current Brand Kit monograms (contrast variant, 11% bottom-right), never an old logo saved in the draft, and can be turned off',async()=>{
  const mono=async color=>sharp({create:{width:400,height:400,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).composite([{input:await sharp({create:{width:300,height:300,channels:3,background:color}}).png().toBuffer(),left:50,top:50}]).png().toBuffer();
  const oldLogo=await media.saveBuffer(user.id,await sharp({create:{width:300,height:120,channels:3,background:'#e0207a'}}).png().toBuffer(),{inLibrary:false});
  const brown=await media.saveBuffer(user.id,await mono('#5a3a22'),{inLibrary:false}),cream=await media.saveBuffer(user.id,await mono('#f3e6cf'),{inLibrary:false});
  const t=new Date().toISOString();
  run("INSERT INTO account_brand_assets(id,account_id,media_id,category,name,created_by,created_at) VALUES('kit-brown','visual-brand',?,'logo','mj brown',?,?),('kit-cream','visual-brand',?,'logo','mj cream',?,?)",brown.id,user.id,t,cream.id,user.id,t);
  const stampUrl=base+'/v1/generator/accounts/visual-brand/logo-stamp';
  const put=await real(stampUrl,{method:'PUT',headers:{'content-type':'application/json',cookie},body:JSON.stringify({position:'bottom-right',width_pct:11})});
  assert.equal(put.status,200);const cfg=await put.json();assert.deepEqual([cfg.enabled,cfg.position,cfg.width_pct,cfg.logos],[true,'bottom-right',11,2]);
  assert.equal((await real(stampUrl,{method:'PUT',headers:{'content-type':'application/json',cookie},body:JSON.stringify({width_pct:90})})).status,400);
  const outsider=await real(base+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:other.email,password:'fixture-password'})});
  assert.equal((await real(stampUrl,{method:'PUT',headers:{'content-type':'application/json',cookie:outsider.headers.get('set-cookie').split(';')[0]},body:JSON.stringify({enabled:false})})).status,404,'only people with access to the account (others see no such account)');
  // A draft saved earlier with the old logo as its reference.
  const r=gen.createRun(user,{request_id:'stamp-kit',brief:'Tree Lights Above',account_ids:['visual-brand'],produce_media:true,reference_media_ids:[oldLogo.id],reference_roles:{[oldLogo.id]:'logo'},slide_count:1,confirm_cost:true});
  gen.runGeneratorTick();await gen.waitGenerator();const result=gen.getRun(user,r.id);
  assert.equal(result.status,'review',JSON.stringify(result.error));
  const placed=result.steps.image.protected_placements[0].filter(p=>p.role==='logo');
  assert.equal(placed.length,1,'one mark');
  assert.ok([brown.id,cream.id].includes(placed[0].media_id)&&placed[0].media_id!==oldLogo.id,'a Brand Kit monogram, not the old logo');
  assert.equal(placed[0].media_id,brown.id,'the light fixture background gets the brown monogram');
  assert.ok(Math.abs(placed[0].width-1024*.11)<=2&&Math.abs(placed[0].left+placed[0].width-1024*.95)<=2&&Math.abs(placed[0].top+placed[0].height-1024*.95)<=2,JSON.stringify(placed[0]));
  assert.equal(placed[0].tint,null,'colour variants are not re-tinted');
  // Turned off: nothing stamped.
  await real(stampUrl,{method:'PUT',headers:{'content-type':'application/json',cookie},body:JSON.stringify({enabled:false})});
  const off=gen.createRun(user,{request_id:'stamp-off',brief:'No logo please',account_ids:['visual-brand'],produce_media:true,reference_media_ids:[oldLogo.id],reference_roles:{[oldLogo.id]:'logo'},slide_count:1,confirm_cost:true});
  gen.runGeneratorTick();await gen.waitGenerator();const offResult=gen.getRun(user,off.id);
  assert.equal(offResult.status,'review',JSON.stringify(offResult.error));
  assert.ok(!(offResult.steps.image.protected_placements?.[0]||[]).some(p=>p.role==='logo'),'no logo when the stamp is off');
  run("DELETE FROM account_brand_assets WHERE id IN ('kit-brown','kit-cream')");run("UPDATE accounts SET logo_stamp=NULL WHERE id='visual-brand'");
 });
 await test('an AI result downloads at full size for its owner only, as an attachment',async()=>{
  const big=await sharp({create:{width:1080,height:1350,channels:3,background:'#c84'}}).jpeg({quality:100}).toBuffer();
  const slide=await media.saveBuffer(user.id,big,{inLibrary:false,originalName:'gen_B-P-rgiGuR2T-slide-1'});
  const r=await real(base+`/v1/media/${slide.id}/download`,{headers:{cookie}});
  assert.equal(r.status,200);assert.match(r.headers.get('content-disposition'),/attachment; filename=gen_B-P-rgiGuR2T-slide-1\.jpg/);
  const bytes=Buffer.from(await r.arrayBuffer());assert.ok(bytes.equals(fs.readFileSync(media.getMedia(slide.id).path)),'the stored file, not a thumbnail');
  assert.equal((await sharp(bytes).metadata()).width,1080);
  const png=await media.saveBuffer(user.id,await sharp({create:{width:500,height:300,channels:4,background:{r:10,g:20,b:30,alpha:.5}}}).png().toBuffer(),{inLibrary:false,originalName:'logo.png'});
  const p=await real(base+`/v1/media/${png.id}/download`,{headers:{cookie}});assert.match(p.headers.get('content-disposition'),/logo\.png/);
  assert.ok(Buffer.from(await p.arrayBuffer()).equals(fs.readFileSync(media.getMedia(png.id).source_path)),'an uploaded PNG downloads as the original bytes');
  const outsider=await real(base+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:other.email,password:'fixture-password'})});
  assert.equal((await real(base+`/v1/media/${slide.id}/download`,{headers:{cookie:outsider.headers.get('set-cookie').split(';')[0]}})).status,404);
 });
 await test('deleting unused media removes both publishing JPEG and private original PNG',async()=>{
  const file=await media.saveBuffer(user.id,image,{inLibrary:false}),stored=media.getMedia(file.id);assert.ok(fs.existsSync(stored.path));assert.ok(fs.existsSync(stored.source_path));const {prepareBrandImage,cutoutFiles}=await import('../src/services/brand-cutout.js');await prepareBrandImage(stored);await prepareBrandImage(stored,'logo');const preparedFiles=cutoutFiles(stored),logoFiles=cutoutFiles(stored,'logo');assert.ok(fs.existsSync(preparedFiles.image));assert.ok(fs.existsSync(logoFiles.image));media.deleteMedia(file.id);for(const files of [preparedFiles,logoFiles]){assert.ok(!fs.existsSync(files.image));assert.ok(!fs.existsSync(files.meta));}assert.ok(!fs.existsSync(stored.path));assert.ok(!fs.existsSync(stored.source_path));
 });
 await test('one click campaign queues every proposal without an intermediate concept approval',async()=>{
  const d=new Date(Date.now()+864e5+7*3600000).toISOString().slice(0,10);
  const plan=await gen.createPlan(user,{request_id:'campaign-click',brief:'One photo',account_ids:['visual-brand'],content_count:1,slide_count:1,start_date:d,end_date:d,times:['19:15'],produce_media:true,confirm_cost:true});
  gen.runGeneratorTick();await gen.waitGenerator();const result=gen.listRuns(user).find(r=>r.plan_id===plan.id);assert.equal(result.status,'review',JSON.stringify({error:result.error,steps:result.steps}));assert.equal(result.steps.visual.status,'done');assert.equal(graphCalls,1,'feed context is reused within the same production session');assert.equal(one('SELECT COUNT(*) n FROM posts').n,0);
 });
 await test('quick ideas call Conceptor with own previous sessions and scoped history, never publish or generate images',async()=>{
  run("INSERT INTO generator_runs(id,user_id,request_id,request_hash,brief,targets,slide_count,agents,status,created_at,updated_at) VALUES('other-private',?,'other-private','fixture','PRIVATE_OTHER_SESSION',?,1,'{}','planned',?,?)",other.id,JSON.stringify([{account_id:'visual-brand'}]),new Date().toISOString(),new Date().toISOString());
  const before=calls.length,imageCount=calls.filter(c=>c.url.includes('/images/')).length;
  const result=await real(base+'/v1/generator/quick-idea',{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({account_ids:['visual-brand'],kind:'Edukasi produk',direction:'Next brand chapter',confirm_cost:true})});assert.equal(result.status,200);assert.ok((await result.json()).prompt.length>1000);
  const call=calls.slice(before).find(c=>c.system.includes('account-aware Conceptor')),context=JSON.parse(userTextOf(call.body));assert.ok(context.accounts[0].recent_proposals.length>0);assert.equal(context.kind,'Edukasi produk');assert.ok(!JSON.stringify(context).includes('PRIVATE_OTHER_SESSION'),'another member private sessions never reach Conceptor');assert.ok(!JSON.stringify(context).includes('fixture-private-key'));assert.equal(calls.filter(c=>c.url.includes('/images/')).length,imageCount);assert.equal(one('SELECT COUNT(*) n FROM posts').n,0);
  await assert.rejects(()=>gen.quickIdea(other,{account_ids:['visual-brand'],kind:'Promo',confirm_cost:true}),e=>e.status===404);
  await assert.rejects(()=>gen.quickIdea(user,{account_ids:['visual-brand'],kind:'Promo',confirm_cost:false}),e=>e.code==='cost_confirmation_required');
 });
 await test('bulk delete validates ownership, account scope and state before deleting any draft',async()=>{
  const make=(owner,id)=>gen.createRun(owner,{request_id:id,brief:'Draft',account_ids:['visual-brand'],confirm_cost:true});
  const a=make(user,'delete-a'),b=make(user,'delete-b');run("UPDATE generator_runs SET status='planned' WHERE id IN (?,?)",a.id,b.id);
  let response=await request({ids:[a.id,'missing']});assert.equal(response.status,404);assert.equal(gen.getRun(user,a.id).status,'planned');
  response=await request({ids:[a.id,a.id]});assert.equal(response.status,400);
  run("UPDATE generator_runs SET status='running' WHERE id=?",b.id);response=await request({ids:[a.id,b.id]});assert.equal(response.status,409);assert.equal(gen.getRun(user,a.id).status,'planned');
  run("UPDATE generator_runs SET status='planned' WHERE id=?",b.id);setAssignments(user.id,[]);response=await request({ids:[a.id,b.id]});assert.equal(response.status,404);setAssignments(user.id,['visual-brand']);
  const api=createApiKey(user.id,'fixture','write');response=await request({ids:[a.id]},api.key||api.token,true);assert.equal(response.status,403);
  response=await request({ids:[a.id,b.id]});assert.equal(response.status,200);assert.deepEqual(await response.json(),{deleted:2});assert.throws(()=>gen.getRun(user,a.id));
 });
}finally{global.fetch=real;await gen.waitGenerator();await new Promise(r=>server.close(r));fs.rmSync(tmp,{recursive:true,force:true});}
