const yandex = new Set(['music.yandex.ru', 'music.yandex.com', 'music.yandex.kz', 'music.yandex.by']);
const vk = new Set(['vk.com', 'vk.ru', 'm.vk.com', 'm.vk.ru', 'vkmusic.ru']);

export function trackKey(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (yandex.has(url.hostname)) {
    const track = url.pathname.match(/^\/(?:album\/\d+\/)?track\/(\d+)\/?$/);
    return track ? 'ya:' + track[1] : null;
  }
  if (vk.has(url.hostname)) {
    const selector = /^\/(?:audio|music)\/?$/.test(url.pathname)
      ? url.searchParams.get('z') || '' : url.pathname.slice(1);
    const track = selector.match(/^audio(-?\d+_\d+)(?:\/[\w-]+)?\/?$/);
    return track ? 'vk:' + track[1] : null;
  }
  return null;
}

const normalize = text => text.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('ru');

const pair = text => normalize(text).replace(/ [–—-] /gu, ' — ');
export const samePair = (value,t) => pair(value) === pair(t.artist + ' — ' + t.title);
export function parseRequest(input) {
  const value = typeof input === 'string' ? input.trim() : '';
  if (value.length > 500) throw Error('Заказ слишком длинный.');
  if (/^(?:\w+:|www\.)|:\/\//i.test(value)) {
    const key = trackKey(value);
    if (!key) throw Error('Нужна ссылка на отдельную песню Яндекс Музыки или VK.');
    return {value,key};
  }
  const name = pair(value);
  if (!/^.+ — .+$/u.test(name)) throw Error('Введите исполнителя и название через тире.');
  return {value,query:name.replaceAll(' — ',' ')};
}
function matches(request,t) {
  return request.key ? t.keys.includes(request.key) : samePair(request.value,t);
}
function aliases(a,b) {
  if (a.keys.some(k=>b.keys.includes(k))) return true;
  if (a.isrc && b.isrc) return a.isrc.toUpperCase() === b.isrc.toUpperCase();
  // Only fold cross-platform copies with the same full title and playing time.
  return a.keys.length && b.keys.length && a.keys.every(k=>b.keys.every(x=>x.slice(0,2)!==k.slice(0,2)))
    && samePair(a.artist+' — '+a.title,b) && a.duration && b.duration && Math.abs(a.duration-b.duration)<=1;
}
export function selectTrack(request, stored, remote = [], unavailable = []) {
  const options = stored.filter(t=>matches(request,t));
  const groups = options.map(t=>({...t,keys:[...t.keys]}));
  for (const row of remote.filter(t=>matches(request,t))) {
    const identities = stored.filter(t=>aliases(t,row));
    if (identities.some(t=>t.blocked)) throw Error('Стример заблокировал песню.');
    let group = groups.find(t=>aliases(t,row));
    if (!group) {
      const known = identities[0];
      group = {...row,...known,keys:[...new Set([...(known?.keys || []),...row.keys])]};
      groups.push(group);
    } else group.keys = [...new Set([...group.keys,...row.keys])];
    group.duration ||= row.duration;
    group.isrc ||= row.isrc;
    if (row.audio && (!group.audio || group.remote)) group.audio = row.audio;
  }
  if (groups.some(t=>t.blocked)) throw Error('Стример заблокировал песню.');
  if (!groups.length) {
    if (unavailable.length) throw Error('Поиск недоступен: ' + unavailable.join(', '));
    throw Error('Песня не найдена.');
  }
  if (groups.length !== 1) throw Error('Найдено несколько версий. Пришлите ссылку на нужную.');
  return groups[0];
}
export const knownOrder = (state,id) => [...state.orders,...state.history].some(o=>o.id===id);
export function newOrder(event) {
  return {id:event.id,reward:event.reward.id,owner:event.broadcaster_id,viewer:event.user_name,input:event.user_input,status:'queued'};
}
export function skipDecision(event,startedAt,now=Date.now()) {
  const redeemed = Date.parse(event.redeemed_at);
  return Number.isFinite(startedAt) && redeemed >= startedAt && redeemed <= now;
}
