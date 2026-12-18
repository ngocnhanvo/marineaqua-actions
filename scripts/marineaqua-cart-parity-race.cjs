const { chromium }=require('playwright');
const assert=require('node:assert/strict');
const origin='https://marine-aqua.vn', key='marine-qa-isolated-race';
const ids={a:'a'.repeat(32), b:'b'.repeat(32)};
const local=(id,qty,name)=>({item_key:id,_id:id===ids.a?1:2,_name:name,itemName:{vi:name},
 quantity:qty,itemCurrency:{vi:'VND'},itemPriceCart:{vi:10000},totals:{subtotal:qty*10000,subtotal_tax:0}});
const raw=(id,qty,name)=>({item_key:id,id:id===ids.a?1:2,cart_item_data:{_name:name},quantity:{value:qty},
 slug:name,price:'10000',totals:{subtotal:qty*10000,subtotal_tax:0}});
const cart=(a,b,display=false)=>{
 const item=display?local:raw;
 const items=[...(a?[item(ids.a,a,'QA Aqua A')]:[]),...(b?[item(ids.b,b,'QA Aqua B')]:[])];
 return {cart_key:key,items,currency:{currency_code:'VND'},totals:{subtotal:(a+b)*10000,subtotal_tax:0,total_tax:0,discount_total:0,discount_tax:0,total:(a+b)*10000},coupons:[]};
};
const deferred=()=>{let resolve;const value=new Promise(r=>resolve=r);return {value,resolve};};
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
 try{
  for(const width of [1440,390]){
   const context=await browser.newContext({viewport:{width,height:950},serviceWorkers:'block'});
   await context.addInitScript(({state})=>{
    try {if(location.hostname==='marine-aqua.vn'&&!localStorage.getItem('esc-cart-storage')) localStorage.setItem('esc-cart-storage',JSON.stringify(state));}catch{}
   },{state:{state:{cartKey:key,items:cart(1,1,true).items,total:20000,subtotal:20000,coupons:[]},version:0}});
   const stale=deferred(),readSeen=deferred(),editSeen=deferred(),allowQuantity=deferred();
   let realOrders=0;
   const writes=[];
   await context.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url());
    if(url.origin!==origin||!url.pathname.startsWith('/api/cart')) {
     if(!['GET','HEAD'].includes(req.method())) return route.abort();
     return route.continue();
    }
    if(url.pathname==='/api/cart'&&req.method()==='GET'){
     assert.equal(url.searchParams.get('cart_key'),key);
     readSeen.resolve();
     await stale.value;
     return route.fulfill({json:{ok:true,data:cart(1,1,true)}});
    }
    if(url.pathname==='/api/cart/update'&&req.method()==='POST'){
     const body=req.postDataJSON();assert.equal(body.cart_key,key);assert.equal(body.item_key,ids.a);
     writes.push(['quantity',body.quantity]);editSeen.resolve();
     await allowQuantity.value;
     return route.fulfill({json:{ok:true,data:cart(body.quantity,1)}});
    }
    if(url.pathname==='/api/cart/del'&&req.method()==='POST'){
     const body=req.postDataJSON();assert.equal(body.cart_key,key);assert.equal(body.item_key,ids.b);
     writes.push(['remove',body.item_key]);
     return route.fulfill({json:{ok:true,data:cart(2,0)}});
    }
    if(url.pathname==='/api/cart/checkout') realOrders++;
    return route.abort();
   });
   const page=await context.newPage();
   await page.goto(origin+'/gio-hang',{waitUntil:'commit',timeout:30000});
   const aplus=page.locator(`.btn-qty-plus[data-key="${ids.a}"]`);
   const aminus=page.locator(`.btn-qty-minus[data-key="${ids.a}"]`);
   const remove=page.locator(`.btn-remove-item[data-key="${ids.b}"]`);
   await aplus.waitFor();
   await readSeen.value;
   const btn=await aplus.elementHandle();
   await aplus.click();await aplus.click();await aminus.click();await remove.click();
   assert.equal(await aplus.getAttribute('data-qty'),'2');
   assert.equal(await remove.count(),0);
   assert.equal(await page.locator('#btn-proceed-checkout').getAttribute('aria-disabled'),'true');
   assert.deepEqual(writes,[]);
   assert.equal(await btn.evaluate(el=>el.isConnected),true);
   stale.resolve();await editSeen.value;
   assert.equal(await aplus.getAttribute('data-qty'),'2');
   assert.equal(await remove.count(),0);
   allowQuantity.resolve();
   await page.waitForFunction(()=>document.getElementById('btn-proceed-checkout')?.getAttribute('href')?.includes('marine-qa-isolated-race'));
   assert.deepEqual(writes,[['quantity',2],['remove',ids.b]]);
   assert.equal(await aplus.getAttribute('data-qty'),'2');
   assert.equal(await remove.count(),0);
   const result=await page.evaluate(()=>JSON.parse(localStorage.getItem('esc-cart-storage')).state);
   assert.equal(result.items.length,1);assert.equal(result.items[0].quantity,2);assert.equal(realOrders,0);
   console.log('MARINE_CART_STALE_REFRESH_RACE=PASS width='+width+' writes=2 orders=0');
   await context.close();
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
