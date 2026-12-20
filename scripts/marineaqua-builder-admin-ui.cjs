const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || '../.qa/node_modules/playwright');
const root = process.env.BUILDER_SOURCE || 'source-php/wp-content/plugins/esc-visual-builder';
const source = name => fs.readFileSync(path.join(root, name), 'utf8');
const core = source('esc-visual-builder.php');
const items = source('includes/item-section-ui.php');
const capture = (input, re) => { const value = input.match(re); assert(value, String(re)); return value[1]; };
const mainCss = capture(core, /echo '<style>([\s\S]+?)<\/style>'/);
const itemCss = capture(items, /<style>([\s\S]+?)<\/style>/);
const skeletonJs = capture(core, /echo '<script>\(function\(\)\{([\s\S]*?const panel=document\.getElementById\("esc-vb-selection-skeleton"\);[\s\S]*?)\}\)\(\);<\/script>';/).split("echo '<script>(function(){").pop().replace("' . wp_json_encode($origin) . '",JSON.stringify('https://marine-preview.test'));
const itemHtml = capture(items, /<\/style>([\s\S]+?)<script>/);
const locate = 'https://marine-preview.test';
const token = 'a'.repeat(64);
const itemVars = { origin_json:locate,page_json:82454,nonce_json:'fixture',
  read_json:'/item-schema',write_json:'/insert-item',products_json:'/search-products',
  delete_json:'/delete-item',swap_items_json:'/swap-items',order_json:'/section-order',
  order_save_json:'/save-section-order' };
const itemJs = capture(items, /<script>([\s\S]+?)<\/script>/)
 .replace(/<\?php echo \$([a-z_]+); \?>/g,(_,key)=>{
   assert(Object.hasOwn(itemVars,key),key); return JSON.stringify(itemVars[key]);
 });
const textSource = source('includes/text-editor-ui.php');
const textVars={rest_read:'/editable-text',rest_save:'/save-text',rest_nonce:'fixture',astro_origin:locate,page_id:82454};
const textJs=capture(textSource, /<script>([\s\S]+?)<\/script>/)
 .replace(/<\?php echo \$([a-z_]+); \?>/g,(_,key)=>JSON.stringify(textVars[key]))
 .replace('<?php echo wp_json_encode(esc_vb_table_editor_modes($page_id)); ?>','{"home_04":"columns","home_08":"columns"}')
 .replace('<?php echo wp_json_encode(array_keys(esc_vb_page_rules($page_id))); ?>','["home_04","home_08"]');
const textHtml=capture(core, /(<section id="esc-vb-text-editor"[\s\S]+?<\/section>)<section id="esc-vb-image-editor"/);
const sideTag=capture(core, /(<aside class="esc-vb-sidebar"[^>]*>)/);
const makeItem = i => '<button class="button">' + 'Bacter Clean M làm sạch và chống rêu tảo cho bể cá cảnh biển · ID '+i+' · SKU no-space-sku-'.repeat(2)+'x'.repeat(90)+'</button>';
(async () => {
  const browser = await chromium.launch({headless:true,...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN,args:['--no-sandbox']}:{})});
  try {
    const page = await browser.newPage({viewport:{width:800,height:737}});
    await page.setContent(`<style>.button{font:600 15px/1.1 sans-serif;min-height:50px;max-height:50px;border:1px solid blue} ${mainCss} ${itemCss}</style><dialog open id="esc-vb-item-dialog"><div class="esc-vb-product-results">${Array.from({length:8},(_,i)=>makeItem(i)).join('')}</div></dialog><div id="esc-vb-layout"><div class="esc-vb-preview"></div><aside class="esc-vb-sidebar"><div hidden id="esc-vb-selection-skeleton"><span id="esc-vb-selection-loading-label"></span></div><button id="control">Change item</button></aside></div>`);
    for(const width of [800, 390]){
      await page.setViewportSize({width,height:737});
      const geometry=await page.locator('.esc-vb-product-results button').evaluateAll(nodes=>nodes.map((node,i)=>{
        const range=document.createRange();range.selectNodeContents(node);
        const text=range.getBoundingClientRect(),row=node.getBoundingClientRect();
        return {i, row:row.height, text:text.height, inside:text.top>=row.top&&text.bottom<=row.bottom&&text.right<=row.right+1, previous:i===0||nodes[i-1].getBoundingClientRect().bottom<=row.top};
      }));
      assert(geometry.every(row=>row.inside&&row.previous), JSON.stringify({width,geometry}));
    }
    await page.addScriptTag({content:'(function(){'+skeletonJs+'})();'});
    const counts=await page.evaluate(async()=>{
      const a=window.escVBSelectionBegin('section','Section');
      const b=window.escVBSelectionBegin('text','Chữ');
      const busy=()=>document.querySelector('.esc-vb-sidebar').getAttribute('aria-busy')==='true';
      const hidden=()=>getComputedStyle(document.getElementById('control')).display==='none';
      const start=busy()&&hidden();
      window.escVBSelectionReset('text');
      const stillBusy=busy()&&hidden()&&!window.escVBSelectionFinish(b);
      window.escVBSelectionFinish(a);
      const remainsVisibleOnFastRead=busy()&&hidden();
      await new Promise(resolve=>setTimeout(resolve,240));
      const finished=!busy()&&!hidden();
      const cache=window.escVBSelectionCache;
      let readCount=0;
      const read=()=>{readCount++;return Promise.resolve(readCount);};
      const parallel=await Promise.all([cache.load('item:home_04',read),cache.load('item:home_04',read)]);
      window.dispatchEvent(new CustomEvent('esc-vb-source-changed',{detail:{tableId:'home_04'}}));
      const afterWrite=await cache.load('item:home_04',read);
      return {start,stillBusy,remainsVisibleOnFastRead,finished,parallel,afterWrite};
    });
    assert.deepEqual(counts,{start:true,stillBusy:true,remainsVisibleOnFastRead:true,finished:true,parallel:[1,1],afterWrite:2});
    const modal=page; await modal.setViewportSize({width:800,height:737}); modal.setDefaultTimeout(8000);
    modal.on("pageerror", e=>console.error("FIXTURE_PAGE_ERROR",e.stack));
    const writes=[];
    let schemas=0,textReads=0;
    await modal.route('https://wp-admin.test/**', async route=>{
      const url=new URL(route.request().url());
      if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><html></html>'});
      if(url.pathname==='/item-schema'){
        await new Promise(r=>setTimeout(r,450));
        if(route.request().postDataJSON().table_id==='home_08')return route.fulfill({
          status:422,json:{code:'item_not_repeater',message:'Section này không phải danh sách item.'}});
        schemas++;
        return route.fulfill({json:{table_id:'home_04',source_api:'Product',can_add:true,version:'v1',count:4,
          rows:[],row_hashes:['1','2','3','4'].map(x=>x.repeat(64)),items:[{key:'11'},{key:'12'},{key:'13'},{key:'14'}],
          fields:[{name:'key',label:'key',type:'text'}]}});
      }
      if(url.pathname==='/editable-text'){
        textReads++;
        await new Promise(r=>setTimeout(r,450));
        return route.fulfill({json:{table_id:'home_04',version:'txt-v1',rows:[],
          section_title:{title:'TROPIC-MARIN',editable:true,hash:'h1'}}});
      }
      if(url.pathname==='/search-products')return route.fulfill({json:{items:[
        {id:31,name:'Aqua test đã có',already_added:true},
        {id:32,name:'Aqua test tên rất dài',sku:'x'.repeat(130)}
      ],has_more:false}});
      if(url.pathname==='/insert-item'){
        writes.push(route.request().postDataJSON());
        return route.fulfill({json:{saved:true,item:{key:'32'},table_id:'home_04',version:'v2',preview_items:[]}});
      }
      return route.abort();
    });
    await modal.goto('https://wp-admin.test/fixture');
    await modal.setContent(`<style>${mainCss}${itemCss}</style><button id="esc-vb-sidebar-toggle"></button><div id="esc-vb-layout"><iframe id="esc-vb-frame"></iframe>${sideTag}<div hidden id="esc-vb-selection-skeleton"><span id="esc-vb-selection-loading-label"></span></div><button id="esc-vb-refresh-section">Làm mới section</button>${textHtml}</aside></div>${itemHtml}`);
    await modal.evaluate(token=>window.escVBGetTicket=async()=>token,token);
    await modal.evaluate(loc=>window.wp={ajax:{},previewOrigin:loc},locate);
    await modal.addScriptTag({content:'(function(){'+skeletonJs.replace(/const origin=.*?;/,'const origin='+JSON.stringify(locate)+';')+'})();'});
    await modal.addScriptTag({content:textJs});
    await modal.addScriptTag({content:itemJs});
    const side=modal.locator('.esc-vb-sidebar');
    assert.equal(await side.isVisible(),true,'Aqua reserves the inspector from the start');
    assert.equal(schemas,0,'No inspector read before click');
    const emit=data=>modal.evaluate(({origin,data})=>window.dispatchEvent(new MessageEvent('message',{
      origin,source:document.querySelector('iframe').contentWindow,data})),{origin:locate,data});
    const section=(tableId,props={})=>emit({type:'esc-vb-section',section:{source:'ESC Table',tableId,...props}});
    await section('home_08');
    const loader=modal.locator('#esc-vb-selection-skeleton');
    const textEditor=modal.locator('#esc-vb-text-editor');
    const footer=modal.locator('#esc-vb-section-order-panel');
    await loader.waitFor({state:'visible'});
    assert.ok(await footer.isHidden(),'Only skeleton while a read is outstanding');
    await modal.getByText('Quản lý item: Không hỗ trợ',{exact:true}).waitFor();
    assert.equal(await textEditor.isHidden(),true,'Readonly section must never expose text form');
    assert.equal(textReads,0,'Readonly click must not query editable-text');
    assert.ok(await footer.isVisible());
    assert.equal(await side.evaluate(node=>node.lastElementChild.id),'esc-vb-section-order-panel');
    await emit({type:'esc-vb-product-selected',tableId:'home_04',productId:11});
    await loader.waitFor({state:'visible'});
    await modal.locator('#esc-vb-item-delete').waitFor({state:'visible'});
    assert.equal(await textEditor.isHidden(),true,'Product click exposes item operations, not wrapper text');
    await modal.evaluate(()=>{
      window.deletePreviewMarks=[];
      document.querySelector('iframe').contentWindow.postMessage=(msg,origin)=>{
        if(msg.type.startsWith('esc-vb-item-pick-'))window.deletePreviewMarks.push({msg,origin});
      };
    });
    const deleteDialog=modal.locator('#esc-vb-item-delete-dialog');
    const deleteButton=modal.locator('#esc-vb-item-delete');
    await deleteButton.click();
    await deleteDialog.locator('#esc-vb-item-delete-confirm:enabled').waitFor();
    let marks=await modal.evaluate(()=>window.deletePreviewMarks);
    assert.equal(marks.length,1,'One red item preview mark when confirming removal');
    assert.equal(marks[0].origin,locate);
    assert.equal(marks[0].msg.type,'esc-vb-item-pick-start');
    assert.equal(marks[0].msg.productIds[marks[0].msg.sourceRow],'11');
    await emit({type:'esc-vb-item-pick-ready',tableId:'home_04',requestId:marks[0].msg.requestId,matched:true});
    await deleteDialog.getByText('Item viền đỏ là item sẽ bị xóa.',{exact:true}).waitFor();
    await deleteDialog.getByRole('button',{name:'Hủy',exact:true}).click();
    await deleteDialog.waitFor({state:'hidden'});
    marks=await modal.evaluate(()=>window.deletePreviewMarks);
    assert.equal(marks.at(-1).msg.type,'esc-vb-item-pick-clear');
    await deleteButton.click();
    await deleteDialog.locator('#esc-vb-item-delete-confirm:enabled').waitFor();
    await modal.keyboard.press('Escape');
    await deleteDialog.waitFor({state:'hidden'});
    marks=await modal.evaluate(()=>window.deletePreviewMarks);
    assert.equal(marks.at(-1).msg.type,'esc-vb-item-pick-clear');
    assert.equal(writes.length,0,'Opening, cancelling and Escape never delete content');
    await section('home_04',{field:'section_title',row:'section',renderedVersion:'txt-v1'});
    await loader.waitFor({state:'visible'});
    await textEditor.waitFor({state:'visible'});
    assert.equal(await modal.locator('#esc-vb-edit-title').inputValue(),'TROPIC-MARIN');
    await section('home_04');
    assert.equal(await textEditor.isHidden(),true,'Leaving a field closes the previously selected text form');
    assert.equal(await loader.isHidden(),true,'Cached item schema should not flicker');
    assert.equal(schemas,1);
    assert.equal(textReads,1);
    await modal.locator('#esc-vb-item-new').waitFor({state:'visible'});
    await modal.locator('#esc-vb-item-new').click();
    const dialog=modal.locator('#esc-vb-item-dialog');
    await dialog.locator('input[type=search]').fill('Aqua');
    const results=dialog.locator('.esc-vb-product-results button');
    await results.nth(1).waitFor();
    assert.equal(await results.first().isDisabled(),true);
    await results.nth(1).click();
    assert.equal(await dialog.locator('#esc-vb-item-confirm').isEnabled(),true);
    await dialog.locator('#esc-vb-item-confirm').click();
    assert.equal(writes.length,1);
    assert.equal(writes[0].values.key,'32');
    assert.equal(writes[0].table_id,'home_04');
    assert.equal(writes[0].expected_version,'v1');
    assert.equal(schemas,1);
    console.log('BUILDER_ITEM_FLOW=PASS real parent script, skeleton, search, select, insert payload on fixture');
    console.log('BUILDER_ADMIN_UI=PASS long product rows (800/390), concurrent skeleton, coalesced reads and write invalidation');
  } finally { await browser.close(); }
})().catch(error=>{ console.error(error);process.exitCode=1; });
