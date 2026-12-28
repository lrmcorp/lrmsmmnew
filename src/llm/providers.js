// Fixed official API origins. API keys never leave the corresponding provider.
import { createHash } from 'node:crypto';
import { err } from '../util.js';
import { PLANS_PROVIDER, planCompletion, planImage } from './plans.js';

export const PROVIDERS = {
  openai: { name: 'OpenAI (ChatGPT & Codex)', textModel: 'gpt-4.1-mini', visionModel: 'gpt-4.1', imageModel: 'gpt-image-2.5-sunburst', image: true, textModels: [{id:'gpt-4.1-mini',name:'GPT-4.1 mini · Lightweight'}, {id:'gpt-4.1',name:'GPT-4.1 · Detailed'}, {id:'gpt-4o',name:'GPT-4o · Multimodal'}, {id:'gpt-5.1-codex-mini',name:'GPT-5.1 Codex mini · Responses API'}], imageModels: [{id:'gpt-image-2.5-sunburst',name:'GPT Image 2.5 Sunburst · Detailed'}, {id:'gpt-image-2.5-flare',name:'GPT Image 2.5 Flare · Faster'}] },
  anthropic: { name: 'Anthropic (Claude)', textModel: 'claude-sonnet-5-5', visionModel: 'claude-opus-5-5', image: false, textModels: [{id:'claude-sonnet-5-5',name:'Claude Sonnet 5.5'}, {id:'claude-haiku-5-5',name:'Claude Haiku 5.5 · Lightweight'}, {id:'claude-opus-5-5',name:'Claude Opus 5.5 · Detailed'}, {id:'claude-opus-5',name:'Claude Opus 5 · Detailed'}], imageModels: [] },
  // A virtual provider: no API key of its own, no endpoint of its own. It is
  // offered only while a plan is signed in on the bridge, and only to the Owner,
  // whose subscription it spends. Images go through Codex's built-in image_gen
  // tool on the same login (the bridge's /images/generations).
  lrmplans: { name: 'Your plans', textModel: 'codex', visionModel: 'codex', imageModel: 'codex', image: true, virtual: true, textModels: [{ id: 'codex', name: 'Codex · your ChatGPT plan' }], imageModels: [{ id: 'codex', name: 'Codex image_gen · your ChatGPT plan' }] },
  // OpenAI-compatible chat API, text only. Model ids per DeepSeek's change log
  // as reported 2026-11-24 (deepseek-flash, with deepseek-v4-flash still
  // accepted); not confirmed against a live key from this repository.
  deepseek: { name: 'DeepSeek', textModel: 'deepseek-flash', image: false, textModels: [{ id: 'deepseek-flash', name: 'DeepSeek Flash (V4)' }, { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash (legacy id)' }], imageModels: [] },
  gemini: { name: 'Google Gemini', textModel: 'gemini-2.5-flash', visionModel: 'gemini-2.5-pro', imageModel: 'gemini-2.5-flash-image', image: true, textModels: [{id:'gemini-2.5-flash',name:'Gemini 2.5 Flash'}, {id:'gemini-2.5-pro',name:'Gemini 2.5 Pro · Detailed'}, {id:'gemini-2.5-flash-lite',name:'Gemini 2.5 Flash-Lite · Lightweight'}], imageModels: [{id:'gemini-2.5-flash-image',name:'Gemini 2.5 Flash Image'}] },
};

// A rejected request names its cause in `code`/`type`/`status`: bounded machine
// identifiers such as moderation_blocked or string_above_max_length. Those are
// the diagnosis. The free-text `message` is provider-controlled and may echo the
// prompt or anything else, so it is never surfaced or stored.
export function providerDetail(raw) {
  let data; try { data = JSON.parse(raw); } catch { return ''; }
  const detail = data?.error ?? (Array.isArray(data) ? data[0]?.error : null);
  if (!detail || typeof detail !== 'object') return '';
  const labels = [detail.code, detail.type, detail.status].filter(v => typeof v === 'string' && /^[\w.-]{1,60}$/.test(v));
  return [...new Set(labels)].join(' / ');
}
async function boundedText(res, limit = 64 * 1024) {
  if (!res.body) return '';
  const chunks = []; let size = 0;
  try {
    for await (const chunk of res.body) {
      chunks.push(chunk); size += chunk.length;
      if (size >= limit) { await res.body.cancel?.(); break; }
    }
  } catch { return ''; }
  return Buffer.concat(chunks).toString().slice(0, limit);
}
// Saved agent settings and older drafts keep the model they were created with,
// so a model that is gone, or whose retirement date is already announced, is
// mapped to its replacement wherever a stored configuration is read. A model
// that is merely older than the current generation is left alone: this only
// covers ids that fail now or have a published date on which they will.
//   gpt-image-1        retired 2026-10-23
//   claude-opus-4-1    retired 2026-08-05
//   claude-sonnet-4-5  deprecated 2026-09-30, retires 2026-11-30
// claude-haiku-4-5 is still Active and is deliberately not remapped.
export const SUPERSEDED_MODELS = {
  'gpt-image-1': 'gpt-image-2.5-sunburst',
  'claude-opus-4-1': 'claude-opus-5-5',
  'claude-sonnet-4-5': 'claude-sonnet-5-5',
};
export const currentModel = model => (typeof model === 'string' && SUPERSEDED_MODELS[model]) || model;
async function jsonRequest(url, headers, body, method = 'POST') {
  let res;
  try { res = await fetch(url, { method, headers: { ...(method==='GET'||body instanceof FormData ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: method==='GET'?undefined:body instanceof FormData ? body : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(method==='GET'?10000:180000) }); }
  catch { throw err(502, 'provider_unavailable', "Provider did not respond. Check your connection and retry this stage."); }
  // Do not expose raw provider responses, prompts or secrets in error messages.
  if (!res.ok) {
    const detail = providerDetail(await boundedText(res));
    const text = res.status === 404 ? "Model is unavailable for this endpoint or API key (HTTP 404). Refresh the model list and select an available model." : res.status === 401 || res.status === 403 ? "The provider rejected the API key or model access." : res.status === 429 ? "Provider quota or request limit reached." : `Provider request failed (HTTP ${res.status}).`;
    throw err(502, res.status===404?'provider_model_unavailable':'provider_error', detail ? `${text} The provider rejected it as: ${detail}.` : `${text} The provider named no reason.`);
  }
  const chunks = []; let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > 24 * 1024 * 1024) throw err(502, 'provider_response_large', "Provider response is too large.");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { throw err(502, 'provider_response_invalid', 'The provider response is not valid JSON.'); }
}

// Catalog requests do not generate content. Cache only metadata, indexed by a key digest.
const modelCatalogs=new Map();
export async function geminiModels(key,{refresh=false}={}) {
 const cacheKey=createHash('sha256').update(key).digest('hex'),cached=modelCatalogs.get(cacheKey);
 if(!refresh&&cached&&cached.expires>Date.now())return cached.value;
 const models=[];let token='';
 for(let page=0;page<8;page++){
  const query=new URLSearchParams({pageSize:'100'});if(token)query.set('pageToken',token);
  const data=await jsonRequest('https://generativelanguage.googleapis.com/v1beta/models?'+query,{'x-goog-api-key':key},undefined,'GET');
  if(!Array.isArray(data.models))throw err(502,'provider_catalog_invalid',"The Gemini model list could not be read.");
  for(const item of data.models){
   const id=typeof item.name==='string'?item.name.replace(/^models\//,''):'';
   if(!/^gemini-[A-Za-z0-9._-]{1,90}$/.test(id)||!item.supportedGenerationMethods?.includes('generateContent')||/tts|audio|robotics|deep-research/i.test(id))continue;
   models.push({id,name:typeof item.displayName==='string'?item.displayName.slice(0,120):id});
  }
  token=typeof data.nextPageToken==='string'?data.nextPageToken:'';if(!token)break;
  if(page===7)throw err(502,'provider_catalog_large',"The Gemini model list is too large.");
 }
 const unique=[...new Map(models.map(m=>[m.id,m])).values()];
 const textModels=unique.filter(m=>!m.id.includes('image')),imageModels=unique.filter(m=>m.id.includes('image'));
 if(!textModels.length)throw err(502,'provider_catalog_empty',"This API key returned no available Gemini text models.");
 // Prefer stable lightweight models over preview or reasoning-heavy presets.
 const score=m=>(/preview|exp(?:erimental)?/.test(m.id)?0:100)+(/flash/.test(m.id)?20:0)+(/lite/.test(m.id)?5:0);
 textModels.sort((a,b)=>score(b)-score(a)||b.id.localeCompare(a.id,undefined,{numeric:true}));
 const value={textModels,imageModels,textModel:textModels[0].id,imageModel:imageModels[0]?.id||'',image:imageModels.length>0,live:true};
 for(const [id,entry]of modelCatalogs)if(entry.expires<=Date.now())modelCatalogs.delete(id);
 if(modelCatalogs.size>=500)modelCatalogs.delete(modelCatalogs.keys().next().value);
 modelCatalogs.set(cacheKey,{value,expires:Date.now()+5*60_000});return value;
}

// deepseek-flash thinks before answering by default, and the chain of thought
// counts against max_tokens (API docs, Thinking Mode). A budget sized for the
// answer alone ran out mid-JSON, so the thinking gets its own allowance on top.
// Maximum output is 384K, far above this.
const DEEPSEEK_THINKING_ALLOWANCE = 16000;
export async function generateText({ provider, model, key, system, prompt, images = [], imageDetail = 'low', maxTokens = 2400, jsonSchema = null }) {
  let result, text;
  if (provider === PLANS_PROVIDER) {
    // The plan answers through the Codex CLI in the bridge container. No key is
    // involved: the owner's login lives there, not here. Ownership and the
    // conversation id are checked inside planCompletion.
    // Same contract as every other provider: { text, usage }. Returning the bare
    // string made every stage read result.text as undefined and report an
    // unreadable answer although Codex had replied.
    text = await planCompletion({ model, system, prompt, images, jsonSchema, maxTokens });
    result = {};
  } else if (provider === 'openai' && /codex/i.test(model)) {
    result = await jsonRequest('https://api.openai.com/v1/responses', { Authorization: `Bearer ${key}` }, { model, instructions:system, input:[{role:'user',content:[{type:'input_text',text:prompt},...images.map(x=>({type:'input_image',image_url:`data:${x.mime};base64,${x.data}`,detail:imageDetail}))]}], max_output_tokens:maxTokens, ...(jsonSchema?{text:{format:{type:'json_schema',name:'content_plan',strict:true,schema:jsonSchema}}}:{}) });
    text = result.output_text || result.output?.flatMap(item=>item.content||[]).filter(part=>part.type==='output_text').map(part=>part.text).join('\n');
  } else if (provider === 'openai') {
    const content = [{ type: 'text', text: prompt }, ...images.map(x => ({ type: 'image_url', image_url: { url: `data:${x.mime};base64,${x.data}`, detail: imageDetail } }))];
    result = await jsonRequest('https://api.openai.com/v1/chat/completions', { Authorization: `Bearer ${key}` }, { model, ...(jsonSchema?{response_format:{type:'json_schema',json_schema:{name:'content_plan',strict:true,schema:jsonSchema}}}:{}), max_completion_tokens: maxTokens, messages: [{ role: 'system', content: system }, { role: 'user', content }] });
    text = result.choices?.[0]?.message?.content;
  } else if (provider === 'deepseek') {
    // DeepSeek reads no images. The owner chose DeepSeek first for every text
    // stage, so images are left out and the model is told so plainly: it must
    // not describe or judge what it was not shown.
    const blind = images.length ? `\nIMPORTANT: ${images.length} image(s) belong to this request but could not be shown to you. Do not describe, judge or claim anything about how they look. Work from the text only, and where the task asks for visual inspection, say plainly that the images were not inspected and human verification is required.` : '';
    // JSON mode is json_object (no strict schema), so the schema travels in the
    // system prompt; the stage still validates what comes back.
    const sys = `${system}${blind}${jsonSchema ? `\nReturn ONLY one JSON object, no prose and no code fence, that matches this JSON Schema exactly:\n${JSON.stringify(jsonSchema)}` : ''}`;
    result = await jsonRequest('https://api.deepseek.com/chat/completions', { Authorization: `Bearer ${key}` }, { model, max_tokens: maxTokens + DEEPSEEK_THINKING_ALLOWANCE, messages: [{ role: 'system', content: sys }, { role: 'user', content: prompt }], ...(jsonSchema ? { response_format: { type: 'json_object' } } : {}) });
    text = result.choices?.[0]?.message?.content;
  } else if (provider === 'anthropic') {
    result = await jsonRequest('https://api.anthropic.com/v1/messages', { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, { model, ...(jsonSchema?{tools:[{name:'submit_content_plan',description:'Return the structured content plan.',input_schema:jsonSchema}],tool_choice:{type:'tool',name:'submit_content_plan'}}:{}), max_tokens: maxTokens, system, messages: [{ role: 'user', content: [...images.map(x => ({ type: 'image', source: { type: 'base64', media_type: x.mime, data: x.data } })), { type: 'text', text: prompt }] }] });
    const tool=jsonSchema&&result.content?.find(c=>c.type==='tool_use'&&c.name==='submit_content_plan');
    text=tool?JSON.stringify(tool.input):result.content?.filter(c => c.type === 'text').map(c => c.text).join('\n');
  } else if (provider === 'gemini') {
    result = await jsonRequest(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': key }, { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: prompt }, ...images.map(x => ({ inlineData: { mimeType: x.mime, data: x.data } }))] }], generationConfig: { maxOutputTokens: Math.max(4096, maxTokens), ...(jsonSchema?{responseMimeType:'application/json',responseJsonSchema:jsonSchema}:{}) } });
    text = result.candidates?.[0]?.content?.parts?.filter(p => p.text).map(p => p.text).join('\n');
  } else throw err(400, 'provider_invalid', "Unsupported provider.");
  // A reply that stopped at the token limit is incomplete JSON for the stages
  // that ask for it; callers retry with more room when this is set.
  const stop = result?.choices?.[0]?.finish_reason || result?.stop_reason || result?.candidates?.[0]?.finishReason || result?.incomplete_details?.reason || '';
  const truncated = ['length', 'max_tokens', 'MAX_TOKENS', 'max_output_tokens'].includes(stop);
  if (typeof text !== 'string' || !text.trim() || text.length > 40000) {
    if (truncated) throw err(422, 'provider_truncated', "The model used its whole answer budget before finishing.");
    throw err(502, 'provider_response_invalid', "Provider did not return usable text.");
  }
  return { text, usage: result.usage || result.usageMetadata || null, truncated };
}

export async function generateImage({ provider, model, key, prompt, references = [], aspect = 'square' }) {
  const tall = aspect === 'story';
  if(provider==='openai'&&typeof prompt==='string'&&prompt.length>32000)throw err(400,'image_prompt_too_long','The image prompt exceeds OpenAI’s 32,000-character limit. Shorten the image instructions before retrying.');
  let result, base64;
  if (provider === 'openai') {
    if (references.length) {
      const form = new FormData();
      // Only the gpt-image-1 line accepts input_fidelity. gpt-image-2 and later
      // hold every supplied reference at high fidelity on their own and reject
      // the parameter outright with invalid_input_fidelity_model, so omitting it
      // keeps brand-reference fidelity rather than giving it up.
      const fidelity = /^gpt-image-1/.test(String(model)) ? { input_fidelity: 'high' } : {};
      for (const [k,v] of Object.entries({ model, prompt, n: '1', size: tall ? '1024x1536' : '1024x1024', output_format: 'png', ...fidelity })) form.append(k,v);
      references.forEach((ref,i) => form.append('image[]',new Blob([ref.buffer],{type:ref.mime}),`reference-${i+1}.${ref.mime==='image/png'?'png':'jpg'}`));
      result = await jsonRequest('https://api.openai.com/v1/images/edits', { Authorization: `Bearer ${key}` }, form);
    } else {
      result = await jsonRequest('https://api.openai.com/v1/images/generations', { Authorization: `Bearer ${key}` }, { model, prompt, n: 1, size: tall ? '1024x1536' : '1024x1024', output_format: 'png' });
    }
    base64 = result.data?.[0]?.b64_json;
  } else if (provider === 'gemini') {
    result = await jsonRequest(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': key }, { contents: [{ role: 'user', parts: [...references.map(ref=>({inlineData:{mimeType:ref.mime,data:ref.buffer.toString('base64')}})),{ text: prompt }] }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'], ...(tall ? { imageConfig: { aspectRatio: '9:16' } } : {}) } });
    base64 = result.candidates?.[0]?.content?.parts?.find(p => p.inlineData?.mimeType?.startsWith('image/'))?.inlineData?.data;
  } else if (provider === PLANS_PROVIDER) {
    // Codex's built-in image_gen tool, on the Owner's ChatGPT login. No key.
    result = {};
    base64 = (await planImage({ prompt, references })).base64;
  } else throw err(400, 'image_provider_invalid', "Choose OpenAI, Gemini or Your plans for image generation. Claude does not generate images.");
  if (typeof base64 !== 'string' || base64.length > 12 * 1024 * 1024) throw err(502, 'provider_image_invalid', "Provider did not return a valid image, up to 8 MB.");
  return { buffer: Buffer.from(base64, 'base64'), usage: result.usage || result.usageMetadata || null };
}
