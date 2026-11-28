import assert from 'node:assert/strict';
import test from 'node:test';
import { svgFallback, svgProgram, SvgError } from '../dist/svg.js';

function treeOf(program) {
  return JSON.parse(program.split('const SVG = ', 2)[1].split(';\n', 1)[0]);
}

function tags(node) {
  return Array.isArray(node) ? [node[0], ...node[2].flatMap((child) => tags(child))] : [];
}

const MARKUP = '<svg viewBox="0 0 20 10" xmlns="http://www.w3.org/2000/svg" onload="steal()" class="x">'
  + '<title>Two dots &amp; a bar</title><defs><symbol id="dot" viewBox="0 0 2 2"><circle cx="1" cy="1" r="1"/>'
  + '</symbol></defs><use xlink:href="#dot" x="1" y="1" width="4" height="4"/><rect id="bar" width="2" height="1"/>'
  + '<use href="#bar" x="5" fill="red"/><text x="1" y="9">{x} &lt;b&gt;</text></svg>';

test('an svg is drawn by a generated program with use and symbol expanded', () => {
  const [program, fallback] = svgProgram(MARKUP);
  assert.equal(fallback, 'Two dots & a bar');
  const tree = treeOf(program);
  assert.ok(!tags(tree).includes('use') && !tags(tree).includes('symbol'));
  assert.equal(tree[1]['aria-label'], 'Two dots & a bar');
  assert.equal(tree[1].role, 'img');
  assert.ok(!('onload' in tree[1]) && !('class' in tree[1]));
  assert.deepEqual(tree[1].style, { 'max-width': '100%', height: 'auto' });
  assert.deepEqual(tree[2].find((child) => Array.isArray(child) && child[0] === 'svg'),
    ['svg', { x: '1', y: '1', width: '4', height: '4', viewBox: '0 0 2 2' }, [['circle', { cx: '1', cy: '1', r: '1' }, []]]]);
  assert.deepEqual(tree[2].find((child) => Array.isArray(child) && child[0] === 'g'),
    ['g', { fill: 'red', transform: 'translate(5 0)' }, [['rect', { width: '2', height: '1' }, []]]]);
  assert.deepEqual(tree[2].find((child) => Array.isArray(child) && child[0] === 'text'),
    ['text', { x: '1', y: '9' }, ['{x} <b>']]);
  // Markup only ever reaches the program as a JSON literal.
  assert.ok(!program.includes('steal'));
  assert.equal(program.split('React.createElement').length - 1, 1);
});

function rejection(markup) {
  try {
    svgProgram(markup);
  } catch (error) {
    assert.ok(error instanceof SvgError);
    return error.code;
  }
  return null;
}

test('markup that cannot be drawn is refused with its code', () => {
  assert.equal(rejection('<svg viewBox="0 0 2 2"><rect></svg>'), 'script_invalid');
  assert.equal(rejection('<svg aria-label="A red square"><!DOCTYPE x><rect/></svg>'), 'script_invalid');
  assert.equal(rejection('<svg>' + '<g><rect/></g>'.repeat(2100) + '</svg>'), 'script_limit');
  assert.equal(rejection('<svg viewBox={box}><rect/></svg>'), 'script_invalid');
  assert.equal(rejection('<g/>'), 'script_invalid');
  assert.equal(rejection('<svg/><svg/>'), 'script_invalid');
  assert.equal(rejection('text<svg/>'), 'script_invalid');
  assert.equal(rejection('<svg a="1" a="2"/>'), 'script_invalid');
  assert.equal(rejection('<svg>&nbsp;</svg>'), 'script_invalid');
  assert.equal(rejection('<other:svg/>'), 'script_invalid');
});

test('a use that reaches itself draws nothing and is not an error', () => {
  const [program, fallback] = svgProgram('<svg><title>Loop</title><g id="a"><use href="#a"/></g></svg>');
  assert.equal(fallback, 'Loop');
  assert.deepEqual(tags(treeOf(program)).filter((tag) => tag === 'use'), []);
});

test('depth over the limit is script_limit', () => {
  assert.equal(rejection('<svg>' + '<g>'.repeat(70) + '</g>'.repeat(70) + '</svg>'), 'script_limit');
});

test('every declaration is refused, comments and CDATA are not read as markup', () => {
  for (const declaration of ['<!DOCTYPE svg>', '<!ENTITY x "y">', '<?php echo 1 ?>']) {
    assert.equal(rejection(`<svg aria-label="A box">${declaration}<rect/></svg>`), 'script_invalid', declaration);
  }
  const [program] = svgProgram('<svg><!-- <!DOCTYPE x> --><title><![CDATA[<?x?>]]></title></svg>');
  assert.ok(program.includes('\\u003c') === false);
});

test('a quoted attribute or CDATA title is read as XML', () => {
  const [program, fallback] = svgProgram('<svg viewBox="0 0 4 4"><title><![CDATA[Sales & <costs>]]></title><desc>Words</desc><rect/></svg>');
  assert.equal(fallback, 'Sales & <costs>');
  assert.ok(!program.includes('desc'));
  const [, quotedFallback] = svgProgram('<svg><title><![CDATA[Q & A]]></title><g aria-label="1 > 0 /> x"><rect/></g></svg>');
  assert.equal(quotedFallback, 'Q & A');
});

test('non-ASCII text reaches the program escaped like json.dumps ensure_ascii', () => {
  const [program] = svgProgram('<svg><text>café \u{1F600}</text></svg>');
  assert.ok(program.includes('caf\\u00e9 \\ud83d\\ude00'));
});

test('the fallback is the label, else the first title, else Image', () => {
  assert.equal(svgFallback('<svg aria-label=" A  red\nsquare "><title>T</title></svg>'), 'A red square');
  assert.equal(svgFallback('<svg><g><title>Deep <b>title</b></title></g></svg>'), 'Deep title');
  assert.equal(svgFallback('<svg><rect/></svg>'), 'Image');
});

test('markup that does not parse is read loosely', () => {
  assert.equal(svgFallback('<svg aria-label="A red square"><!DOCTYPE x><rect/></svg>'), 'A red square');
  assert.equal(svgFallback('<svg viewBox="0 0 2 2"><rect></svg>'), 'Image');
  assert.equal(svgFallback('<svg><title>Tom &amp; Jerry</title><rect></svg>'), 'Tom & Jerry');
  assert.equal(svgFallback('<svg><!-- <title>no</title> --><title><![CDATA[a & b]]></title><rect></svg>'), 'a & b');
  assert.equal(svgFallback('<svg aria-label="1 > 0 />" ><rect></svg>'), '1 > 0 />');
});
