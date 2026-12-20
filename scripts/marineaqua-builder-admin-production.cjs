const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const wp='https://admin.marine-aqua.vn';
(async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  assert.ok(process.env.WP_ADMIN_USERNAME&&process.env.WP_ADMIN_PASSWORD,'Missing configured production QA account');
  const page=await browser.newPage({viewport:{width:1280,height:850}});
  page.setDefaultTimeout(20000);
  const pageErrors=[];
  page.on('pageerror',error=>pageErrors.push(String(error?.message||error).slice(0,170)));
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
  await page.addInitScript(() => {
    window.__marineSelectionTrace=[];
    window.__marineSkeletonTrace=[];
    document.addEventListener('DOMContentLoaded',()=>{
      const sidebar=document.querySelector('#esc-vb-sidebar');
      if(!sidebar)return;
      const snapshot=(stage='mutation')=>{const node=document.getElementById('esc-vb-selection-skeleton');
        if(!node)return;
        const rect=node.getBoundingClientRect();
        window.__marineSkeletonTrace.push({stage,t:performance.now(),busy:sidebar.getAttribute('aria-busy'),
          controlsHidden:getComputedStyle(document.getElementById('esc-vb-section-order-panel')).display==='none',
          loading:sidebar.getAttribute('data-esc-vb-loading'),hidden:node.hidden,
          display:getComputedStyle(node).display,visibility:getComputedStyle(node).visibility,
          w:rect.width,h:rect.height,parent:node.parentElement?.id});
        if(stage==='mutation'&&!node.hidden&&rect.height>0)
          requestAnimationFrame(()=>snapshot('frame'));
      };
      snapshot();
      new MutationObserver(()=>snapshot()).observe(sidebar,{attributes:true,attributeFilter:['hidden','data-esc-vb-loading','aria-busy'],subtree:true});
    },{once:true});
    window.addEventListener('message',event=>{
      if(event.source!==document.querySelector('#esc-vb-frame')?.contentWindow)return;
      if(['esc-vb-section','esc-vb-product-selected','esc-vb-ready'].includes(event.data?.type))
        window.__marineSelectionTrace.push({type:event.data.type,table:event.data.section?.tableId,
          field:event.data.section?.field,row:event.data.section?.row});
    });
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
  await page.waitForFunction(()=>window.__marineSelectionTrace.some(m=>m.type==='esc-vb-ready'));
  const heading=section.locator('h2:visible,h3:visible').first();
  await heading.waitFor({state:'visible'});
  await page.waitForFunction(()=>document.querySelectorAll('#esc-vb-page option').length>1);
  assert.equal(await page.locator('#esc-vb-page').inputValue(),'82454');
  let schemaReads=0,textReads=0;
  page.on('request',req=>{
    const path=new URL(req.url()).pathname;
    if(path.endsWith('/editable-text'))textReads++;
  });
  await page.route(url=>url.pathname.endsWith('/esc-builder/v1/item-schema')||url.searchParams.get('rest_route')==='/esc-builder/v1/item-schema',async route=>{
    schemaReads++;
    // Exercise the real pending state without changing any response or CMS data.
    await new Promise(resolve=>setTimeout(resolve,1800));
    await route.continue();
  });
  const skeleton=page.locator('#esc-vb-selection-skeleton');
  const editor=page.locator('#esc-vb-text-editor');
  const order=page.locator('#esc-vb-section-order-panel');
  const refresh=page.locator('#esc-vb-refresh-section');
  assert.equal(schemaReads,0);
  try{
    await heading.click();
    await page.waitForFunction(()=>window.__marineSkeletonTrace.some(s=>s.stage==='frame'&&
      s.busy==='true'&&!s.hidden&&s.display==='block'&&s.w>0&&s.h>0&&s.controlsHidden),{},{timeout:12000});
  }catch(error){
    const trace=await page.evaluate(()=>{
      const node=document.getElementById('esc-vb-selection-skeleton');
      const tabs=[...document.scripts].filter(s=>s.text.includes('pendingSelectionLoads'));
      const begin=typeof window.escVBSelectionBegin;
      const method=typeof window.escVBSelectionCache;
      function read(){
        if(!node)return null;
        const box=node.getBoundingClientRect(),css=getComputedStyle(node);
        return {hidden:node.hidden,display:css.display,parent:node.parentElement?.id,
          visibility:css.visibility, opacity:css.opacity,w:box.width,h:box.height,
          loaded:node.parentElement?.getAttribute('data-esc-vb-loading')};
      }
      const idle=read();
      const mark=window.escVBSelectionBegin?.('qa','Đang kiểm thử');
      const manual=read();
      window.escVBSelectionFinish?.(mark);
      return {clicks:window.__marineSelectionTrace.slice(-5),loading:window.__marineSkeletonTrace.slice(-14),
        begin,method,idle,manual,scriptCount:tabs.length,
        scriptStatus:tabs.map(s=>({type:s.type,nonce:Boolean(s.nonce),early:s.text.slice(0,300)}))};
    });
    console.log('MARINE_BUILDER_CLICK_DIAGNOSTIC='+JSON.stringify({trace,schemaReads,textReads,pageErrors}));
    throw error;
  }
  const newItem=page.locator('#esc-vb-item-new');
  await newItem.waitFor({state:'visible'});
  await skeleton.waitFor({state:'hidden'});
  assert.equal(await side.getAttribute('aria-busy'),'false');
  const selection=await page.evaluate(()=>window.__marineSelectionTrace.filter(m=>m.type==='esc-vb-section').at(-1));
  console.log('MARINE_BUILDER_CLICK_EVENT='+JSON.stringify(selection));
  assert.equal(selection?.table,'home_04');
  if(!selection.field)assert.ok(await editor.isHidden(),'A section click must not show an unrelated text form');
  assert.ok(await order.isVisible()&&await refresh.isVisible());
  assert.equal(await side.evaluate(node=>node.lastElementChild.id),'esc-vb-section-order-panel');
  const buttonOrder=await order.locator('.esc-vb-section-footer-actions button').evaluateAll(nodes=>nodes.filter(n=>getComputedStyle(n).display!=='none').map(n=>n.id));
  assert.deepEqual(buttonOrder,['esc-vb-section-order-open','esc-vb-refresh-section']);
  if(!selection.field)assert.equal(textReads,0,'No editable-text request for a generic selection');
  assert.equal(schemaReads,1);
  const warmTrace=await page.evaluate(()=>window.__marineSkeletonTrace.length);
  // Select the background of the same mounted section, not its editable title.
  await section.dispatchEvent('click');
  await page.waitForFunction(()=>window.__marineSelectionTrace.some(m=>m.type==='esc-vb-section'&&
    m.table==='home_04'&&!m.field));
  assert.ok(await skeleton.isHidden(),'Known section should render instantly from the selection cache');
  assert.ok(await editor.isHidden(),'Selecting a section should close the explicit text editor');
  const warmLoading=await page.evaluate(from=>window.__marineSkeletonTrace.slice(from).some(s=>s.busy==='true'),warmTrace);
  assert.equal(warmLoading,false);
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
  // An actual cross-origin Preview must paint the right card and release
  // the mark on both dismissal paths without a delete REST request.
  await page.setViewportSize({width:1280,height:850});
  await page.route(url=>url.pathname.endsWith('/esc-builder/v1/delete-item')||
    url.searchParams.get('rest_route')==='/esc-builder/v1/delete-item',r=>r.abort());
  let product=section.locator('[data-esc-builder-product-id="82571"]:visible').first();
  if(!await product.count())product=section.locator('[data-esc-builder-product-id]:visible').first();
  await product.waitFor();
  const key=await product.getAttribute('data-esc-builder-product-id');
  const remove=page.locator('#esc-vb-item-delete');
  const removal=page.locator('#esc-vb-item-delete-dialog');
  for(const escape of [false,true]){
    await product.click();
    await remove.click();
    await removal.getByText('Item viền đỏ là item sẽ bị xóa.',{exact:true}).waitFor();
    const mark=frame.locator('[data-esc-vb-item-source]:visible');
    await mark.waitFor({state:'visible'});
    assert.equal(await mark.count(),1);
    assert.equal(await mark.getAttribute('data-esc-builder-product-id'),key);
    assert.equal(await mark.evaluate(el=>getComputedStyle(el).outlineColor),'rgb(220, 38, 38)');
    assert.equal(await removal.locator('#esc-vb-item-delete-confirm').isEnabled(),true);
    const box=await removal.boundingBox();
    assert.ok(box&&box.x+box.width>1200&&box.y+box.height>800,'Delete dialog should sit in the corner');
    if(escape)await page.keyboard.press('Escape');
    else await removal.getByRole('button',{name:'Hủy',exact:true}).click();
    await removal.waitFor({state:'hidden'});
    await mark.waitFor({state:'hidden'});
    assert.equal(await frame.locator('html[data-esc-vb-item-picking]').count(),0);
  }
  console.log('MARINE_DELETE_MARK_PRODUCTION=PASS red outline on the exact item, Hủy and Escape clear, no delete');
  assert.deepEqual(mutations,[]);
  console.log('MARINE_BUILDER_PRODUCTION=PASS home_04 search, 3 viewports, select/cancel, skeleton on actual cold click, cached click, Aqua inspector ordering, no CMS writes');
  console.log(`MARINE_BUILDER_TIMING shell_ms=${shell} preview_visible_ms=${preview}`);
 }finally{await browser.close();}
})().catch(e=>{
 const sanitized=String(e?.message||e).replace(/([?&]ticket=)[a-f0-9]+/gi,'$1[redacted]');
 console.error(sanitized);process.exitCode=1;
});
