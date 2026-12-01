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

export function resolveOrder(input, tracks) {
  const value = input.trim();
  let matches;
  if (/^(?:\w+:|www\.)|:\/\//i.test(value)) {
    const key = trackKey(value);
    if (!key) throw Error('Нужна ссылка на отдельную песню Яндекс Музыки или VK.');
    matches = tracks.filter(t => t.keys.includes(key));
  } else {
    // Match the whole pair, including artist or song names containing a spaced dash.
    const pair = normalize(value).replace(/ [–—-] /gu, ' — ');
    matches = tracks.filter(t => normalize(t.artist + ' — ' + t.title).replace(/ [–—-] /gu, ' — ') === pair);
    if (!pair.includes(' — ')) throw Error('Введите исполнителя и название через тире.');
  }
  if (!matches.length) throw Error('Песня не найдена в каталоге эфира.');
  if (matches.length !== 1) throw Error('Найдено несколько версий. Пришлите ссылку на нужную.');
  if (matches[0].blocked) throw Error('Стример заблокировал песню.');
  return matches[0];
}

export function receive(state, event) {
  if (state.orders.some(o => o.id === event.id) || state.history.some(o => o.id === event.id)) return;
  const order = { id: event.id, reward: event.reward.id, owner: event.broadcaster_id,
    viewer: event.user_name, input: event.user_input, status: 'queued' };
  try { order.track = resolveOrder(order.input, state.tracks).id; }
  catch (error) { order.status = 'CANCELED'; order.reason = error.message; }
  state.orders.push(order);
}
