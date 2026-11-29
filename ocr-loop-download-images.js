const fs = require('fs');
const path = require('path');
const { recognizeImage } = require('./ocr-engine');
(async()=>{
 const dir=path.join(process.env.USERPROFILE,'Downloads');
 const files=fs.readdirSync(dir).filter(n=>/^images(?: \(\d+\))?\.jpe?g$/i.test(n)).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
 const out=[];
 for (const name of files) {
  const started=Date.now(); console.log(`START ${name}`);
  try {
   const r=await recognizeImage(fs.readFileSync(path.join(dir,name)));
   const row={file:name,ms:Date.now()-started,engine:r.preprocessing?.engineUsed,confidence:r.confidence,chars:r.text?.length,receipt:r.preprocessing?.selectionMethod,paddle:r.preprocessing?.paddle?.status,paddleUsed:r.preprocessing?.paddle?.used,warnings:r.warnings,text:r.text};
   out.push(row); console.log(`DONE ${name} engine=${row.engine} conf=${row.confidence} chars=${row.chars} receipt=${row.receipt}\n${row.text}\nWARN=${(row.warnings||[]).join(' | ')}`);
  } catch(e) {out.push({file:name,error:String(e.stack||e)});console.log(`ERROR ${name}: ${e.message}`);}
 }
 fs.writeFileSync(path.join(__dirname,'ocr-loop-download-images-results.json'),JSON.stringify(out,null,2));
 console.log(`ALL_DONE ${out.length} images`);
})().catch(e=>{console.error(e);process.exitCode=1;});
