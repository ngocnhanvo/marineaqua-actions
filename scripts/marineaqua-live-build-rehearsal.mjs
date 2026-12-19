import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';

const local='http://127.0.0.1:4328';
const wp='https://admin.marine-aqua.vn';
const base=await fs.readFile('dist/client/index.html','utf8');
const common=JSON.parse(await fs.readFile('dist/client/data/cms-common.json','utf8'));
const home=common.pages.find(p=>p.key==='home'&&p.lang==='vi') ?? common.pages.find(p=>p.slug==='');
assert.ok(home && !home.ssr,'canonical homepage in deployment data');
const match=/<!--marine-live:(home_0[4-8]):(\d+):begin-->/.exec(base);
assert.ok(match,'published product table marker');
const [_,shortcode,index]=match;
const mount=shortcode+':'+index;
const tableResponse=await fetch(wp+'/wp-json/tablepress/v1/table/'+shortcode,{signal:AbortSignal.timeout(12_000)});
assert.equal(tableResponse.status,200,'get authoritative published table');
const table=await tableResponse.json();
assert.equal(table.id,shortcode);
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'marine-live-qa-'));
let child;
try {
 child=spawn(process.execPath,['dist/server/entry.mjs'],{env:{...process.env,HOST:'127.0.0.1',PORT:'4328',WC_URL:wp,WC_URL_CLIENT:'https://marine-aqua.vn',MARINE_LIVE_WORK_DIR:dir},stdio:['ignore','inherit','inherit']});
 for(let i=0;i<60;i++) {
   let ok=false;
   try {ok=(await fetch(local,{signal:AbortSignal.timeout(1500)})).ok;}catch{}
   if(ok) break;
   assert.equal(child.exitCode,null,'Astro server stays running');
   if(i===59) throw new Error('Timed out waiting for the rehearsal server');
   await new Promise(r=>setTimeout(r,500));
 }
 const payload={pageSlug:home.slug,blocks:[{mount,shortcode,table}],newProducts:[],deletedProductIds:[]};
 const phpSeed=execFileSync('php',['-r',
  'function wp_json_encode($data){return json_encode($data);} require $argv[1]; [$t,$f]=marine_live_spool_write($argv[2],json_decode($argv[3],true)); echo $t;',
  '../wp/wp-content/plugins/github-trigger/marine-live-spool.php',dir,JSON.stringify(payload)
 ],{encoding:'utf8'});
 assert.match(phpSeed,/^[0-9a-f]{48}$/);
 const call=ticket=>fetch(local+'/api/live-build/render',{method:'POST',headers:{'X-Marine-Render-Ticket':ticket},signal:AbortSignal.timeout(18_000)});
 assert.equal((await call('a'.repeat(48))).status,404,'unknown ticket cannot render');
 const reply=await call(phpSeed);
 assert.equal(reply.status,200,'compiled Astro route accepts PHP ticket');
 assert.match(reply.headers.get('cache-control')||'',/no-store/);
 const {fragments}=await reply.json();
 assert.deepEqual(Object.keys(fragments),[mount]);
 assert.ok(fragments[mount]?.includes('data-tablepress-preview="'+shortcode+'"'));
 assert.equal((await call(phpSeed)).status,404,'ticket replay refused');
 console.log('PASS: actual built Astro homepage component rendered via PHP one-use ticket; no deploy.');
} finally {
 child?.kill();
 await fs.rm(dir,{recursive:true,force:true});
}
