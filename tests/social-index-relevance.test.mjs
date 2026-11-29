import {test} from 'node:test';
import assert from 'node:assert/strict';
import {searchWebIndex} from '../dist-electron/main/search/webIndexSearch.js';
const card=(href,title)=>({href,title,cardText:title,thumb:'',hasVideo:true});
const run=(candidates)=>({state:'results',candidates,pageUrl:'https://index.example/',servedPage:true});

test('TikTok results require topical title evidence before the limit is applied',async()=>{
 const result=await searchWebIndex('tiktok','iced coffee recipe',1,{runPage:async()=>run([
  card('https://www.tiktok.com/@test/video/123','A love song cover'),
  card('https://www.tiktok.com/@test/video/124','Iced coffee tutorial'),
 ])});
 assert.deepEqual(result.videos.map(v=>v.id),['124']);
});
test('unrelated reels are not returned as search success',async()=>{
 const result=await searchWebIndex('instagram','핸드드립 커피',5,{runPage:async()=>run([
  card('https://www.instagram.com/reel/ABCDEF/','Calisthenics workout'),
 ])});
 assert.equal(result.videos.length,0);
});

test('non-Hangul CJK queries match unspaced titles on TikTok',async()=>{
 const result=await searchWebIndex('tiktok','猫動画',5,{runPage:async()=>run([
  card('https://www.tiktok.com/@neko/video/201','かわいい猫動画まとめ'),
  card('https://www.tiktok.com/@other/video/202','料理レシピ'),
 ])});
 assert.deepEqual(result.videos.map(v=>v.id),['201']);
});

test('plural queries match singular titles and vice versa',async()=>{
 const result=await searchWebIndex('tiktok','cats',5,{runPage:async()=>run([
  card('https://www.tiktok.com/@pet/video/301','cute cat video'),
 ])});
 assert.deepEqual(result.videos.map(v=>v.id),['301']);
});

test('handle queries match uploader even when title omits handle',async()=>{
 const result=await searchWebIndex('tiktok','@barista_kim',5,{runPage:async()=>run([
  card('https://www.tiktok.com/@barista_kim/video/401','Morning pour over'),
 ])});
 assert.deepEqual(result.videos.map(v=>v.id),['401']);
});

test('symbol or emoji-only queries do not drop all results',async()=>{
 const result=await searchWebIndex('tiktok','☕🔥',5,{runPage:async()=>run([
  card('https://www.tiktok.com/@cafe/video/501','Morning brew clip'),
 ])});
 assert.deepEqual(result.videos.map(v=>v.id),['501']);
});
