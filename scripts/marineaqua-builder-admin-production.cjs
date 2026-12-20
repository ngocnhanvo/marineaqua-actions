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
  assert.ok(await side.isHidden(),'Inspector should not open before selection');
  const frame=page.frameLocator('#esc-vb-frame');
  const section=frame.locator('[data-tablepress-preview="home_04"]:visible').first();
  await section.waitFor({state:'visible',timeout:55000});
  const preview=Math.round(performance.now()-started);
  await page.waitForFunction(()=>document.querySelectorAll('#esc-vb-page option').length>1);
  assert.equal(await page.locator('#esc-vb-page').inputValue(),'82454');
  const heading=section.locator('h2:visible,h3:visible').first();
  if(await heading.isVisible())await heading.click();
  else await section.click({position:{x:5,y:5}});
  await side.waitFor({state:'visible'});
  const newItem=page.locator('#esc-vb-item-new');
  await newItem.waitFor({state:'visible'});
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
  const toggle=page.locator('#esc-vb-sidebar-toggle');
  await toggle.click();
  assert.ok(await side.isHidden());
  await toggle.click();
  assert.ok(await side.isVisible());
  assert.deepEqual(mutations,[]);
  console.log('MARINE_BUILDER_PRODUCTION=PASS home_04 search, 3 viewports, select/cancel, sidebar, no CMS writes');
  console.log(`MARINE_BUILDER_TIMING shell_ms=${shell} preview_visible_ms=${preview}`);
 }finally{await browser.close();}
})().catch(e=>{
 const sanitized=String(e?.message||e).replace(/([?&]ticket=)[a-f0-9]+/gi,'$1[redacted]');
 console.error(sanitized);process.exitCode=1;
});
