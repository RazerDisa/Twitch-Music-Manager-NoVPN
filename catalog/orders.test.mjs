import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRequest, selectTrack, skipDecision, knownOrder, trackKey} from './orders.mjs';
import {searchProviders} from '../api/music-search.mjs';

const song = {artist:'Кино',title:'Группа крови',duration:279};
const ya = {...song,keys:['ya:42'],audio:''};
const vk = {...song,keys:['vk:-1_22'],audio:'https://example.test/recording'};
const stored = {...song,id:'previous',keys:[...ya.keys,...vk.keys],audio:'https://example.test/local'};
const query = parseRequest(' КИНО  —  группа крови ');
test('поиск вне локального каталога параллельно запрашивает обе площадки',async()=>{
  const started = [];
  let release;
  const barrier = new Promise(resolve=>{ release=resolve; });
  const result = searchProviders(query,{
    ya:async r=>{started.push('ya'); await barrier; assert.equal(r.query,'кино группа крови'); return [ya];},
    vk:async()=>{started.push('vk'); await barrier; return [vk,{...vk,artist:'Другая группа'}];}
  });
  assert.deepEqual(started,['ya','vk']); release();
  const data = await result;
  assert.equal(data.tracks.length,2);
  const match = selectTrack(query,[],data.tracks);
  assert.deepEqual(match.keys,[...ya.keys,...vk.keys]); assert.equal(match.audio,vk.audio);
});
test('ссылки обеих площадок, блокировки и неполные запросы',()=>{
  for (const input of ['Кино - Группа крови','https://music.yandex.ru/album/3/track/42?utm_source=share',
    'https://vk.com/audio-1_22','https://vk.ru/music?z=audio-1_22']) {
    assert.equal(selectTrack(parseRequest(input),[stored]).id,stored.id);
    assert.throws(()=>selectTrack(parseRequest(input),[{...stored,blocked:true}]),/заблокировал/);
  }
  for(const input of ['','Кино','Группа крови','Кино — ','https://music.yandex.ru/album/3',
    'https://vk.com/artist/123','https://vk.com.evil.example/audio-1_22','https://vk.com@evil.example/audio-1_22']) assert.throws(()=>parseRequest(input));
  assert.equal(trackKey('http://vk.com/audio-1_22'),null);
});
test('разные записи требуют ссылки, ошибки провайдера не маскируют найденную песню',async()=>{
  const data=await searchProviders(query,{ya:async()=>{throw Error('offline')},vk:async()=>[vk]});
  assert.deepEqual(data.unavailable,['ya']);
  assert.equal(selectTrack(query,[],data.tracks,data.unavailable).audio,vk.audio);
  assert.throws(()=>selectTrack(query,[],[],data.unavailable),/недоступен/);
  assert.throws(()=>selectTrack(query,[],[ya,{...vk,duration:390}]),/несколько/);
  assert.throws(()=>selectTrack(parseRequest('https://vk.com/audio-1_22'),[{...ya,blocked:true}],[vk]),/заблокировал/);
});
test('скип относится только к песне, уже звучавшей в момент покупки',()=>{
  const event={redeemed_at:'2026-12-01T10:00:00.500Z'},t=Date.parse(event.redeemed_at);
  assert.ok(skipDecision(event,t-100,t+100));
  assert.equal(skipDecision(event,t+1,t+100),false);
  assert.equal(skipDecision(event,null,t+100),false);
  assert.ok(knownOrder({orders:[{id:'seen'}],history:[]},'seen'));
  assert.ok(knownOrder({orders:[],history:[{id:'done'}]},'done'));
});
test('сервер вызывает методы Яндекса и VK и переводит ответы в общий формат',async t=>{
  const originalFetch=globalThis.fetch;
  const previous=process.env.VK_MUSIC_TOKEN;
  process.env.VK_MUSIC_TOKEN='fixture';
  t.after(()=>{globalThis.fetch=originalFetch;if(previous===undefined) delete process.env.VK_MUSIC_TOKEN;else process.env.VK_MUSIC_TOKEN=previous;});
  const hosts=[];
  globalThis.fetch=async (url,options)=>{
    const u=new URL(url); hosts.push(u.hostname);
    if(u.hostname==='api.music.yandex.net') {
      assert.equal(u.pathname,'/search');assert.equal(u.searchParams.get('text'),query.query);
      return Response.json({result:{tracks:{results:[{id:42,title:song.title,artists:[{name:song.artist}],durationMs:279000}]}}});
    }
    assert.equal(u.pathname,'/method/audio.search');assert.equal(options.body.get('q'),query.query);
    return Response.json({response:{items:[{...song,id:22,owner_id:-1}]}});
  };
  const page=await searchProviders(query);
  assert.deepEqual(hosts.sort(),['api.music.yandex.net','api.vk.com']);
  assert.deepEqual(page.unavailable,[]);assert.deepEqual(page.tracks.map(t=>t.keys),[ya.keys,vk.keys]);
});
