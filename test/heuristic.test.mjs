import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyTask, extractUrlFromTask, siteSearchUrl } from '../src/classify.js';
import { checkPublicUrl, dangerInTask, dangerInElement, hostnameLooksPrivate } from '../src/safety.js';
import { extractJson, personaLeak } from '../src/brain.js';

test('chat mode: greetings, writing, general knowledge', () => {
  for (const t of [
    'Hello', 'Hi Bro', 'Write a poem about Lagos', 'Explain what an API is',
    'What is the capital of France?', 'How do I cook jollof rice?',
    'Translate hello to Yoruba', 'Tell me a joke', 'Write code for a todo app',
  ]) assert.equal(classifyTask(t), 'chat', t);
});

test('browse mode: web intent, urls, current info', () => {
  for (const t of [
    'Search for what is an API and summarize the top result',
    'Go to example.com and tell me what it says',
    'Open https://en.wikipedia.org/wiki/Nigeria',
    'Open the Wikipedia page for Nigeria and give me a summary',
    'Search for the price of iPhone 15 in Nigeria',
    'What is the latest news today?',
    'Check the weather in Lagos',
    'How much is dollar rate now?',
    'Google best phones 2026',
  ]) assert.equal(classifyTask(t), 'browse', t);
});

test('extractUrlFromTask', () => {
  assert.equal(extractUrlFromTask('go to example.com please'), 'https://example.com');
  assert.equal(extractUrlFromTask('open https://a.b/c.'), 'https://a.b/c');
  assert.equal(extractUrlFromTask('hello there'), null);
});

test('safety: public urls allowed, private blocked', () => {
  assert.equal(checkPublicUrl('https://example.com/').ok, true);
  assert.equal(checkPublicUrl('https://en.wikipedia.org/wiki/API').ok, true);
  for (const u of [
    'http://localhost:4173/', 'http://127.0.0.1/admin', 'http://10.0.0.5/',
    'http://192.168.1.1/', 'http://172.16.0.1/', 'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/', 'http://foo.local/', 'http://foo.internal/',
    'file:///etc/passwd', 'ftp://example.com/', 'https://user:pass@example.com/',
    'not a url',
  ]) assert.equal(checkPublicUrl(u).ok, false, u);
  assert.equal(hostnameLooksPrivate('example.com'), false);
  assert.equal(hostnameLooksPrivate('localhost'), true);
});

test('safety: danger tasks and elements', () => {
  assert.ok(dangerInTask('log in to my bank'));
  assert.ok(dangerInTask('pay for this order'));
  assert.ok(dangerInTask('download the file'));
  assert.equal(dangerInTask('summarize this page'), null);
  assert.equal(dangerInElement('Buy now'), true);
  assert.equal(dangerInElement('Sign in'), true);
  assert.equal(dangerInElement('Read more'), false);
});

test('brain helpers: extractJson + persona guard', () => {
  assert.deepEqual(extractJson('blah {"action":"done"} trailing'), { action: 'done' });
  assert.deepEqual(extractJson('{"action":"click","index":3}'), { action: 'click', index: 3 });
  assert.equal(extractJson('no json here'), null);
  assert.equal(personaLeak('I am Doom, sovereign logic'), true);
  assert.equal(personaLeak('An API is an interface.'), false);
});

test('site search: open site and search for X', () => {
  assert.equal(siteSearchUrl('Open https://www.youtube.com/ and search for Dom-X goku').url,
    'https://www.youtube.com/results?search_query=Dom-X%20goku&hl=en');
  assert.equal(siteSearchUrl('open github.com and search for doomgpt').query, 'doomgpt');
  assert.equal(siteSearchUrl('search for what is an API'), null);
});
