const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const origin = 'https://marine-aqua.vn';
const key = 'marine-qa-totals';
const ids = ['a'.repeat(32), 'b'.repeat(32)];
const labels = ['QA Aqua A','QA Aqua B'];
const prices = [460000,100000];
const totals = (a,b) => {
 const products = a*prices[0]+b*prices[1], tax = a*46000+b*10000;
 const savings = a*23000+b*5000, savingTax=a*2300+b*500;
 return {subtotal:String(products),subtotal_tax:String(tax),discount_total:String(savings),
  discount_tax:String(savingTax),total_tax:String(tax-savingTax),total:String(products+tax-savings-savingTax)};
};
const local = (i,q) => ({ _id:i+1, item_key:ids[i], itemName:{vi:labels[i]},_name:labels[i],
 quantity:q,itemCurrency:{vi:'VND'},itemPriceCart:{vi:prices[i]},
 totals:{subtotal:q*prices[i],subtotal_tax:q*prices[i]*.1} });
const woo = (i,q) => ({ id:i+1,item_key:ids[i],slug:i?'qa-b':'qa-a',cart_item_data:{_name:labels[i]},
 quantity:{value:q},price:String(prices[i]),totals:{subtotal:q*prices[i],subtotal_tax:q*prices[i]*.1} });
const list = (type,a,b) => [...(a?[type(0,a)]:[]),...(b?[type(1,b)]:[])];
const result = (a,b) => ({ cart_key:key, items:list(woo,a,b), totals:totals(a,b),
 coupons:[{code:'qa-discount',saving:String(a*23000+b*5000)}],currency:{currency_code:'VND'} });
const defer=()=>{let resolve;return {promise:new Promise(r=>resolve=r),resolve:v=>resolve(v)}};
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
 try {
  for(const width of [1440,390]){
   const ctx=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
   const initial=totals(1,1);
   const seed={state:{cartKey:key,items:list(local,1,1),...initial,coupons:result(1,1).coupons},version:0};
   await ctx.addInitScript(({seed})=>{
    try{if(location.hostname==='marine-aqua.vn'&&!localStorage.getItem('esc-cart-storage'))localStorage.setItem('esc-cart-storage',JSON.stringify(seed));}catch{}
   },{seed});
   let order=0,index=0,removed=false,readsAfterDrop=0;const seen=[defer(),defer(),defer()],res=[defer(),defer(),defer()];
   const steps=[['update',2,2,1],['update',1,1,1],['del',undefined,1,0]];
   await ctx.route('**/*',async route=>{
    const request=route.request(), url=new URL(request.url());
    if(url.origin===origin&&url.pathname==='/api/cart'&&request.method()==='GET'){
     if (removed) readsAfterDrop++;
     const b=removed?0:1;
     return route.fulfill({json:{ok:true,data:{...result(1,b),items:list(local,1,b)}}});
    }
    if(url.origin===origin&&['/api/cart/update','/api/cart/del'].includes(url.pathname)&&request.method()==='POST'){
     const i=index++, [action,quantity,a,b]=steps[i], body=request.postDataJSON();
     assert.equal(url.pathname,'/api/cart/'+action);assert.equal(body.cart_key,key);
     assert.equal(body.item_key,ids[action==='del'?1:0]);assert.equal(body.quantity,quantity);
     seen[i].resolve();await res[i].promise;
     if (action==='del' && width===390) {
      removed=true;
      return route.abort('failed');
     }
     return route.fulfill({json:{ok:true,data:result(a,b)}});
    }
    if(url.pathname==='/api/cart/checkout')order++;
    return ['GET','HEAD'].includes(request.method())?route.continue():route.abort();
   });
   const page=await ctx.newPage();
   await page.goto(origin+'/gio-hang',{waitUntil:'commit',timeout:30000});
   function number(v) {return Number((v||'').replace(/\D/g,''));}
   const total=page.locator('#summary-total');
   const line=page.locator('#cart-list-container > div').filter({has:page.locator(`.btn-remove-item[data-key="${ids[0]}"]`)}).locator('[data-cart-line-total]');
   async function checkTotals(a,b){
    const expected=totals(a,b);
    await page.waitForFunction(x=>document.querySelector('#summary-total')?.textContent.replace(/\D/g,'')===x, expected.total);
    assert.equal(number(await line.textContent()),a*460000);
    assert.equal(number(await page.locator('#summary-subtotal').textContent()),Number(expected.subtotal));
    assert.equal(number(await page.locator('#summary-tax-total').textContent()),Number(expected.total_tax));
    assert.equal(number(await page.locator('#summary-discount-total').textContent()),Number(expected.discount_total));
   }
   await checkTotals(1,1);
   for(const [i,selector] of [`.btn-qty-plus[data-key="${ids[0]}"]`,`.btn-qty-minus[data-key="${ids[0]}"]`,`.btn-remove-item[data-key="${ids[1]}"]`].entries()){
    const previousAmount = (await total.textContent()).trim();
    await page.locator(selector).click();
    await seen[i].promise;
    await page.locator('#page-nav-indicator').waitFor({state:'visible'});
    assert.equal(await page.locator('#page-nav-indicator-spin').isVisible(),true);
    assert.equal(await total.getAttribute('aria-busy'),'true');
    assert.equal((await total.textContent()).trim(),previousAmount);
    assert.notEqual(previousAmount,'…');
    res[i].resolve();
    await checkTotals(steps[i][2],steps[i][3]);
    await page.locator('#page-nav-indicator').waitFor({state:'hidden'});
    assert.equal(await total.getAttribute('aria-busy'),'false');
   }
   assert.equal(await page.locator(`.btn-remove-item[data-key="${ids[1]}"]`).count(),0);
   assert.equal(index,3);assert.equal(order,0);
   assert.equal(readsAfterDrop,width===390?1:0);
   assert.equal(await page.evaluate(()=>performance.getEntriesByType('navigation').length),1);
   console.log('MARINE_CART_TOTALS_BROWSER=PASS width='+width+' increase=1 decrease=1 remove=1 orders=0');
   await ctx.close();
  }
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
