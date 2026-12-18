import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
const origin = process.env.WORDPRESS_URL;
const front = process.env.FRONTEND_URL;
if (origin !== "https://admin.marine-aqua.vn" || front !== "https://marine-aqua.vn") {
  throw new Error("MARINEAQUA_CMS_INVENTORY_REFUSED: unexpected origins");
}
const outDir="cms-inventory-evidence";
await mkdir(outDir,{recursive:true});
const browser=await chromium.launch({headless:true});
const report={pages:[],tables:[],rest:{}};
try {
  const context=await browser.newContext({baseURL:origin});
  const urls=[
    ["pages","/wp-json/wp/v2/pages?status=publish&per_page=50&_fields=id,slug,status,title,content,acf"],
    ["tables","/wp-json/tablepress/v1/tables/prefix/all?per_page=100&page=1"],
    ["menus","/wp-json/esc-api/v1/menus"],
    ["products","/wp-json/wp/v2/product?status=publish&per_page=1&_fields=id,slug"],
    ["product_categories","/wp-json/wc/store/v1/products/categories?per_page=100"],
    ["media","/wp-json/wp/v2/media?per_page=25&_fields=id,slug,source_url,alt_text"],
    ["wp","/wp-json/"]
  ];
  for(const [label,path] of urls){
    try {
      const response=await context.request.get(path,{timeout:30000,failOnStatusCode:false,maxRedirects:0});
      report.rest[label]={status:response.status(),type:response.headers()["content-type"]?.split(";")[0]};
      if(response.ok()){
        const data=await response.json();
        if(label==="pages"&&Array.isArray(data)){
          report.pages=data.map(p=>({
            id:p.id,slug:p.slug,status:p.status,key:p.acf?.key||"",
            action:p.acf?.action||"",locale:p.acf?.product_lang?.value||p.acf?.product_lang||"",
            shortcodeIds:[...(p.content?.rendered||"").matchAll(/\[table\s+id\s*=\s*["']?([a-zA-Z0-9_-]+)/g)].map(x=>x[1]),
            contentLength:(p.content?.rendered||"").length
          }));
          console.log("CMS_PUBLISHED_PAGES="+JSON.stringify(report.pages));
        }else if(label==="tables"&&Array.isArray(data)){
          report.tables=data.map(t=>({
            id:t.id||t.table_id||"",name:t.name||t.table_name||"",
            title:t.title||"",columns:Array.isArray(t.data)?t.data[0]:undefined,
            items:Array.isArray(t.data)?t.data.length:undefined,
            component:t.options?.component||t.meta?.component||""
          }));
          console.log("CMS_TABLE_INVENTORY="+JSON.stringify(report.tables).slice(0,15000));
        }else if(label==="products"||label==="product_categories"||label==="media"){
          report.rest[label].recordCount=Array.isArray(data)?data.length:0;
          report.rest[label].total=response.headers()["x-wp-total"]||"";
          report.rest[label].sample=Array.isArray(data)?data.slice(0,10).map(x=>({
            id:x.id,slug:x.slug,name:String(x.name||"").slice(0,100),
            file:String(x.source_url||"").split("/").pop(),altLength:String(x.alt_text||"").length
          })):[];
          console.log("CMS_"+label.toUpperCase()+"="+JSON.stringify(report.rest[label]));
        }else if(label==="menus"){
          const header=data?.success===true?data?.menus?.Header:{};
          console.log("CMS_HEADER_LOCALES="+JSON.stringify(Object.fromEntries(Object.entries(header||{}).map(([lang,v])=>[lang,v?.items?.length||0]))));
        }else if(label==="wp"){
          report.rest[label].hasTablepressRoutes=Object.keys(data?.routes||{}).filter(x=>x.startsWith("/tablepress/")).slice(0,30);
          console.log("CMS_TABLEPRESS_ROUTES="+JSON.stringify(report.rest[label].hasTablepressRoutes));
        }
      }
    }catch(e){report.rest[label]={error:String(e.code||e.name||"request")};console.log("CMS_REST_"+label.toUpperCase()+"=ERROR "+report.rest[label].error)}
  }
  await context.close();
}finally{await browser.close()}
await writeFile(outDir+"/inventory.json",JSON.stringify(report,null,2)+"\n");
console.log("CMS_INVENTORY_READ_ONLY=COMPLETE; writes=0");

const failures = Object.entries(report.rest).filter(([, result]) => result.error || !(result.status >= 200 && result.status < 300));
for (const [label, result] of failures) console.error("CMS_INVENTORY_FAILED endpoint=" + label + " status=" + (result.status || "transport"));
if (failures.length) process.exitCode = 1;
