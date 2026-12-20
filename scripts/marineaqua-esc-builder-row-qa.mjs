import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const wp='https://admin.marine-aqua.vn';
const sha=process.env.RELEASE_REQUEST_SHA;
assert.match(sha,/^[a-f0-9]{40}$/);
const readback=await fetch('https://api.github.com/repos/ngocnhanvo/marineaqua-actions/actions/runs/50558182977',
  {headers:{Authorization:'Bearer '+process.env.GH_READ_TOKEN},signal:AbortSignal.timeout(10000)});
assert.ok(readback.ok,'Could not read the production deployment');
const release=await readback.json();
assert.equal(release.head_sha,sha);
assert.equal(release.conclusion,'success','Exact PHP release must be complete');
assert.ok(process.env.WP_ADMIN_USERNAME && process.env.WP_ADMIN_PASSWORD,'Missing configured read-only test credentials');
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage();
 let authenticated=false;
 for(let i=0;i<3;i++){
   await page.goto(wp+'/wp-login.php',{waitUntil:'domcontentloaded',timeout:45000});
   if(!page.url().includes('wp-login.php')) {authenticated=true;break;}
   await page.locator('#user_login').fill(process.env.WP_ADMIN_USERNAME);
   await page.locator('#user_pass').fill(process.env.WP_ADMIN_PASSWORD);
   await page.locator('#wp-submit').click();
   authenticated=!page.url().includes('wp-login.php');
   if(authenticated) break;
 }
 assert.ok(authenticated,'WordPress did not establish a test session');
 await page.goto(wp+'/wp-admin/edit.php?post_type=page',{waitUntil:'domcontentloaded'});
 let row=page.locator('#post-82454');
 if (!await row.count()) {
   await page.goto(wp+'/wp-admin/edit.php?post_type=page&s='+encodeURIComponent('Trang chủ'),{waitUntil:'domcontentloaded'});
   row=page.locator('#post-82454');
 }
 await row.waitFor({timeout:12000});
 await row.hover();
 const link=row.getByRole('link',{name:'ESC Builder',exact:true});
 await link.waitFor({state:'visible'});
 assert.equal(await row.getByText('Rewrite & Republish',{exact:true}).count(),0);
 const href=new URL(await link.getAttribute('href'),wp);
 assert.equal(href.origin,wp);
 assert.equal(href.searchParams.get('page'),'esc-visual-builder');
 assert.equal(href.searchParams.get('esc_vb_page'),'82454');
 await link.click();
 await page.waitForURL(u=>u.searchParams.get('page')==='esc-visual-builder' && u.searchParams.get('esc_vb_page')==='82454');
 await page.locator('#esc-vb-app').waitFor({state:'visible'});
 assert.equal(await page.locator('#esc-vb-page').inputValue(),'82454');
 console.log('PASS production: ESC Builder replaced Rewrite and opens the same Trang chủ (82454); no content edits.');
} finally { await browser.close(); }
