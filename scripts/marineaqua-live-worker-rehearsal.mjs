import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
const local='http://127.0.0.1:4329';
const wp='https://admin.marine-aqua.vn';
const build=path.resolve('dist');
const fixture=await fs.mkdtemp(path.resolve('live-worker-fixture-'));
const root=path.join(fixture,'domains','marine-aqua.vn','public_html');
const wpRoot=path.join(fixture,'domains','admin.marine-aqua.vn','public_html');
const plugin=path.resolve('../wp/wp-content/plugins/github-trigger/marine-live-worker.php');
await fs.mkdir(path.dirname(root),{recursive:true});
await fs.mkdir(wpRoot,{recursive:true});
await fs.rename(build,root);
let child;
try {
 const marker={commit:'a'.repeat(40),release_id:'900.1',target:'marine-aqua.vn'};
 await fs.writeFile(path.join(root,'client','marineaqua-staging-build.json'),JSON.stringify(marker));
 const manifest=JSON.parse(await fs.readFile(path.join(root,'client/data/marine-live-mounts.json'),'utf8'));
 const containsHome=(name)=>manifest.tables[name]?.some(p=>p.path==='/');
 const tableId=Object.keys(manifest.tables).find(name=>/^home_0[4-8]$/.test(name) && containsHome(name));
 assert.ok(tableId,'real affected ESC Table in static manifest');
 const tableFetch=await fetch(wp+'/wp-json/tablepress/v1/table/'+tableId,{signal:AbortSignal.timeout(15_000)});
 assert.equal(tableFetch.status,200);
 const table=await tableFetch.json();
 assert.ok(table.items?.length>1,'real Product ESC Table has multiple rows');
 table.items=table.items.slice().reverse();
 const queue=path.join(fixture,'queue.json');
 const wpTableFile=path.join(fixture,'fixture-table.json');
 const event={type:'tablepress',id:200,shortcode:tableId,action:'modify',event_id:'fixture-reorder'};
 await fs.writeFile(queue,JSON.stringify([event]));
 await fs.writeFile(wpTableFile,JSON.stringify(table));
 const original=await fs.readFile(path.join(root,'client','index.html'),'utf8');
 child=spawn(process.execPath,[path.join(root,'server','entry.mjs')],{env:{...process.env,HOST:'127.0.0.1',PORT:'4329',WC_URL:wp,WC_URL_CLIENT:'https://marine-aqua.vn'},stdio:['ignore','inherit','inherit']});
 for(let i=0;i<30;i++){
   let ok=false;
   try{ok=(await fetch(local,{signal:AbortSignal.timeout(1200)})).ok;}catch{}
   if(ok)break;
   assert.equal(child.exitCode,null);
   if(i===29)throw new Error('Live worker fixture Astro startup timed out');
   await new Promise(r=>setTimeout(r,400));
 }
 const harness=path.join(fixture,'worker.php');
 await fs.writeFile(harness,`<?php
 define('ABSPATH',$argv[1].'/');
 function get_option($key,$default=null){return $key==='marine_live_build_enabled' ? $GLOBALS['argv'][5] : $default;}
 function add_action(...$args){}
 function wp_json_encode($value){return json_encode($value);}
 function marine_build_queue_read(){return json_decode(file_get_contents($GLOBALS['argv'][3]),true);}
 function marine_build_queue_snapshot(array $events){$out=[];foreach($events as $e)$out[$e['type'].':'.$e['id']]='event:'.$e['event_id'];return $out;}
 function marine_build_queue_ack(array $snapshot){$remaining=[];foreach(marine_build_queue_read() as $e){if(($snapshot[$e['type'].':'.$e['id']]??null)!=='event:'.$e['event_id'])$remaining[]=$e;}file_put_contents($GLOBALS['argv'][3],json_encode($remaining));}
 function marine_build_table_shortcode($id){return null;}
 function vcs_get_tablepress_pure_data($id){$raw=json_decode(file_get_contents($GLOBALS['argv'][4]),true);return $raw['id']===$id?$raw:null;}
 function get_post_status($id){return 'publish';}
 function is_wp_error($value){return $value===null;}
 function wp_safe_remote_post($url,$args){
   if($url!=='https://marine-aqua.vn/api/live-build/render') throw new RuntimeException('unexpected test destination');
   $headers=[];foreach($args['headers'] as $k=>$v)$headers[]=$k.': '.$v;
   $ctx=stream_context_create(['http'=>['method'=>'POST','header'=>implode("\\r\\n",$headers),'timeout'=>12,'ignore_errors'=>true]]);
   $body=file_get_contents('http://127.0.0.1:4329/api/live-build/render',false,$ctx);
   if($body===false || !preg_match('/[ ]([0-9]{3})[ ]/',$http_response_header[0]??'', $matches)) return null;
   return ['status'=>(int)$matches[1],'body'=>$body];
 }
 function wp_remote_retrieve_response_code($result){return $result['status'];}
 function wp_remote_retrieve_body($result){return $result['body'];}
 require $argv[2];
 echo marine_live_run_once();
 `);
 async function runSwitch(flag) {
   return new Promise((resolve,reject)=>{
     const p=spawn('php',[harness,wpRoot,plugin,queue,wpTableFile,flag],{stdio:['ignore','pipe','inherit']});
     let output='';
     p.stdout.on('data',x=>output+=x);
     p.on('error',reject);
     p.on('close',n=>n===0?resolve(output.trim()):reject(new Error('Worker fixture exited '+n)));
   });
 }
 assert.equal(await runSwitch('0'),'off');
 assert.deepEqual(JSON.parse(await fs.readFile(queue,'utf8')),[event]);
 assert.equal(await runSwitch('1'),'published');
 assert.deepEqual(JSON.parse(await fs.readFile(queue,'utf8')),[]);
 const publicPage=await (await fetch(local)).text();
 assert.notEqual(publicPage,original,'reorder changes public HTML');
 assert.ok(publicPage.includes('data-tablepress-preview="'+tableId+'"'));
 const state=JSON.parse(await fs.readFile(path.join(path.dirname(root),'.marineaqua-live/current.json'),'utf8'));
 assert.equal(state.pages['/'],publicPage,'actual standalone Node serves published overlay');
 const affected=manifest.tables[tableId].length;
 console.log('PASS: deployed-layout fixture OFF retained queue, ON updated public home via PHP -> Astro -> overlay; affected mounts='+affected+'; no production writes');
} finally {
 child?.kill();
 await fs.rename(root,build);
 await fs.rm(fixture,{recursive:true,force:true});
}
