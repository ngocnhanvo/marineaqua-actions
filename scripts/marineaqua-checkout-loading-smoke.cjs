const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const origin='https://marine-aqua.vn', key='diagnostic_cart_only';
const product={_id:123,item_key:'diagnostic_item_key',itemName:{vi:'Sản phẩm QA'},_name:'test',
  quantity:{value:1},itemCurrency:{vi:'VND'},itemPriceCart:{vi:100000},totals:{subtotal:100000}};
async function session(browser) {
 const ctx=await browser.newContext({serviceWorkers:'block'});
 let cartCalls=0,gatewayCalls=0,orderRequests=0;
 let releaseCart,releaseGate;
 const cartGate=new Promise(r=>releaseCart=r),methodGate=new Promise(r=>releaseGate=r);
 const profile={state:{cartKey:key,items:[product],total:100000,subtotal:100000,discount_total:0,coupons:[]},version:0};
 await ctx.addInitScript(({item})=>{
  if(location.hostname==='marine-aqua.vn'&&!localStorage.getItem('esc-cart-storage')) localStorage.setItem('esc-cart-storage',JSON.stringify(item));
 },{item:profile});
 await ctx.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(req.method()!=='GET'&&req.method()!=='HEAD') {
   if(url.pathname==='/api/cart/checkout')orderRequests++;
   return route.abort();
  }
  if(url.origin===origin&&url.pathname==='/api/cart'){
   cartCalls++;
   assert.equal(url.searchParams.get('cart_key'),key);
   await cartGate;
   return route.fulfill({json:{ok:true,data:{cart_key:key,items:[product],totals:{total:100000,subtotal:100000},coupons:[]}}});
  }
  if(url.origin===origin&&url.pathname==='/api/cart/payment-methods'){
   gatewayCalls++;
   await methodGate;
   return route.fulfill({json:{ok:true,methods:[{id:'cod',title:'COD'},{id:'bacs',title:'Chuyển khoản'}]}});
  }
  return route.continue();
 });
 return {ctx,releaseCart,releaseGate,counts:()=>({cartCalls,gatewayCalls,orderRequests})};
}
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
 try {
  const cart=await session(browser), cp=await cart.ctx.newPage();
  const errors=[];cp.on('pageerror',e=>errors.push(e.message));
  await cp.goto(origin+'/gio-hang',{waitUntil:'commit',timeout:30000});
  await cp.getByText('Sản phẩm QA',{exact:true}).waitFor({timeout:25000});
  assert.equal(new URL(cp.url()).search,'');
  assert.equal(await cp.locator('#btn-proceed-checkout').getAttribute('aria-disabled'),'true');
  assert.equal(await cp.locator('#btn-proceed-checkout').getAttribute('href'),null);
  cart.releaseCart();cart.releaseGate();
  await cp.waitForFunction(()=> document.querySelector('#btn-proceed-checkout')?.getAttribute('href')?.includes('diagnostic_cart_only'));
  assert.deepEqual(cart.counts(),{cartCalls:1,gatewayCalls:0,orderRequests:0});
  if(errors.length)console.log('CART_PAGE_ERRORS',errors.slice(0,3));
  await cart.ctx.close();

  const checkout=await session(browser), page=await checkout.ctx.newPage();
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
