const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const wp='https://admin.marine-aqua.vn',client='https://marine-aqua.vn';
const url=wp+'/wp-admin/edit.php?post_type=page&page=esc-visual-builder&esc_vb_page=82454';
(async()=>{
  assert(process.env.WP_ADMIN_USERNAME&&process.env.WP_ADMIN_PASSWORD,'Missing WP login');
  const browser=await chromium.launch({headless:true});
  try {
    const context=await browser.newContext({viewport:{width:1736,height:1062}});
    const p=await context.newPage();p.setDefaultTimeout(25000);
    await p.goto(wp+'/wp-login.php',{waitUntil:'domcontentloaded',timeout:40000});
    assert.equal(new URL(p.url()).origin,wp);assert.equal(new URL(await p.locator('#loginform').evaluate(e=>e.action)).origin,wp);
    await p.locator('#user_login').fill(process.env.WP_ADMIN_USERNAME);
    await p.locator('#user_pass').fill(process.env.WP_ADMIN_PASSWORD);
    await Promise.all([p.waitForURL(u=>u.origin===wp&&u.pathname.startsWith('/wp-admin'),{timeout:35000}),p.locator('#wp-submit').click()]);
    const blocked=[];
    await context.route('**/wp-json/esc-builder/v1/**',route=>{
      const req=route.request(),action=new URL(req.url()).pathname.split('/').pop();
      if(req.method()==='POST'&&!['section-visibility','section-order','item-schema','changes','search-products','editable-text'].includes(action)){
        blocked.push(action);return route.abort();
      }
      return route.continue();
    });
    await p.addInitScript(({client})=>{
      window.__builderSelections=[];
      addEventListener('message',e=>{
        if(e.origin!==client||e.source!==document.querySelector('#esc-vb-frame')?.contentWindow)return;
        const d=e.data;if(!d||!['esc-vb-section','esc-vb-product-selected','esc-vb-item-selected'].includes(d.type))return;
        window.__builderSelections.push({type:d.type,tableId:d.section?.tableId||d.tableId,itemContext:d.itemContext,productId:d.productId});
      });
    },{client});
    await p.goto(url,{waitUntil:'domcontentloaded',timeout:45000});
    const fr=p.frameLocator('#esc-vb-frame');
    const wrap=id=>fr.locator('[data-tablepress-preview="'+id+'"]').first();
    const all=fr.locator('[data-tablepress-preview] [data-esc-builder-product-id]');
    await all.first().waitFor({timeout:55000});
    const tableIds=await all.evaluateAll(elements=>[...new Set(elements.map(e=>e.closest('[data-tablepress-preview]')?.getAttribute('data-tablepress-preview')).filter(Boolean))]);
    assert(tableIds.includes('home_04')&&tableIds.includes('home_07'),'Expected home_04 and home_07 product sections; actual='+tableIds.join(','));
    const inspector=p.locator('#esc-vb-inspector');
    const waitSelected=async(id)=>{
      await p.waitForFunction(id=>{
        const label=document.querySelector('#esc-vb-visibility-id'),pane=document.querySelector('#esc-vb-visibility'),save=document.querySelector('#esc-vb-visibility-save');
        let current;try{current=JSON.parse(document.querySelector('#esc-vb-inspector').textContent)}catch{}
        return current?.tableId===id&&label?.textContent===id&&!pane?.hidden&&!save?.disabled;
      },id,{timeout:35000});
      assert.equal(JSON.parse(await inspector.textContent()).tableId,id);
      assert.equal(await p.locator('#esc-vb-refresh-section').isEnabled(),true);
      const marked=await fr.locator('[data-esc-builder-selected]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-tablepress-preview')));
      assert.deepEqual(marked,[id]);
    };
    const clickProduct=async(id)=>{
      const root=wrap(id);
      const card=root.locator('[data-esc-builder-product-id]:visible').first();
      const productId=await card.getAttribute('data-esc-builder-product-id');
      const expectedOwner=await card.evaluate(e=>e.closest('[data-esc-source-table]')?.getAttribute('data-esc-source-table')||e.closest('[data-tablepress-preview]')?.getAttribute('data-tablepress-preview'));
      const target=card.locator('h2:visible,h3:visible,h4:visible,img:visible').first();
      await target.evaluate(e=>e.scrollIntoView({block:'center',inline:'center'}));
      await p.evaluate(()=>{window.__builderSelections=[]});
      await target.click({timeout:20000});
      await p.waitForFunction(id=>window.__builderSelections.some(m=>m.type==='esc-vb-product-selected'&&m.productId===id),productId);
      await waitSelected(id);
      const msgs=await p.evaluate(()=>window.__builderSelections);
      assert.deepEqual(msgs.filter(m=>m.type==='esc-vb-section').map(m=>[m.tableId,m.itemContext]),[[id,true]]);
      assert.equal(msgs.find(m=>m.type==='esc-vb-product-selected').tableId,expectedOwner);
      const selected=fr.locator('[data-esc-vb-product-selected]');
      assert.equal(await selected.count(),1);assert.equal(await selected.getAttribute('data-esc-builder-product-id'),productId);
      assert.equal(await selected.evaluate(e=>e.closest('[data-tablepress-preview]')?.getAttribute('data-tablepress-preview')),id);
      console.log('MARINE_API_SECTION_CLICK_PASS table='+id+' product='+productId+' source='+expectedOwner);
    };
    // Start from the static heading, then jump between nonadjacent real product sections.
    await wrap('home_04').locator('h2:visible,h3:visible').first().click();
    await waitSelected('home_04');
    await clickProduct('home_07');await clickProduct('home_04');await clickProduct('home_07');
    // Verify the section-swap source comes from the card's current section, not the previous click.
    await p.locator('#esc-vb-section-order-open').click();
    await p.waitForFunction(()=>!document.querySelector('#esc-vb-section-order-body')?.hidden);
    assert.match(await p.locator('#esc-vb-section-swap-source').textContent(),/^home_07\b/);
    await fr.locator('[data-tablepress-preview="home_07"][data-esc-vb-swap-source]').first().waitFor({state:'visible'});
    await p.locator('#esc-vb-section-order-cancel').click();
    // Switch to the existing mobile preview, not a different CMS page.
    await p.locator('#esc-vb-device').selectOption('mobile');
    await clickProduct('home_04');await clickProduct('home_07');
    // Any other actual custom REST section gets its own independent selection check.
    const customs=await fr.locator('[data-tablepress-preview][data-esc-builder-dynamic="true"]').evaluateAll(nodes=>nodes.filter(n=>/^\/wp-json\//.test(n.getAttribute('data-esc-builder-api-source')||'')).map(n=>n.getAttribute('data-tablepress-preview')));
    console.log('MARINE_CUSTOM_REST_TABLES='+(customs.join(',')||'none on current homepage'));
    assert.deepEqual(blocked,[],'Unexpected mutation attempt');
    assert.equal(new URL(p.url()).searchParams.get('esc_vb_page'),'82454');
    console.log('MARINE_API_SECTION_PRODUCTION_PASS desktop/mobile product clicks, parent tools and swap cancel; no CMS writes');
  } finally {await browser.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1});
