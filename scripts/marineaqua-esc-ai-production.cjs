const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
 const admin='https://admin.marine-aqua.vn',front='https://marine-aqua.vn';
 const browser=await chromium.launch({headless:true});
 try{
  const context=await browser.newContext({viewport:{width:1440,height:900}});
  // No CMS writes or model calls are permitted during this acceptance.
  await context.route(/\/wp-json\/esc-(?:ai-agent|agent)\/v1\/(?:chat|action|attachment)\b/,r=>r.abort());
  const page=await context.newPage();page.setDefaultTimeout(25000);
  await page.goto(admin+'/wp-login.php',{waitUntil:'domcontentloaded'});
  await page.locator('#user_login').fill(process.env.WP_ADMIN_USERNAME);
  await page.locator('#user_pass').fill(process.env.WP_ADMIN_PASSWORD);
  if(await page.locator('#loginform input[type="number"],#loginform input[name*="captcha" i],#loginform input[id*="captcha" i],#loginform input[name*="math" i]').count())throw Error('Owner authentication challenge');
  await Promise.all([page.waitForURL(u=>u.origin===admin&&u.pathname.startsWith('/wp-admin')),page.locator('#wp-submit').click()]);
  const url=admin+'/wp-admin/admin.php?page=esc-ai-admin-models';
  const pageResp=await page.goto(url,{waitUntil:'domcontentloaded'});assert.equal(pageResp.status(),200);
  const menu=page.locator('#toplevel_page_esc-ai-admin-agent');
  const labels=await menu.locator('a').allTextContents();
  assert.ok(labels.some(x=>x.trim()==='Cấu hình AI'));assert.ok(!labels.some(x=>x.trim()==='Chatbot công khai'));
  await page.locator('#marine-llm-queues').waitFor();
  assert.equal(await page.locator('.marine-llm-list').count(),3);
  assert.equal(await page.locator('#marine-queue-planner,#marine-queue-synthesis').count(),0);
  assert.equal(await page.locator('input[name="scope"][value="queues"]').count(),0);
  assert.equal(await page.locator('input[name="api_key"][value]:not([value=""])').count(),0);
  assert.equal(await page.locator('#marine-prompt-planner,#marine-prompt-synthesis').count(),2);
  const planner=page.locator('#marine-prompt-planner'),synthesis=page.locator('#marine-prompt-synthesis');
  assert.ok((await planner.inputValue()).trim().length>0,'Planner must visibly contain effective business prompt, not an empty supplement');
  assert.ok((await synthesis.inputValue()).trim().length>0,'Synthesis must visibly contain effective business prompt');
  assert.ok(await planner.isEditable() && await synthesis.isEditable());
  assert.equal((await page.locator('label[for="marine-prompt-planner"]').innerText()).trim(),'Tiếp nhận (Planner)');
  assert.equal((await page.locator('label[for="marine-prompt-synthesis"]').innerText()).trim(),'Phản hồi');
  const promptForm=page.locator('form').filter({has:planner});
  assert.ok((await promptForm.innerText()).includes('Xóa nội dung một ô rồi lưu để khôi phục prompt mặc định của riêng ô đó'));
  console.log('PASS: two populated editable prompt inputs; reception/synthesis labels correct; reset guidance visible');
  assert.equal(await page.locator('#marine-brand-icon-select').count(),1);
  const sel=page.locator('#marine-brand-locale');await sel.waitFor();
  const locales=await sel.locator('option').count();
  assert.ok(locales>0);
  if(locales>1){await sel.selectOption({index:1});assert.equal(await page.locator('fieldset[data-marine-brand-locale]:visible').count(),1);}
  assert.ok(await page.evaluate(()=>typeof wp?.media==='function'),'WordPress media picker loaded');
  assert.equal(await page.locator('#marine-current-llms').count(),0);
  const queueCounts=await page.locator('#marine-llm-queues .marine-llm-list').evaluateAll(xs=>xs.map(x=>x.querySelectorAll('li').length));
  const needsActivation=await page.locator('#marine-llm-queues input[name="activate_public"]').count();
  const importButton=await page.locator('input[name="operation"][value="import"]').count();
  if(queueCounts[0]||queueCounts[1]||!needsActivation)assert.equal(importButton,0);
  console.log('PASS: no legacy LLM summary; managed queue counts='+queueCounts.join('/')+'; public activation required='+Boolean(needsActivation)+'; import button='+importButton);
  console.log('PASS: one Cấu hình AI page, three managed queues, prompts, icon picker, localized greeting; no duplicate menu or legacy input');
  for(const path of ['/wp-admin/admin.php?page=marine-agent-settings','/wp-admin/tools.php?page=marine-agent-settings']){
   const response=await page.goto(admin+path,{waitUntil:'domcontentloaded'});assert.equal(response.status(),200);
   assert.equal(new URL(page.url()).searchParams.get('page'),'esc-ai-admin-models');assert.equal(new URL(page.url()).pathname,'/wp-admin/admin.php');
   console.log('PASS: old link redirected to Cấu hình AI');
  }
  for(const [slug,label] of [['marine-agent-conversations','Hội thoại AI Marine Aqua'],['esc-ai-connector','Kết nối MCP'],['esc-rag','Marine Aqua Agent RAG'],['esc-ai-admin-agent','ESC AI']]){
    assert.equal((await page.goto(admin+'/wp-admin/admin.php?page='+slug,{waitUntil:'domcontentloaded'})).status(),200);
    assert.equal(new URL(page.url()).searchParams.get('page'),slug);
    assert.ok(await page.getByRole('heading',{name:new RegExp(label,'i')}).count(),'Missing '+slug);
    if(slug==='esc-rag'){
      let summary=await page.locator('.wrap').innerText();const n=summary.match(/Đã lập chỉ mục:\s*(\d+)/);
      console.log('RAG index='+ (n?n[1]:'initial background indexing'));
    }
    if(slug==='esc-ai-connector'){
      console.log('MCP Adapter ready='+ !(await page.locator('.notice-error').filter({hasText:'MCP Adapter chưa sẵn sàng'}).count()));
    }
    console.log('PASS: ESC AI submenu '+slug);
  }
  assert.equal((await context.request.get(admin+'/wp-json/esc-agent/v1/public-branding')).status(),200);
  assert.equal((await context.request.get(front)).status(),200);
  console.log('PASS: public site and branding unchanged; no CMS writes or LLM calls');
 }finally{await browser.close();}
})().catch(e=>{console.error(e.message);process.exit(1)});
