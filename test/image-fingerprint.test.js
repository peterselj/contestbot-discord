const assert = require('node:assert/strict');
const test = require('node:test');
const sharp = require('sharp');

const {
    FINGERPRINT_VERSION,
    fingerprintImage
} = require('../image-fingerprint');

test('differently encoded PNGs with identical decoded pixels have the same fingerprint', async () => {
    const raw = Buffer.from([
        255, 0, 0,
        0, 255, 0,
        0, 0, 255,
        255, 255, 255
    ]);
    const first = await sharp(raw, { raw: { width: 2, height: 2, channels: 3 } })
        .png({ compressionLevel: 0 })
        .toBuffer();
    const second = await sharp(raw, { raw: { width: 2, height: 2, channels: 3 } })
        .png({ compressionLevel: 9, adaptiveFiltering: true })
        .toBuffer();

    assert.notDeepEqual(first, second);
    assert.equal((await fingerprintImage(first)).fingerprint, (await fingerprintImage(second)).fingerprint);
});

test('one changed decoded pixel changes the fingerprint', async () => {
    const first = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#ffffff' } })
        .png()
        .toBuffer();
    const secondRaw = Buffer.from([
        254, 255, 255, 255, 255, 255,
        255, 255, 255, 255, 255, 255
    ]);
    const second = await sharp(secondRaw, { raw: { width: 2, height: 2, channels: 3 } })
        .png()
        .toBuffer();

    assert.notEqual((await fingerprintImage(first)).fingerprint, (await fingerprintImage(second)).fingerprint);
});

test('fingerprinting rejects input and pixel limits without returning a hash', async () => {
    const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#ffffff' } })
        .png()
        .toBuffer();

    await assert.rejects(
        fingerprintImage(image, { maxInputBytes: image.length - 1 }),
        error => error.code === 'IMAGE_INPUT_TOO_LARGE'
    );
    await assert.rejects(
        fingerprintImage(image, { maxPixels: 3 }),
        /pixel/i
    );
});

test('fingerprint result is explicitly versioned', async () => {
    const image = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#000000' } })
        .png()
        .toBuffer();
    const result = await fingerprintImage(image);

    assert.equal(result.fingerprintVersion, FINGERPRINT_VERSION);
    assert.match(result.fingerprint, /^pixel-sha256:v1:[a-f0-9]{64}$/);
    assert.equal(result.width, 1);
    assert.equal(result.height, 1);
});
