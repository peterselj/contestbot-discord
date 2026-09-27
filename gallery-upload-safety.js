const { createHash } = require('node:crypto');

const CANONICALIZATION_VERSION = 1;
const DIGEST_MAGIC = Buffer.from('DoodleBoardGalleryPixels\0', 'ascii');

function computeCanonicalDigest(width, height, topToBottomRgba) {
    if (!Number.isSafeInteger(width) || width <= 0) {
        throw new TypeError('width must be a positive integer');
    }
    if (!Number.isSafeInteger(height) || height <= 0) {
        throw new TypeError('height must be a positive integer');
    }

    const pixels = Buffer.from(topToBottomRgba);
    if (pixels.length !== width * height * 4) {
        throw new RangeError('RGBA byte count does not match the supplied dimensions');
    }

    const header = Buffer.alloc(DIGEST_MAGIC.length + 12);
    DIGEST_MAGIC.copy(header);
    header.writeUInt32BE(CANONICALIZATION_VERSION, DIGEST_MAGIC.length);
    header.writeUInt32BE(width, DIGEST_MAGIC.length + 4);
    header.writeUInt32BE(height, DIGEST_MAGIC.length + 8);

    return createHash('sha256')
        .update(header)
        .update(pixels)
        .digest('hex');
}

module.exports = {
    CANONICALIZATION_VERSION,
    computeCanonicalDigest
};
