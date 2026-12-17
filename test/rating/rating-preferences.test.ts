import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
const actualRequire=createRequire(import.meta.url)
test('自动补分偏好默认关闭、按用户落盘隔离、布尔校验且关闭保留其他用户',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'lx-rating-preferences-'))
 try{
  const mod={exports:{} as any}
  const require=(id:string)=>id==='@/user'?{getUserDirname:(user:string)=>user}:actualRequire(id)
  vm.runInNewContext(transformSync(fs.readFileSync('src/server/rating/ratingPreferences.ts','utf8'),{loader:'ts',format:'cjs'}).code,{module:mod,exports:mod.exports,require,global:{lx:{userPath:root}},console:{warn(){}}})
  const api=mod.exports
  assert.equal(api.readRatingPreferences('a').dislikeAutoRating,false)
  api.saveRatingPreferences('a',true);assert.equal(api.readRatingPreferences('a').dislikeAutoRating,true);assert.equal(api.readRatingPreferences('b').dislikeAutoRating,false)
  for(const value of [1,'true',null,{},undefined])assert.throws(()=>api.saveRatingPreferences('a',value))
  assert.equal(api.readRatingPreferences('a').dislikeAutoRating,true)
  api.saveRatingPreferences('b',true);api.saveRatingPreferences('a',false);assert.equal(api.readRatingPreferences('a').dislikeAutoRating,false);assert.equal(api.readRatingPreferences('b').dislikeAutoRating,true)
  const file=path.join(root,'a/rating/preferences.json');assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).dislikeAutoRating,false);assert.equal(fs.existsSync(file+'.tmp'),false)
  fs.writeFileSync(file,'broken');assert.equal(api.readRatingPreferences('a').dislikeAutoRating,false)
 }finally{fs.rmSync(root,{recursive:true,force:true})}
})

const subsonicSource=fs.readFileSync('src/server/integrations/subsonic.ts','utf8')
const recStart=subsonicSource.indexOf('    private async handleGetRecommendedSongs(')
const recEnd=subsonicSource.indexOf('    private async ',recStart+20)
const filterStart=subsonicSource.indexOf('    private async filterRecommendationEntries(')
const filterEnd=subsonicSource.indexOf('    private async renderRandomSongs(',filterStart)
for(const enabled of [false,true]) test(`每日推荐低分排除遵守开关 ${enabled}`,async()=>{
 const context:any={global:{lx:{config:{'subsonic.dislikeNoRecommend':enabled,'subsonic.dislikeRating':1}}},localRatingId:(t:any)=>t.platformId||t.id,fetchRecommendedSongs:async()=>[{id:'wy_1'},{id:'wy_2'}],subsonicLog:{error(){}}}
 vm.runInNewContext(transformSync(`class Harness { async filterDislikedEntries(_u,entries){return entries} async getUserSubsonicMeta(){ return {ratings:{wy_1:1,wy_2:5}} } renderRandomSongs(_res,rows){return rows} ${subsonicSource.slice(filterStart,filterEnd)} ${subsonicSource.slice(recStart,recEnd)} }; globalThis.instance=new Harness()`,{loader:'ts',format:'cjs'}).code,context)
 const rows=await context.instance.handleGetRecommendedSongs({},'a',new URLSearchParams(),'json')
 assert.equal(rows.length,enabled?1:2)
})
