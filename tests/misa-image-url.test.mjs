import { test } from 'node:test';
import assert from 'node:assert/strict';
import { misaImageUrl, publicImageUrl } from '../apps/api/src/services/image-url.ts';

test('accepts HTTPS image URLs on the Misa registrable domain without fetching', () => {
  assert.equal(misaImageUrl('https://images.misa.vn/products/demo.jpg'), 'https://images.misa.vn/products/demo.jpg');
  assert.equal(misaImageUrl('https://misa.vn/demo.png'), 'https://misa.vn/demo.png');
  const cdnUrl = 'https://eshopappg3.misacdn.net/api/file/files/image.jpg?type=3&dbId=11111111-2222-4333-8444-555555555555&name=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jpg';
  assert.equal(misaImageUrl(cdnUrl), cdnUrl);
});

test('rejects unsafe protocols, host lookalikes, credentials and URL modifiers', () => {
  for (const value of [
    'http://images.misa.vn/demo.jpg',
    'https://misa.vn.evil.test/demo.jpg',
    'https://evil-misa.vn/demo.jpg',
    'https://user@images.misa.vn/demo.jpg',
    'https://images.misa.vn:8443/demo.jpg',
    'https://images.misa.vn/demo.jpg?next=https://evil.test',
    'https://images.misa.vn/demo.jpg#fragment',
    'https://images.misa.vn./demo.jpg',
    'https://misa.vn\u0000.evil.test/demo.jpg',
    'https://images.misa.vn\n@evil.test/demo.jpg',
    'https://evil.misacdn.net/api/file/files/image.jpg?type=3&dbId=11111111-2222-4333-8444-555555555555&name=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jpg',
    'https://eshopappg3.misacdn.net/image.jpg?type=3&dbId=11111111-2222-4333-8444-555555555555&name=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jpg&next=https://evil.test',
    'https://eshopappg3.misacdn.net/image.jpg?type=3&type=3&dbId=11111111-2222-4333-8444-555555555555&name=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jpg',
    'https://eshopappg3.misacdn.net/image.jpg?type=2&dbId=11111111-2222-4333-8444-555555555555&name=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jpg',
    'not a URL',
  ]) assert.equal(misaImageUrl(value), null, value);
});

test('treats empty Misa image values as absent', () => {
  for (const value of [null, undefined, '', '   ']) assert.equal(misaImageUrl(value), null);
});

test('allows the browser-normalized default HTTPS port', () => {
  assert.equal(misaImageUrl('https://images.misa.vn:443/demo.jpg'), 'https://images.misa.vn/demo.jpg');
});

test('public previews accept only validated Misa URLs', () => {
  const valid = [
    'https://images.misa.vn/products/demo.jpg',
    'https://misa.vn/demo.png',
    'https://eshopappg3.misacdn.net/api/file/files/image.jpg?type=3&dbId=11111111-2222-4333-8444-555555555555&name=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jpg',
  ];
  for (const value of valid) assert.equal(publicImageUrl(value), value);
  for (const value of [
    'https://misa.vn.evil.test/demo.jpg',
    'https://images.misa.vn/demo.jpg?next=https://evil.test',
    'https://eshopappg3.misacdn.net/image.jpg?type=3&dbId=bad&name=bad.jpg',
  ]) assert.equal(publicImageUrl(value), null, value);
});
