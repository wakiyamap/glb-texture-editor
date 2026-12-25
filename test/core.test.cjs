const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const core = html.split('<script id="glb-core">')[1].split('</script>')[0];
const GLB = new Function(core + ';return GLB')();

function fixture(update = () => {}) {
  const bin = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  const doc = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      [0, 4],
      [4, 7],
      [12, 4],
      [16, 6],
      [24, 8],
    ].map(([byteOffset, byteLength]) => ({ buffer: 0, byteOffset, byteLength })),
    images: [
      { name: '海', mimeType: 'image/png', bufferView: 3 },
      { mimeType: 'image/jpeg', bufferView: 1 },
    ],
    textures: [{ source: 1 }],
    materials: [{ normalTexture: { index: 0 } }],
    extras: { tags: ['a', 'b'] },
  };
  update(doc);
  return GLB.parse(GLB.pack(doc, bin));
}
const image = (n) => ({ type: 'image/png', bytes: new Uint8Array(n).fill(128) });
const rewrite = (m, changes) => GLB.parse(GLB.rewrite(m, new Map(changes)));
function bytesAt(m, i) {
  const v = m.doc.bufferViews[i];
  return m.bin.slice(v.byteOffset, v.byteOffset + v.byteLength);
}

test('no-op preserves the original file exactly', () => {
  const m = fixture();
  assert.strictEqual(GLB.rewrite(m, new Map()), m.bytes);
  assert.deepEqual(GLB.extract(m, 0).bytes, bytesAt(m, 3));
});
test('growing and shrinking in reverse offset order preserve other data and alignment', () => {
  const m = fixture();
  for (let a = 1; a <= 16; a++)
    for (let b = 1; b <= 16; b++) {
      const next = rewrite(m, [
        [0, image(a)],
        [1, image(b)],
      ]);
      assert.deepEqual(GLB.extract(next, 0), image(a));
      assert.deepEqual(GLB.extract(next, 1), image(b));
      for (const i of [0, 2, 4]) {
        assert.deepEqual(bytesAt(next, i), bytesAt(m, i));
        assert.equal(next.doc.bufferViews[i].byteOffset % 4, 0);
      }
      for (const key of ['materials', 'textures', 'extras']) assert.deepEqual(next.doc[key], m.doc[key]);
      assert.equal(next.doc.images[0].name, '海');
    }
  assert.equal(m.doc.images[1].mimeType, 'image/jpeg');
});
test('shared view is retained for the unchanged image', () => {
  const m = fixture((d) => d.images.push({ ...d.images[0] }));
  const next = rewrite(m, [[0, image(13)]]);
  assert.deepEqual(GLB.extract(next, 2), GLB.extract(m, 2));
  assert.deepEqual(GLB.extract(next, 0), image(13));
});
test('overlapping view retains its bytes', () => {
  const m = fixture((d) => d.bufferViews.push({ buffer: 0, byteOffset: 4, byteLength: 3 }));
  const next = rewrite(m, [[1, image(10)]]);
  assert.deepEqual(bytesAt(next, 5), bytesAt(m, 5));
  assert.deepEqual(GLB.extract(next, 1), image(10));
});
test('relocate compressed buffer offsets', () => {
  const m = fixture(
    (d) =>
      (d.bufferViews[2].extensions = {
        EXT_meshopt_compression: { buffer: 0, byteOffset: 24, byteLength: 8 },
      }),
  );
  const next = rewrite(m, [[1, image(23)]]);
  assert.equal(next.doc.bufferViews[2].extensions.EXT_meshopt_compression.byteOffset, 40);
});
test('base64 image, no BIN, and external references', () => {
  const m = GLB.parse(
    GLB.pack(
      { asset: { version: '2.0' }, images: [{ uri: 'data:image/png;base64,AQID' }, { uri: 'texture.jpg' }] },
      new Uint8Array(),
    ),
  );
  assert.deepEqual([...GLB.extract(m, 0).bytes], [1, 2, 3]);
  assert.equal(GLB.extract(m, 1), null);
  const next = rewrite(m, [[0, image(50001)]]);
  assert.deepEqual(GLB.extract(next, 0), image(50001));
  assert.equal(next.doc.images[1].uri, 'texture.jpg');
});
test('bad header, truncated data and out-of-bounds views fail closed', () => {
  const { bytes } = fixture();
  for (const offset of [0, 4, 8, 12, 16]) {
    const bad = bytes.slice();
    bad[offset] ^= 1;
    assert.throws(() => GLB.parse(bad));
  }
  assert.throws(() => GLB.parse(bytes.slice(0, -1)));
  assert.throws(() => fixture((d) => (d.bufferViews[0].byteLength = 99)));
});
