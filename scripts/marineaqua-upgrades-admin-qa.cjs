const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const wp='https://admin.marine-aqua.vn',client='https://marine-aqua.vn';
const url=wp+'/wp-admin/edit.php?post_type=page&page=esc-visual-builder&esc_vb_page=82454';
(async()=>{
 assert(process.env.WP_ADMIN_USERNAME&&process.env.WP_ADMIN_PASSWORD,'WP auth missing');
 const b=await chromium.launch({headless:true});
 try{
  const c=await b.newContext({viewport:{width:1240,height:900}});
  const p=await c.newPage();p.setDefaultTimeout(20000);
  const marker=await c.request.get(client+'/marine-section-visibility-v1.txt',{headers:{'Cache-Control':'no-cache'}});
  assert.equal(marker.status(),200);assert.equal(await marker.text(),'MARINE_SECTION_VISIBILITY=1\n');
  const home=await c.request.get(client+'/');assert.equal(home.status(),200);
  assert.doesNotMatch(await home.text(),/data-esc-builder-visibility-label/);
  await p.goto(wp+'/wp-login.php',{waitUntil:'domcontentloaded',timeout:40000});
  assert.equal(new URL(p.url()).origin,wp);
  assert.equal(new URL(await p.locator('#loginform').evaluate(e=>e.action)).origin,wp);
  await p.locator('#user_login').fill(process.env.WP_ADMIN_USERNAME);
  await p.locator('#user_pass').fill(process.env.WP_ADMIN_PASSWORD);
  await Promise.all([p.waitForURL(u=>u.origin===wp&&u.pathname.startsWith('/wp-admin'),{timeout:30000}),p.locator('#wp-submit').click()]);
  const blocked=[],mockRequests=[];
  await c.route(/\/wp-json\/esc-builder\/v1\/(?:insert-item|update-item|delete-item|swap-items|save-section-order|save-text|save-image|save-page-text|save-page-image)\b/,route=>{blocked.push(route.request().method());return route.abort()});
  let state,initial;
  // All attempts to actually save visibility are intercepted, never sent to WordPress.
  await c.route('**/wp-json/esc-builder/v1/save-section-visibility',async route=>{
    const data=route.request().postDataJSON();
    assert(state&&data.table_id===state.table_id&&data.page_id===state.page_id&&data.expected_version===state.version);
    assert.equal(typeof data.global_hidden,'boolean');assert.equal(typeof data.page_hidden,'boolean');
    mockRequests.push({global:data.global_hidden,page:data.page_hidden});
    state={...state,global_hidden:data.global_hidden,page_hidden:data.page_hidden,effective_hidden:data.global_hidden||data.page_hidden,version:String(mockRequests.length).padStart(64,'a')};
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(state)});
  });
  await p.goto(url,{waitUntil:'domcontentloaded',timeout:40000});
  const frame=p.frameLocator('#esc-vb-frame');
  const root=frame.locator('[data-esc-builder-visibility-root="true"][data-tablepress-preview="home_04"]').first();
  await root.waitFor({timeout:45000});
  const response=p.waitForResponse(r=>r.url().endsWith('/wp-json/esc-builder/v1/section-visibility')&&r.request().method()==='POST',{timeout:35000});
  await root.locator('h2:visible,h3:visible').first().click({timeout:15000});
  const read=await response;
  assert.equal(read.status(),200,'actual authenticated visibility read failed');
  state=await read.json();initial={...state};
  assert.equal(state.table_id,'home_04');assert.equal(state.page_id,82454);
  assert.match(state.version,/^[a-f0-9]{64}$/);
  const pane=p.locator('#esc-vb-visibility');await pane.waitFor({state:'visible'});
  const global=p.locator('#esc-vb-visibility-global'),local=p.locator('#esc-vb-visibility-page'),save=p.locator('#esc-vb-visibility-save');
  await save.waitFor();assert(await save.isEnabled());
  assert.equal(await global.isChecked(),state.global_hidden);assert.equal(await local.isChecked(),state.page_hidden);
  // Test the actual WP nonce guard, using the existing ticket only within the same authorized context.
  const deny=await p.evaluate(async({pageId,tableId})=>{
   const ticket=await window.escVBGetTicket(false);
   const r=await fetch('/wp-json/esc-builder/v1/section-visibility',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-WP-Nonce':'invalid-test'},body:JSON.stringify({page_id:pageId,table_id:tableId,ticket})});return r.status;
  },{pageId:state.page_id,tableId:state.table_id});
  assert.equal(deny,403);
  const label=root.locator(':scope > [data-esc-builder-visibility-label]');
  const setMask=async(g,l)=>{
   if(await global.isChecked()!==g)await global.click();
   if(await local.isChecked()!==l)await local.click();
   await save.click();
   if(g||l){await label.waitFor({state:'visible'});assert.equal(await root.getAttribute('data-esc-builder-section-hidden'),'true');}
   else{await label.waitFor({state:'hidden'});assert.equal(await root.getAttribute('data-esc-builder-section-hidden'),null);}
  };
  await setMask(false,true);
  await setMask(true,true);
  await setMask(false,true);
  await setMask(false,false);
  assert.equal(mockRequests.length,4);assert.deepEqual(blocked,[]);
  // Fresh real REST read proves the production flags never changed.
  await p.reload({waitUntil:'domcontentloaded'});
  await root.waitFor({timeout:45000});
  const afterResponse=p.waitForResponse(r=>r.url().endsWith('/wp-json/esc-builder/v1/section-visibility')&&r.request().method()==='POST',{timeout:35000});
  await root.locator('h2:visible,h3:visible').first().click({timeout:15000});
  const after=await afterResponse;assert.equal(after.status(),200);const final=await after.json();
  assert.deepEqual(final,initial);
  // Read-only verification of the newly installed admin settings and persistent toast.
  await p.goto(wp+'/wp-admin/options-general.php?page=marine-live-build',{waitUntil:'domcontentloaded'});
  const live=await p.evaluate(async()=>{
    const c=window.marineLiveAdminConfig;if(!c||!c.nonce||!c.url)return null;
    const r=await fetch(c.url,{method:'POST',credentials:'same-origin',body:new URLSearchParams({action:'marine_live_admin_status',nonce:c.nonce})});
    const j=await r.json();return {ok:r.ok,success:j.success,enabled:j.data?.enabled,active:j.data?.active,keys:Object.keys(j.data||{})};
  });
  assert(live?.ok&&live.success&&live.enabled&&typeof live.active==='boolean','Live Build status unavailable');
  assert(!live.keys.some(k=>/token|secret|password|event_id|session|path/i.test(k)));
  await p.goto(wp+'/wp-admin/tools.php?page=marine-agent-settings',{waitUntil:'domcontentloaded'});
  assert(await p.getByRole('heading',{name:'Cấu hình AI Agent Marine Aqua'}).count());
  for(const field of ['#marine-queue-planner','#marine-queue-synthesis','#marine-prompt-planner','#marine-brand-icon-select'])assert(await p.locator(field).count(),'Missing '+field);
  await p.goto(wp+'/wp-admin/tools.php?page=marine-agent-conversations',{waitUntil:'domcontentloaded'});
  assert(await p.getByRole('heading',{name:'Hội thoại AI'}).count());
  const config=await c.request.get(client+'/api/agent/public-config');assert.equal(config.status(),200);
  assert(Object.hasOwn(await config.json(),'branding'));
  console.log('MARINE_ADMIN_SETTINGS_STATUS_PASS no CMS writes');
  console.log('MARINE_SECTION_VISIBILITY_PRODUCTION_UI_PASS actual authenticated read, denied invalid nonce, mock local/global/save/restore, unchanged live data');
 }finally{await b.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
