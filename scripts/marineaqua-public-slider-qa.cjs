const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
 const host='https://marine-aqua.vn';
 const browser=await chromium.launch({headless:true});
 const failures=[];
 try{
  for(const width of [1440,390]){
   const page=await browser.newPage({viewport:{width,height:900},reducedMotion:'reduce'});
   for(const route of ['/','/trang-chu']){
    const errors=[];const onerr=e=>errors.push(String(e));page.on('pageerror',onerr);
    const response=await page.goto(host+route+'?qa-marine-slider='+Date.now(),{waitUntil:'load',timeout:45000});
    assert.equal(response.status(),200);
    const slider=page.locator('[data-home-slider]:visible').first();
    await slider.waitFor();
    const html=await response.text();
    const marker=html.match(/<!--marine-live:home_00:\d+:begin-->/)?.[0];
    const fragment=marker?html.slice(html.indexOf(marker),html.indexOf(marker.replace(':begin',':end'))):'';
    const moduleTags=await page.locator('script[type=module][src]').evaluateAll(ns=>ns.map(n=>new URL(n.src).pathname));
    const slides=slider.locator('[data-home-slide]');
    const chosen=()=>slides.evaluateAll(nodes=>nodes.findIndex(n=>n.getAttribute('aria-hidden')==='false'));
    const count=await slides.count(),start=await chosen();
    try{
      assert(start>=0);
      if(count>1){
        const next=slider.locator('[data-slider-next]');
        if(await next.isVisible()){
          await next.click();assert.equal(await chosen(),(start+1)%count,'Next arrow');
          await slider.locator('[data-slider-prev]').click();assert.equal(await chosen(),start,'Previous arrow');
        }
        const n=(start+1)%count;
        await slider.locator('[data-slider-dot]').nth(n).click();
        assert.equal(await chosen(),n,'Dot should change active slide');
      }else if(width>767)throw Error('Desktop banner fixture must have more than one slide');
      for(const sel of ['[data-certificate-slider]','[data-customer-slider]']){
        const slider=page.locator(sel).first();
        if(await slider.count())assert.equal(await slider.getAttribute('data-slider-ready'),'true',sel+' controller should start');
      }
    }catch(e){failures.push({route,width,reason:e.message});}
    const hydrated=await slider.getAttribute('data-slider-media');
    console.log('MARINE_HERO_OBS '+JSON.stringify({route,width,count,start,variant:hydrated,marker,fragmentHasScript:/<script\b/i.test(fragment),badModules:moduleTags.filter(s=>s.endsWith('.astro')),cache:response.headers()['cache-control'],errors}));
    page.off('pageerror',onerr);
   }
   await page.close();
  }
  assert.deepEqual(failures,[]);console.log('MARINE_HERO_NAVIGATION=PASS');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
