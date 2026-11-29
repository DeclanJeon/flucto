import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchJson } from '../dist-electron/cli/searchJson.js';

const src = (platform, count, error) => ({platform,count,error,method:'web-index',nativeError:'login required'});
const video = {platform:'instagram',originalUrl:'https://www.instagram.com/reel/test/',view_count:9999999};
test('web-index social candidates do not turn raw counts into verified views',()=>{
 const result=searchJson({videos:[video],sources:[src('instagram',1),src('tiktok',0,'search unavailable')]});
 assert.equal(result.status,'partial');
 assert.deepEqual(result.sources.map(s=>s.status),['ok','failed']);
 assert.equal(result.sources[0].nativeError,'login required');
 assert.deepEqual(result.videos[0].metrics,{views:null,publishedAt:null});
 assert.equal(result.videos[0].originalUrl,video.originalUrl);
});
test('no results and source failure are distinct',()=>{
 assert.equal(searchJson({videos:[],sources:[src('instagram',0)]}).status,'empty');
 assert.equal(searchJson({videos:[],sources:[src('tiktok',0,'search unavailable')]}).status,'failed');
 assert.equal(searchJson({videos:[],sources:[src('instagram',0),src('tiktok',0,'search unavailable')]}).status,'partial');
});
