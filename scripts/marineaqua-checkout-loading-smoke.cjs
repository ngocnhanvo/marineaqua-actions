const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const origin='https://marine-aqua.vn', key='diagnostic_cart_only';
const product={_id:123,item_key:'diagnostic_item_key',itemName:{vi:'Sản phẩm QA'},_name:'test',
  quantity:{value:1},itemCurrency:{vi:'VND'},itemPriceCart:{vi:100000},totals:{subtotal:100000,subtotal_tax:0}};
async function session(browser, viewport) {
 const ctx=await browser.newContext({serviceWorkers:'block', viewport});
 let cartCalls=0,gatewayCalls=0,orderRequests=0,removeCalls=0;
 let releaseCart,releaseGate;
 const cartGate=new Promise(r=>releaseCart=r),methodGate=new Promise(r=>releaseGate=r);
 const profile={state:{cartKey:key,items:[product],total:100000,subtotal:100000,discount_total:0,coupons:[]},version:0};
 await ctx.addInitScript(({item})=>{
  if(location.hostname==='marine-aqua.vn'&&!localStorage.getItem('esc-cart-storage')) localStorage.setItem('esc-cart-storage',JSON.stringify(item));
 },{item:profile});
 await ctx.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if (req.method()==='POST' && url.origin===origin && url.pathname==='/api/cart/del') {
   const data=req.postDataJSON();
   assert.deepEqual(data,{cart_key:key,item_key:product.item_key});
   removeCalls++;
   return route.fulfill({json:{ok:true,data:{cart_key:key,items:[],totals:{total:0,subtotal:0},coupons:[]}}});
  }
  if(req.method()!=='GET'&&req.method()!=='HEAD') {
   if(url.pathname==='/api/cart/checkout')orderRequests++;
   return route.abort();
  }
  if(url.origin===origin&&url.pathname==='/api/cart'){
   cartCalls++;
   assert.equal(url.searchParams.get('cart_key'),key);
   await cartGate;
   return route.fulfill({json:{ok:true,data:{cart_key:key,items:[product],totals:{total:100000,subtotal:100000,subtotal_tax:0,total_tax:0,discount_total:0,discount_tax:0},coupons:[]}}});
  }
  if(url.origin===origin&&url.pathname==='/api/cart/payment-methods'){
   gatewayCalls++;
   await methodGate;
   return route.fulfill({json:{ok:true,methods:[{id:'cod',title:'COD'},{id:'bacs',title:'Chuyển khoản'}]}});
  }
  return route.continue();
 });
 return {ctx,releaseCart,releaseGate,counts:()=>({cartCalls,gatewayCalls,orderRequests}),removed:()=>removeCalls};
}
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
 try {
  for (const width of [1440, 390]) {
   const cart=await session(browser, {width,height:900}), cp=await cart.ctx.newPage();
   await cp.goto(origin+'/gio-hang',{waitUntil:'commit',timeout:30000});
   await cp.getByText('Sản phẩm QA',{exact:true}).waitFor({timeout:25000});
   await cp.evaluate(()=>document.fonts.ready);
   assert.equal(new URL(cp.url()).search,'');
   assert.equal(await cp.locator('#btn-proceed-checkout').getAttribute('aria-disabled'),'true');
   assert.equal(await cp.locator('#btn-proceed-checkout').getAttribute('href'),null);
   const before = await cp.locator('#cart-list-container').evaluate(el => {
    window.__marineCartControl = el.querySelector('.btn-qty-plus');
    return el.getBoundingClientRect().top + scrollY;
   });
   cart.releaseCart();cart.releaseGate();
   await cp.waitForFunction(()=> document.querySelector('#btn-proceed-checkout')?.getAttribute('href')?.includes('diagnostic_cart_only'));
   const impact=await cp.locator('#cart-list-container').evaluate((el,start)=>{
    return {shift:Math.round((el.getBoundingClientRect().top+scrollY-start)*10)/10,
      sameNode:window.__marineCartControl===el.querySelector('.btn-qty-plus'),
      navigations:performance.getEntriesByType('navigation').length};
   },before);
   console.log('MARINE_CART_HYDRATION_GEOMETRY',width,JSON.stringify(impact));
   assert.ok(Math.abs(impact.shift)<=1.5,'cart rows moved during hydration');
   assert.equal(impact.sameNode,true,'unchanged quantity control was remounted');
   assert.equal(impact.navigations,1);
   await cp.locator('#cart-list-container .btn-remove-item').click();
   await cp.locator('#cart-empty-view').waitFor({state:'visible'});
   assert.equal(cart.removed(),1);
   console.log('MARINE_CART_REMOVE_BROWSER=PASS width='+width);
   assert.deepEqual(cart.counts(),{cartCalls:1,gatewayCalls:0,orderRequests:0});
   await cart.ctx.close();
  }

  const checkout=await session(browser, {width:1440,height:900}), page=await checkout.ctx.newPage();
  const checkoutErrors=[];page.on('pageerror',e=>checkoutErrors.push(e.message));
  await page.goto(origin+'/thanh-toan',{waitUntil:'commit',timeout:30000});
  await page.locator('#billing_tenchuthe').waitFor({timeout:25000});
  assert.equal(await page.locator('#submit-checkout-btn').isDisabled(),true);
  await page.getByText('Sản phẩm QA',{exact:true}).waitFor({timeout:25000});
  checkout.releaseGate();
  await page.locator('#checkout-payment-options input').last().waitFor({timeout:20000});
  assert.equal(await page.locator('#checkout-payment-options input').count(),2);
  await page.locator('#terms-checkbox').check();
  assert.equal(await page.locator('#submit-checkout-btn').isDisabled(),true);
  checkout.releaseCart();
  await page.waitForFunction(()=>document.querySelector('#submit-checkout-btn')?.disabled===false);
  assert.match(await page.locator('[data-checkout-shipping-fee]').innerText(),/thỏa thuận/i);
  assert.deepEqual(checkout.counts(),{cartCalls:1,gatewayCalls:1,orderRequests:0});
  if(checkoutErrors.length)console.log('CHECKOUT_PAGE_ERRORS',checkoutErrors.slice(0,3));
  await checkout.ctx.close();
  console.log('MARINE_DELAYED_CART_GATEWAY_BROWSER=PASS blocked_real_orders=1');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
