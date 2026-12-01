import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveOrder, receive, trackKey} from './orders.mjs';

const track = {id:'1',artist:'Кино',title:'Группа крови',keys:['ya:42','vk:-1_22']};
test('обе части запроса и обе ссылки ведут к одной записи',() => {
  for (const input of [' КИНО  —  группа крови ', 'Кино - Группа крови',
    'https://music.yandex.ru/album/3/track/42?utm_source=share',
    'https://vk.com/audio-1_22','https://vk.ru/music?z=audio-1_22']) {
    assert.equal(resolveOrder(input,[track]),track);
    assert.throws(() => resolveOrder(input,[{...track,blocked:true}]),/заблокировал/);
  }
});
test('пустые, неполные и неоднозначные запросы отклоняются',() => {
  for (const input of ['', 'Кино','Группа крови','Кино — ', 'Кино — песня','Другой — Группа крови',
    'https://music.yandex.ru/album/3','https://vk.com/artist/123','https://vk.com.evil.example/audio-1_22',
    'https://vk.com@evil.example/audio-1_22','https://music.yandex.ru/track/55']) {
    assert.throws(() => resolveOrder(input,[track]));
  }
  assert.throws(() => resolveOrder('Кино — Группа крови',[track,{...track,id:'2'}]),/несколько/);
  assert.equal(trackKey('http://vk.com/audio-1_22'),null);
});
test('повторное получение заявки не создаёт вторую запись или возврат',() => {
  for (const [input,status] of [['Кино — Группа крови','queued'],['','CANCELED']]) {
    const state = {tracks:[track],orders:[],history:[]};
    const event = {id:'r',reward:{id:'rw'},broadcaster_id:'b',user_name:'v',user_input:input};
    receive(state,event); receive(state,event);
    assert.equal(state.orders.length,1); assert.equal(state.orders[0].status,status);
    state.history.push(state.orders.pop()); receive(state,event); assert.equal(state.orders.length,0);
  }
});
