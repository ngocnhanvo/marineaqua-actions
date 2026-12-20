const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const wp='https://admin.marine-aqua.vn';
(async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  assert.ok(process.env.WP_ADMIN_USERNAME&&process.env.WP_ADMIN_PASSWORD,'Missing configured production QA account');
  const page=await browser.newPage({viewport:{width:1280,height:850}});
  page.setDefaultTimeout(20000);
  for(let retry=0;retry<2;retry++){
   await page.goto(wp+'/wp-login.php',{waitUntil:'domcontentloaded'});
   if(!page.url().includes('wp-login.php'))break;
   await page.locator('#user_login').fill(process.env.WP_ADMIN_USERNAME);
   await page.locator('#user_pass').fill(process.env.WP_ADMIN_PASSWORD);
   await page.locator('#wp-submit').click();
   if(!page.url().includes('wp-login.php'))break;
  }
  assert.ok(!page.url().includes('wp-login.php'),'WordPress test login failed');
  const mutations=[];
  page.on('request',req=>{
   const p=new URL(req.url()).pathname;
   if(req.method()==='POST' && /\/esc-builder\/v1\/(insert|delete|swap|save|update)/.test(p))mutations.push(p);
  });
  const started=performance.now();
  await page.goto(wp+'/wp-admin/edit.php?post_type=page&page=esc-visual-builder&esc_vb_page=82454',{waitUntil:'domcontentloaded'});
  await page.locator('#esc-vb-app').waitFor();
  const shell=Math.round(performance.now()-started);
  assert.equal(await page.locator('#esc-vb-page').inputValue(),'82454');
  const side=page.locator('#esc-vb-sidebar');
  assert.ok(await side.isVisible(),'Inspector should keep the preview width stable like Aqua');
  assert.ok(await page.locator('#esc-vb-item-panel').isHidden(),'No item inspector before clicking');
  assert.equal(await page.locator('#esc-vb-sidebar-toggle').count(),0);
  const frame=page.frameLocator('#esc-vb-frame');
  const section=frame.locator('[data-tablepress-preview="home_04"]:visible').first();
  await section.waitFor({state:'visible',timeout:55000});
  const preview=Math.round(performance.now()-started);
  await page.waitForFunction(()=>document.querySelectorAll('#esc-vb-page option').length>1);
  assert.equal(await page.locator('#esc-vb-page').inputValue(),'82454');
  let schemaReads=0,textReads=0;
  page.on('request',req=>{
    const path=new URL(req.url()).pathname;
    if(path.endsWith('/editable-text'))textReads++;
  });
  await page.route(url=>url.pathname.endsWith('/esc-builder/v1/item-schema'),async route=>{
    schemaReads++;
    // Exercise the real pending state without changing any response or CMS data.
    await new Promise(resolve=>setTimeout(resolve,850));
    await route.continue();
  });
  const skeleton=page.locator('#esc-vb-selection-skeleton');
  const editor=page.locator('#esc-vb-text-editor');
  const order=page.locator('#esc-vb-section-order-panel');
  const refresh=page.locator('#esc-vb-refresh-section');
  assert.equal(schemaReads,0);
  await section.click({position:{x:5,y:5}});
  await skeleton.waitFor({state:'visible'});
  assert.equal(await side.getAttribute('aria-busy'),'true');
  assert.ok(await order.isHidden()&&await editor.isHidden(),'Only skeleton is visible while waiting');
  const newItem=page.locator('#esc-vb-item-new');
  await newItem.waitFor({state:'visible'});
  await skeleton.waitFor({state:'hidden'});
  assert.equal(await side.getAttribute('aria-busy'),'false');
  assert.ok(await editor.isHidden(),'A section click must not show an unrelated text form');
  assert.ok(await order.isVisible()&&await refresh.isVisible());
  assert.equal(await side.evaluate(node=>node.lastElementChild.id),'esc-vb-section-order-panel');
  const buttonOrder=await order.locator('.esc-vb-section-footer-actions button').evaluateAll(nodes=>nodes.filter(n=>getComputedStyle(n).display!=='none').map(n=>n.id));
  assert.deepEqual(buttonOrder,['esc-vb-section-order-open','esc-vb-refresh-section']);
  assert.equal(textReads,0,'No editable-text request for a generic selection');
  assert.equal(schemaReads,1);
  await section.click({position:{x:5,y:5}});
  assert.ok(await skeleton.isHidden(),'Known section should render instantly from the selection cache');
  assert.equal(schemaReads,1,'Repeated click should reuse canonical schema within the current session');
  await newItem.click();
  const dialog=page.locator('#esc-vb-item-dialog');
  await dialog.waitFor({state:'visible'});
  await dialog.locator('input[type=search]').fill('A');
  const rows=dialog.locator('.esc-vb-product-results > button');
  await rows.first().waitFor({state:'visible'});
  for(const width of [1280,800,390]){
    await page.setViewportSize({width,height:850});
    const data=await rows.evaluateAll(nodes=>nodes.map((node,index)=>{
      const box=node.getBoundingClientRect(),range=document.createRange();
      range.selectNodeContents(node);
      const t=range.getBoundingClientRect();
      return t.top>=box.top-1&&t.bottom<=box.bottom+1&&t.right<=box.right+1&&
        (index===0||nodes[index-1].getBoundingClientRect().bottom<=box.top);
    }));
    assert(data.length>0&&data.every(Boolean),'Product rows overlapped at '+width+'px');
  }
  const eligible=dialog.locator('.esc-vb-product-results > button:not(:disabled)').first();
  await eligible.click();
  assert.equal(await dialog.locator('#esc-vb-item-confirm').isEnabled(),true);
  await dialog.getByRole('button',{name:'Hủy',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  assert.deepEqual(mutations,[]);
  console.log('MARINE_BUILDER_PRODUCTION=PASS home_04 search, 3 viewports, select/cancel, skeleton on actual cold click, cached click, Aqua inspector ordering, no CMS writes');
  console.log(`MARINE_BUILDER_TIMING shell_ms=${shell} preview_visible_ms=${preview}`);
 }finally{await browser.close();}
})().catch(e=>{
 const sanitized=String(e?.message||e).replace(/([?&]ticket=)[a-f0-9]+/gi,'$1[redacted]');
 console.error(sanitized);process.exitCode=1;
});
