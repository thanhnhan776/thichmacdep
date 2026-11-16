import { test } from 'node:test';
import assert from 'node:assert/strict';
import { managedImageKey } from '../apps/api/src/services/managed-image-key.ts';

const filename = '12345678-1234-4123-8123-123456789abc.jpg';
const base = 'https://images.example.test/products/';

test('resolves canonical upload URLs including the bucket prefix', () => {
  assert.equal(managedImageKey(base + filename, base), `products/${filename}`);
  assert.equal(managedImageKey(`http://localhost:4200/api/images/${filename}`, 'http://localhost:4200/api/images/', true), filename);
});

test('rejects URL aliases and non-upload filenames', () => {
  for (const url of [
    `${base}${filename}?x=1`, `${base}${filename}#fragment`,
    `${base}%31${filename.slice(1)}`, `${base}../products/${filename}`,
    `https://images.example.test.evil/products/${filename}`,
    `https://user@images.example.test/products/${filename}`,
    `${base}${filename.toUpperCase()}`, `${base}other.jpg`,
    `${base}${filename}/extra`,
  ]) assert.equal(managedImageKey(url, base), null, url);
});

test('rejects uncertain base configuration and local URLs without opt-in', () => {
  for (const configured of [
    undefined, 'https://images.example.test/products', 'https://images.example.test/a/../products/',
    'https://images.example.test/%70roducts/', 'https://user@images.example.test/products/',
    'https://images.example.test/products/?query=1',
  ]) assert.equal(managedImageKey(base + filename, configured), null);
  assert.equal(managedImageKey(`http://localhost:4200/api/images/${filename}`, 'http://localhost:4200/api/images/'), null);
});
