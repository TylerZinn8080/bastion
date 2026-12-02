'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { xmlTag, xmlBlocks, xmlDecode, isLanHost } = require('../engine/util');

test('xmlTag: namespaces, attributes, case, whitespace in close tag, decoding', () => {
  assert.equal(xmlTag('<s:Body><u:NewPort a="1">8080</u:NewPort ></s:Body>', 'NewPort'), '8080');
  assert.equal(xmlTag('<FRIENDLYNAME>Box &amp; Co</friendlyName>', 'friendlyName'), 'Box & Co');
  assert.equal(xmlTag('<x><![CDATA[a<b]]></x>', 'x'), 'a<b');
  assert.equal(xmlTag('<a>&#65;&#x42;</a>', 'a'), 'AB');
  assert.equal(xmlTag('<a>missing', 'a'), null);
  assert.equal(xmlTag('', 'a'), null);
  assert.equal(xmlTag(null, 'a'), null);
});

test('xmlTag does not match a longer tag name', () => {
  assert.equal(xmlTag('<serviceList><service>s</service></serviceList>', 'service'), 's');
  assert.equal(xmlTag('<serviceType>t</serviceType>', 'service'), null);
});

test('xmlBlocks returns raw blocks in order and skips self-closing tags', () => {
  const xml = '<l><service><t>1</t></service><service/><ns:service x="y"><t>2</t></ns:service></l>';
  assert.deepEqual(xmlBlocks(xml, 'service'), ['<t>1</t>', '<t>2</t>']);
});

test('xmlBlocks stops at the first unclosed block', () => {
  assert.deepEqual(xmlBlocks('<s>1</s><s>2<s>3', 's'), ['1']);
});

test('xmlDecode tolerates an unterminated CDATA and bad code points', () => {
  assert.equal(xmlDecode('a<![CDATA[b'), 'a<![CDATA[b');
  assert.equal(xmlDecode('&#99999999;x'), '&#99999999;x');
  assert.equal(xmlDecode('&#x110000;y'), 'y');
});

function timed(fn) {
  const t = process.hrtime.bigint();
  const out = fn();
  return { out, ms: Number(process.hrtime.bigint() - t) / 1e6 };
}

test('2 MB of hostile input parses in under 200 ms', () => {
  const MB2 = 2 * 1024 * 1024;
  const fill = (unit) => unit.repeat(Math.ceil(MB2 / unit.length));
  const cases = [
    fill('<service>'),
    fill('<service><serviceType>'),
    fill('<a:service x="'),
    fill('</service'),
    '<service>' + fill('</servic'),
    fill('<x><![CDATA[') + '</x>',
    '<' + 'a'.repeat(MB2),
  ];
  for (const input of cases) {
    assert.ok(input.length >= MB2);
    const blocks = timed(() => xmlBlocks(input, 'service'));
    const tag = timed(() => xmlTag(input, 'serviceType'));
    const cdata = timed(() => xmlTag(input, 'x'));
    assert.ok(blocks.ms < 200, `xmlBlocks took ${blocks.ms} ms`);
    assert.ok(tag.ms < 200, `xmlTag took ${tag.ms} ms`);
    assert.ok(cdata.ms < 200, `xmlTag(CDATA) took ${cdata.ms} ms`);
  }
});

test('many valid blocks are found quickly and capped', () => {
  const xml = '<service><t>x</t></service>'.repeat(80000);
  const { out, ms } = timed(() => xmlBlocks(xml, 'service'));
  assert.equal(out.length, 256);
  assert.ok(ms < 200, `took ${ms} ms`);
});

test('isLanHost: RFC 1918 and ULA only', () => {
  for (const h of ['10.1.2.3', '172.16.0.1', '172.31.255.254', '192.168.0.1', 'fd12:3456::1', '[fd00::1]']) assert.equal(isLanHost(h), true, h);
  for (const h of ['169.254.1.1', '172.32.0.1', '8.8.8.8', '127.0.0.1', 'fe80::1', '::1', 'example.com', '']) assert.equal(isLanHost(h), false, h);
});
