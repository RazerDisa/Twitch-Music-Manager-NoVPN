// Server-only adapter. The browser never receives provider credentials.
import { parseRequest, samePair } from '../catalog/orders.mjs';

async function json(url, options = {}) {
  const res = await fetch(url, { ...options, redirect:'error', signal:AbortSignal.timeout(6000) });
  if (!res.ok) throw Error('HTTP ' + res.status);
  return res.json();
}
function licensedFile(isrc) {
  const base = process.env.MUSIC_LICENSED_AUDIO_BASE;
  if (!base || !/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/i.test(isrc || '')) return '';
  const url = new URL(base.replace(/\/?$/, '/') + isrc.toUpperCase() + '.mp3');
  return url.protocol === 'https:' ? url.href : '';
}
async function yandex(request) {
  const api = new URL('https://api.music.yandex.net/');
  if (request.key) api.pathname = '/tracks/' + request.key.slice(3);
  else {
    api.pathname = '/search';
    api.search = new URLSearchParams({text:request.query,type:'track',page:'0',nocorrect:'true'});
  }
  const token = process.env.YANDEX_MUSIC_TOKEN;
  const {result} = await json(api, {headers:token ? {Authorization:'OAuth ' + token} : {}});
  const rows = request.key ? result : result?.tracks?.results ?? (result?.tracks?.total === 0 || result?.type ? [] : undefined);
  if (!Array.isArray(rows)) throw Error('Неожиданный ответ Яндекс Музыки');
  return rows.filter(t => /^\d+$/.test(t.id) && t.artists?.length && t.title).map(t => ({
    keys:['ya:' + t.id], artist:t.artists.map(a=>a.name).join(', '),
    title:t.version ? t.title + ' (' + t.version + ')' : t.title,
    isrc:t.isrc || '', duration:Number(t.durationMs)/1000 || 0, audio:licensedFile(t.isrc)
  }));
}
async function vk(request) {
  if (!process.env.VK_MUSIC_TOKEN) throw Error('Отсутствует доступ к аудиокаталогу VK');
  const params = request.key ? {audios:request.key.slice(3)} : {q:request.query,count:'50',auto_complete:'0'};
  const method = request.key ? 'audio.getById' : 'audio.search';
  const data = await json('https://api.vk.com/method/' + method,{method:'POST',
    body:new URLSearchParams({...params,v:'5.199',access_token:process.env.VK_MUSIC_TOKEN})});
  if (data.error) throw Error('VK API ' + data.error.error_code);
  const rows = request.key ? data.response : data.response?.items;
  if (!Array.isArray(rows)) throw Error('Неожиданный ответ VK');
  return rows.filter(t=>t.id && t.owner_id && t.artist && t.title).map(t=>({
    keys:['vk:' + t.owner_id + '_' + t.id], artist:t.artist,title:t.subtitle ? t.title + ' (' + t.subtitle + ')' : t.title,
    isrc:t.isrc || '', duration:Number(t.duration)||0,
    audio:licensedFile(t.isrc) || (process.env.VK_STREAM_AUDIO === '1' && /^https:\/\//.test(t.url || '') ? t.url : '')
  }));
}
export async function searchProviders(request, adapters = {ya:yandex,vk}) {
  const names = request.key ? [request.key.slice(0,2)] : ['ya','vk'];
  const results = await Promise.allSettled(names.map(name=>adapters[name](request)));
  const tracks = [], unavailable = [];
  results.forEach((result,i)=>{
    if (result.status === 'rejected') unavailable.push(names[i]);
    else tracks.push(...result.value.filter(t=>request.key ? t.keys.includes(request.key) : samePair(request.value,t)));
  });
  return {tracks,unavailable};
}
export default async function handler(req,res) {
  res.setHeader('Cache-Control','no-store');
  if (req.method !== 'GET') return res.status(405).end();
  let request;
  try { request = parseRequest(req.query.input); }
  catch (error) { return res.status(400).json({error:error.message}); }
  if (!process.env.MUSIC_BROADCASTER_ID) return res.status(503).json({error:'Сервер поиска ещё не настроен.'});
  const bearer = req.headers.authorization || '';
  if (!bearer.startsWith('Bearer ')) return res.status(401).json({error:'Требуется вход в Twitch.'});
  try {
    const user = await json('https://id.twitch.tv/oauth2/validate',{headers:{Authorization:'OAuth ' + bearer.slice(7)}});
    if (user.user_id !== process.env.MUSIC_BROADCASTER_ID) return res.status(403).json({error:'Канал не подключён к поиску.'});
  } catch { return res.status(401).json({error:'Не удалось подтвердить вход в Twitch.'}); }
  return res.status(200).json(await searchProviders(request));
}
