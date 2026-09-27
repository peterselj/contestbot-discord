const test = require('node:test');
const assert = require('node:assert/strict');

const { computeCanonicalDigest } = require('../gallery-upload-safety');

test('canonical digest matches the benign Unity RGBA fixture', () => {
    const topToBottomRgba = Buffer.from([
        255, 0, 0, 255,
        0, 255, 0, 255,
        0, 0, 255, 255,
        255, 255, 255, 0
    ]);

    assert.equal(
        computeCanonicalDigest(2, 2, topToBottomRgba),
        '299bcb67d704185ad5e0f379079fde1e95a86d0d395d2d38d635cff73dba21f0'
    );
});

test('canonical digest rejects a mismatched pixel payload', () => {
    assert.throws(
        () => computeCanonicalDigest(2, 2, Buffer.alloc(4)),
        /RGBA byte count/
    );
});
