import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const wp='https://admin.marine-aqua.vn', site='https://marine-aqua.vn';
const routes=['/','/trang-chu'];
const read=async url=>{const r=await fetch(url+(url.includes('?')?'&':'?')+'marine_banner_seo_qa='+Date.now(),{headers:{'Cache-Control':'no-cache'},signal:AbortSignal.timeout(25000)});assert.equal(r.status,200,url);return r};
const marker=await (await read(site+'/marineaqua-staging-build.json')).json();
assert.equal(marker.target,'marine-aqua.vn');
const table=async()=>await (await read(wp+'/wp-json/tablepress/v1/table/home_00')).json();
const before=await table();assert.equal(before.id,'home_00');assert.ok(before.items.length>1);
const originalNames=new Set();
for(const item of before.items){
  for(const match of JSON.stringify(item.image??item).matchAll(/\/wp-content\/uploads\/[^\s"'<>\\?,]+/g)){
    const raw=decodeURIComponent(match[0].split('/').pop());
    originalNames.add(raw.replace(/\.[^.]+$/,''));
  }
}
assert.ok(originalNames.size>1,'read original banner names from actual CMS rows');
const isNamed=src=>[...originalNames].some(name=>{const prefix='/images/pages/'+name+'-';return src.startsWith(prefix)&&/^(40|150|300|480|640|768|1024|1536|2560)w\.webp$/.test(src.slice(prefix.length));});
console.log('SOURCE_BANNER_FILENAMES='+JSON.stringify([...originalNames]));
const browser=await chromium.launch({headless:true});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
try {
 const admin=await browser.newPage();
 await admin.goto(wp+'/wp-login.php',{waitUntil:'domcontentloaded'});
 assert.equal(new URL(admin.url()).origin,wp);
 await admin.locator('#user_login').fill(process.env.WP_ADMIN_USERNAME);
 await admin.locator('#user_pass').fill(process.env.WP_ADMIN_PASSWORD);
 await Promise.all([admin.waitForURL(u=>u.origin===wp&&u.pathname.startsWith('/wp-admin'),{timeout:40000}),admin.locator('#wp-submit').click()]);
 await admin.goto(wp+'/wp-admin/admin.php?page=tablepress&action=edit&table_id=home_00',{waitUntil:'domcontentloaded',timeout:50000});
 assert.equal(new URL(admin.url()).origin,wp);assert.equal(new URL(admin.url()).searchParams.get('table_id'),'home_00');
 await admin.waitForFunction(()=>Boolean(window.tp?.editor?.getData),null,{timeout:30000});
 const find=admin.getByRole('button',{name:/^(Save Changes|Lưu thay đổi)$/i}).or(admin.locator('input[type=submit][value="Save Changes"],#tablepress-button-save-changes')).filter({visible:true});
 assert.ok(await find.count()>0,'native Save Changes present');
 const saved=new Promise(resolve=>{
   const listener=r=>{if(r.request().method()==='POST'&&r.url().includes('admin-ajax.php')&&String(r.request().postData()||'').includes('tablepress_save_table')){admin.off('response',listener);resolve(r);}};
   admin.on('response',listener);
 });
 const start=Date.now();
 await find.first().click({timeout:15000});
 const response=await Promise.race([saved,pause(30000).then(()=>null)]);
 assert.ok(response&&response.status()===200,'native table save acknowledged');
 const after=await table();assert.deepEqual(after.items,before.items,'native no-op save preserves banner rows');
 console.log('NATIVE_SAVE_NO_CONTENT_CHANGE=PASS rows='+before.items.length);
 const publicPage=await browser.newPage({viewport:{width:1440,height:900}});
 let checked=false;
 for(let tries=0;tries<20;tries++){
   checked=true;
   for(const route of routes){
     const body=await(await read(site+route)).text();
     const hero=(body.match(/<section[^>]*data-home-banner-section[^>]*>[\s\S]*?<\/section>/gi)||[]).join('');
     if(!hero.includes('/images/pages/')||hero.includes('/images/pages/marine-live-v1-')||hero.includes('admin.marine-aqua.vn/wp-content/uploads/')) checked=false;
   }
   if(checked)break;
   await pause(3000);
 }
 assert.ok(checked,'both public hero fragments must publish static local WebP');
 console.log('LIVE_BUILD_PUBLIC_STATIC_ROUTES=PASS elapsed_ms='+String(Date.now()-start));
 const validated=new Set();
 for(const route of routes){
   for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
     const variant=viewport.width<640?'mobile':'desktop';
     const section='[data-home-banner-section][data-marine-home-variant="'+variant+'"]';
     await publicPage.setViewportSize(viewport);
     await publicPage.goto(site+route+'?marine_banner_seo_qa='+Date.now(),{waitUntil:'domcontentloaded',timeout:30000});
     await publicPage.locator(section).waitFor({state:'visible',timeout:20000});
     const checks=await publicPage.evaluate(()=>{
       const hero=[...document.querySelectorAll('[data-home-banner-section]')];
       const attrs=['src','srcset','data-srcset','data-hero-src','data-hero-srcset'];
       const result={};
       for(const section of hero){
         const refs=[...section.querySelectorAll('img,source')].flatMap(e=>attrs.map(a=>e.getAttribute(a)).filter(Boolean)).filter(v=>!v.startsWith('data:'));
         const sources=refs.flatMap(v=>v.split(',').map(x=>x.trim().split(/\s+/)[0]));
         result[section.dataset.marineHomeVariant]=[...new Set(sources)];
       }
       const preload=[...document.querySelectorAll('link[rel=preload][as=image][imagesizes="100vw"]')].map(l=>({href:l.getAttribute('href'),media:l.getAttribute('media')}));
       return {result,preload};
     });
     const sources=[...new Set(Object.values(checks.result).flat())];
     assert.ok(sources.length>4);
     assert.ok(sources.every(isNamed),'each local path retains the exact source basename and Full Build width suffix');
     for(const name of originalNames) assert.ok(sources.some(src=>src.startsWith('/images/pages/'+name+'-')),'expected source name '+name);
     assert.equal(checks.preload.length,2);
     for(const p of checks.preload){
       const key=p.media==='(max-width: 639px)'?'mobile':'desktop';
       assert.ok(checks.result[key]?.includes(p.href),'correct preload for '+key);
     }
     const newSources=sources.filter(x=>!validated.has(x));
     await Promise.all(newSources.map(async src=>{
       const r=await publicPage.request.head(site+src,{timeout:15000});
       assert.equal(r.status(),200,'static '+src);
       assert.match(r.headers()['content-type']||'',/^image\/webp/i);validated.add(src);
       if(validated.size===1) console.log('STATIC_CACHE_CONTROL='+String(r.headers()['cache-control']||'not set'));
     }));
     const active=publicPage.locator(section+' [data-home-slide].is-active img');
     await active.waitFor({state:'visible',timeout:20000});
     await publicPage.waitForFunction(sel=>{const img=document.querySelector(sel+' [data-home-slide].is-active img');return img&&img.complete&&img.naturalWidth>1&&img.currentSrc.includes('/images/pages/')&&!img.currentSrc.includes('/marine-live-v1-')},section,{timeout:20000});
     const slides=publicPage.locator(section+' [data-home-slide]');
     if(await slides.count()>1){
       const old=await slides.evaluateAll(els=>els.findIndex(e=>e.classList.contains('is-active')));
       const next=publicPage.locator(section+' [data-slider-next]');
       if(await next.isVisible())await next.click();
       else {const dots=publicPage.locator(section+' [data-slider-dot]');await dots.nth((old+1)%(await slides.count())).click();}
       await publicPage.waitForFunction(({sel,old})=>[...document.querySelectorAll(sel+' [data-home-slide]')].findIndex(e=>e.classList.contains('is-active'))!==old,{sel:section,old},{timeout:10000});
     }
     console.log('LIVE_BANNER_BROWSER=PASS route='+route+' viewport='+viewport.width+' variants='+sources.length+' preloads='+checks.preload.length);
   }
 }
 const end=await(await read(site+'/marineaqua-staging-build.json')).json();
 assert.equal(end.release_id,marker.release_id);assert.equal(end.commit,marker.commit);
 console.log('FULL_BUILD_NOT_TRIGGERED=PASS variants_verified='+validated.size);
}finally{await browser.close()}
