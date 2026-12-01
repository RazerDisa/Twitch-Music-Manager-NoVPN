import { receive, resolveOrder, trackKey } from './orders.mjs';

const $ = id => document.getElementById(id);
const storage = 'music-catalog-panel-v1';
const redirect = location.origin + location.pathname;
const empty = () => ({tracks: [], orders: [], history: [], playlist: '', cursor: 0, volume: 60});
const prompt = 'Ссылка на песню из каталога эфира в Яндекс Музыке или VK, либо Исполнитель — Название. Для заказа нужны оба поля. Ошибка или пропуск — возврат баллов.';
const rewardName = 'Музыка эфира · заказать песню';
let state, session, running = false, current, busy = false;
const failed = new Set();
const save = () => localStorage.setItem(storage, JSON.stringify(state));
const show = (id, message) => { $(id).textContent = message; };
const action = (id, fn, output='message') => {
  $(id).addEventListener($(id).tagName === 'FORM' ? 'submit' : 'click', async event => {
    event.preventDefault();
    try { await fn(); } catch (error) { show(output, error.message); }
  });
};
function list(id, items, describe, control) {
  $(id).replaceChildren(...items.map(item => {
    const row = document.createElement('li');
    row.append(describe(item));
    if (control) control(row, item);
    return row;
  }));
}
const label = t => t.artist + ' — ' + t.title;
const trackOf = o => state.tracks.find(t => t.id === o.track);
function render() {
  const groups = [...new Set(state.tracks.map(t => t.group))];
  $('playlist').replaceChildren(new Option('Только заказы',''), ...groups.map(s => new Option(s,s)));
  $('playlist').value = state.playlist;
  $('volume').value = state.volume;
  show('now', current ? label(current.track) + ' · ' + (current.order?.viewer || current.track.group) : 'Очередь свободна');
  $('skip').disabled = $('banNow').disabled = !current;
  list('tracks',state.tracks,t => label(t) + ' · ' + t.group, (row,t) => {
    const button = document.createElement('button');
    button.textContent = t.blocked ? 'Разблокировать' : 'Заблокировать';
    button.onclick = () => block(t);
    row.append(button);
  });
  list('orders',state.orders,o => (trackOf(o) ? label(trackOf(o)) : o.input) + ' · ' + o.viewer + ' · ' +
    (o.status === 'CANCELED' ? 'ожидает возврата: ' + o.reason : o.status === 'FULFILLED' ? 'ожидает подтверждения Twitch' : current?.order === o ? 'играет' : 'в очереди'));
  list('history',state.history,o => o.input + ' · ' + o.viewer + ' · ' + (o.status === 'CANCELED' ? 'баллы возвращены' : 'выполнен') + (o.reason ? ' · ' + o.reason : ''));
}
function block(track) {
  track.blocked = !track.blocked;
  if (track.blocked) {
    for (const o of state.orders.filter(o => o.track === track.id && o.status === 'queued')) {
      o.status = 'CANCELED'; o.reason = 'Песня заблокирована';
    }
    if (current?.track === track) stopAudio();
  }
  save(); render(); advance(); sync();
}
function stopAudio() {
  if (!current) return;
  const { audio } = current;
  current = null;
  audio.onended = audio.onerror = audio.onloadedmetadata = null;
  audio.pause(); audio.removeAttribute('src'); audio.load();
}
function finish(status, reason='') {
  if (!current) return;
  const { order } = current;
  if (order) { order.status = status; order.reason = reason; }
  stopAudio(); save(); render(); advance(); sync();
}
function advance() {
  if (!running || current) return;
  const order = state.orders.find(o => o.status === 'queued');
  const playlist = state.tracks.filter(t => t.group === state.playlist && !t.blocked && !failed.has(t.id));
  const track = order ? trackOf(order) : playlist.length ? playlist[state.cursor % playlist.length] : null;
  if (!track) return;
  if (!order) state.cursor++;
  const audio = new Audio();
  current = { order, track, audio };
  const cancel = reason => {
    if (current?.audio !== audio) return;
    if (!order) failed.add(track.id);
    show('message',reason); finish('CANCELED', reason);
  };
  audio.volume = state.volume / 100;
  audio.onended = () => { if (current?.audio === audio) finish('FULFILLED'); };
  audio.onerror = () => cancel('Аудиофайл недоступен');
  audio.onloadedmetadata = () => {
    if (order && (!Number.isFinite(audio.duration) || audio.duration > 420)) cancel('Лимит заказа — 7 минут');
  };
  audio.src = track.audio;
  save(); render();
  audio.play().catch(error => {
    if (current?.audio !== audio) return;
    if (error.name === 'NotAllowedError') {
      running = false; show('message','Браузер ждёт нажатия «Запустить эфир».');
    } else cancel('Ошибка воспроизведения');
  });
}
async function helix(resource, params, method='GET', body) {
  const response = await fetch('https://api.twitch.tv/helix/channel_points/custom_rewards' + resource + '?' + new URLSearchParams(params), {
    method, headers: {'Client-Id':session.client, Authorization:'Bearer ' + session.token, 'Content-Type':'application/json'},
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) {
    const error = Error('Twitch HTTP ' + response.status);
    error.status = response.status;
    throw error;
  }
  return response.json();
}
async function settle(order) {
  const params = {broadcaster_id:order.owner, reward_id:order.reward, id:order.id};
  let result;
  try { result = await helix('/redemptions', params, 'PATCH', {status:order.status}); }
  catch (error) {
    // A previous PATCH can succeed even when the response never reaches this browser.
    if (![400,404,409].includes(error.status)) throw error;
    result = await helix('/redemptions', params);
  }
  const remote = result.data.find(o => o.id === order.id);
  if (!remote || !['CANCELED','FULFILLED'].includes(remote.status)) throw Error('Twitch ещё не подтвердил операцию.');
  if (remote.status !== order.status) order.reason = 'Статус изменён в Twitch';
  order.status = remote.status;
  state.orders = state.orders.filter(o => o !== order);
  state.history.unshift(order); state.history.length = Math.min(state.history.length, 200);
  save();
}
async function sync() {
  if (busy || !session || !state.reward || session.owner !== state.owner) return;
  busy = true;
  try {
    let after;
    do {
      const params = {broadcaster_id:state.owner,reward_id:state.reward,status:'UNFULFILLED',first:50,sort:'OLDEST'};
      if (after) params.after = after;
      const page = await helix('/redemptions',params);
      for (const event of page.data) receive(state,event);
      save();
      after = page.pagination?.cursor;
    } while (after);
    let issue = '';
    for (const order of [...state.orders]) {
      if (order.status === 'queued' || order.owner !== session.owner) continue;
      try { await settle(order); } catch (error) {
        issue = error.message + ' · ожидает повторной отправки';
        if ([401,403,429].includes(error.status)) break;
      }
    }
    show('network',issue || 'Приём заказов активен');
  } catch (error) { show('network',error.message + ' · очередь сохранена'); }
  finally { busy = false; render(); advance(); }
}
async function login() {
  const client = $('client').value.trim(), nonce = crypto.randomUUID();
  sessionStorage.setItem('catalog-client',client); sessionStorage.setItem('catalog-nonce',nonce);
  location.assign('https://id.twitch.tv/oauth2/authorize?' + new URLSearchParams({
    client_id:client,redirect_uri:redirect,response_type:'token',scope:'channel:manage:redemptions',state:nonce,force_verify:'true'
  }));
}
async function restoreLogin() {
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.has('access_token')) {
    history.replaceState(null,'',redirect);
    if (!hash.get('state') || hash.get('state') !== sessionStorage.getItem('catalog-nonce')) throw Error('Вход Twitch не подтверждён');
    sessionStorage.removeItem('catalog-nonce'); sessionStorage.setItem('catalog-token',hash.get('access_token'));
  }
  const token = sessionStorage.getItem('catalog-token');
  if (!token) return;
  const response = await fetch('https://id.twitch.tv/oauth2/validate',{headers:{Authorization:'OAuth ' + token}});
  if (!response.ok) throw Error('Войдите в Twitch повторно.');
  const info = await response.json();
  if (info.client_id !== $('client').value || !info.scopes?.includes('channel:manage:redemptions')) throw Error('Проверьте Client ID и повторите вход.');
  if (state.owner && (state.owner !== info.user_id || state.client !== info.client_id)) throw Error('Для этой панели нужен исходный канал и Client ID награды.');
  session = {token,client:info.client_id,owner:info.user_id};
  show('connection','Twitch · ' + info.login); await sync();
}
async function connectReward() {
  if (!session) throw Error('Сначала войдите через Twitch.');
  const cost = Number($('cost').value);
  if (!Number.isInteger(cost) || cost < 1 || cost > 1e9) throw Error('Проверьте стоимость награды.');
  const params = {broadcaster_id:session.owner};
  const owned = await helix('',{...params,only_manageable_rewards:true});
  const existing = owned.data.find(r => state.reward ? r.id === state.reward : r.title === rewardName);
  if (state.reward && !existing) throw Error('Сохранённая награда недоступна этому приложению.');
  const config = {cost,prompt,is_user_input_required:true,should_redemptions_skip_request_queue:false};
  const result = existing ? await helix('',{...params,id:existing.id},'PATCH',config)
    : await helix('',params,'POST',{...config,title:rewardName});
  state.owner = session.owner; state.client = session.client; state.reward = result.data[0].id; state.cost = cost;
  save(); await sync();
}
async function init() {
  state = JSON.parse(localStorage.getItem(storage) || 'null') || empty();
  show('redirect',redirect);
  $('client').value = sessionStorage.getItem('catalog-client') || state.client || '';
  $('cost').value = state.cost || 500;
  action('loginForm',login,'network'); action('reward',connectReward,'network');
  action('trackForm',() => {
    const artist = $('artist').value.trim(), title = $('title').value.trim(), group = $('group').value.trim();
    const url = new URL($('audioUrl').value);
    if (!artist || !title || !group || url.protocol !== 'https:' || url.username || url.password) throw Error('Заполните поля и укажите прямую HTTPS-ссылку на аудио.');
    const keys = [...new Set($('links').value.split(/\s+/).filter(Boolean).map(trackKey))];
    if (keys.includes(null)) throw Error('Нужны полные HTTPS-ссылки на отдельные треки.');
    if (state.tracks.some(t => t.keys.some(k => keys.includes(k)))) throw Error('Такая ссылка уже есть в каталоге.');
    state.tracks.push({id:crypto.randomUUID(),artist,title,group,audio:url.href,keys,blocked:false});
    save(); $('trackForm').reset(); show('trackResult','Песня добавлена'); render(); advance();
  },'trackResult');
  action('testForm',() => show('message','Заказ проходит: ' + label(resolveOrder($('sample').value,state.tracks))));
  action('play',async () => {
    running = true; failed.clear();
    if (current) { try { await current.audio.play(); } catch (error) { running = false; throw error; } }
    else advance();
  });
  action('pause',() => { running = false; current?.audio.pause(); });
  action('skip',() => finish('CANCELED','Пропущено стримером'));
  action('banNow',() => { if (current) block(current.track); });
  $('volume').oninput = () => { state.volume = Number($('volume').value); if (current) current.audio.volume = state.volume / 100; save(); };
  $('playlist').onchange = () => { state.playlist = $('playlist').value; state.cursor = 0; failed.clear(); if (current && !current.order) stopAudio(); save(); render(); advance(); };
  render(); setInterval(sync,6000); await restoreLogin();
}
navigator.locks.request(storage,{ifAvailable:true},async lock => {
  if (!lock) { document.querySelector('main').inert = true; show('connection','Панель уже открыта в другой вкладке'); return; }
  try { await init(); } catch (error) { show('network',error.message); }
  await new Promise(() => {});
});
