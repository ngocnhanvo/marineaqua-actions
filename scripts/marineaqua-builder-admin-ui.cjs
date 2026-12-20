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
      const finished=!busy()&&!hidden();
      const cache=window.escVBSelectionCache;
      let readCount=0;
      const read=()=>{readCount++;return Promise.resolve(readCount);};
      const parallel=await Promise.all([cache.load('item:home_04',read),cache.load('item:home_04',read)]);
      window.dispatchEvent(new CustomEvent('esc-vb-source-changed',{detail:{tableId:'home_04'}}));
      const afterWrite=await cache.load('item:home_04',read);
      return {start,stillBusy,finished,parallel,afterWrite};
    });
    assert.deepEqual(counts,{start:true,stillBusy:true,finished:true,parallel:[1,1],afterWrite:2});
    const modal=page; await modal.setViewportSize({width:800,height:737}); modal.setDefaultTimeout(8000);
    modal.on("pageerror", e=>console.error("FIXTURE_PAGE_ERROR",e.stack));
    const writes=[];
    let schemas=0;
    await modal.route('https://wp-admin.test/**', async route=>{
      const url=new URL(route.request().url());
      if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><html></html>'});
      if(url.pathname==='/item-schema'){
        schemas++;
        await new Promise(r=>setTimeout(r,350));
        return route.fulfill({json:{table_id:'home_04',source_api:'Product',can_add:true,version:'v1',count:4,
          rows:[],row_hashes:['1','2','3','4'],items:[{key:'11'},{key:'12'},{key:'13'},{key:'14'}],
          fields:[{name:'key',label:'key',type:'text'}]}});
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
    await modal.setContent(`<style>${mainCss}${itemCss}</style><button id="esc-vb-sidebar-toggle"></button><div id="esc-vb-layout"><iframe id="esc-vb-frame"></iframe><aside class="esc-vb-sidebar" hidden><div hidden id="esc-vb-selection-skeleton"><span id="esc-vb-selection-loading-label"></span></div><button id="esc-vb-refresh-section">Làm mới section</button></aside></div>${itemHtml}`);
    await modal.evaluate(token=>window.escVBGetTicket=async()=>token,token);
    await modal.evaluate(loc=>window.wp={ajax:{},previewOrigin:loc},locate);
    await modal.addScriptTag({content:'(function(){'+skeletonJs.replace(/const origin=.*?;/,'const origin='+JSON.stringify(locate)+';')+'})();'});
    await modal.addScriptTag({content:itemJs});
    await modal.evaluate(loc=>window.dispatchEvent(new MessageEvent('message',{origin:loc,source:document.querySelector('iframe').contentWindow,
      data:{type:'esc-vb-section',section:{source:'ESC Table',tableId:'home_04'}}})),locate);
    await modal.locator('#esc-vb-selection-skeleton').waitFor({state:'visible'});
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
