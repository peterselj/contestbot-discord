const crypto = require('node:crypto');
const sharp = require('sharp');

const FINGERPRINT_VERSION = 'pixel-sha256:v1';
const DEFAULT_MAX_INPUT_BYTES = 25 * 1024 * 1024;
const DEFAULT_MAX_PIXELS = 12_000_000;

// ContestBot runs on a small instance. Keep libvips predictable and let the
// application queue below enforce one active decode at a time.
sharp.cache({ memory: 16, files: 0, items: 20 });
sharp.concurrency(1);

function fingerprintError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function orientedDimensions(metadata) {
    const swapsAxes = [5, 6, 7, 8].includes(metadata.orientation);
    return swapsAxes
        ? { width: metadata.height, height: metadata.width }
        : { width: metadata.width, height: metadata.height };
}

async function fingerprintImage(buffer, options = {}) {
    const maxInputBytes = options.maxInputBytes ?? DEFAULT_MAX_INPUT_BYTES;
    const maxPixels = options.maxPixels ?? DEFAULT_MAX_PIXELS;

    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw fingerprintError('INVALID_IMAGE_BUFFER', 'Image input must be a non-empty Buffer.');
    }
    if (buffer.length > maxInputBytes) {
        throw fingerprintError(
            'IMAGE_INPUT_TOO_LARGE',
            `Image input is ${buffer.length} bytes; limit is ${maxInputBytes}.`
        );
    }

    const constructorOptions = {
        limitInputPixels: maxPixels,
        sequentialRead: true,
        animated: false,
        failOn: 'warning'
    };
    const metadata = await sharp(buffer, constructorOptions).metadata();
    if (!metadata.width || !metadata.height) {
        throw fingerprintError('IMAGE_DIMENSIONS_MISSING', 'Image dimensions are unavailable.');
    }
    if ((metadata.pages ?? 1) > 1) {
        throw fingerprintError('ANIMATED_IMAGE_UNSUPPORTED', 'Animated or multi-page images are not supported.');
    }

    const { width, height } = orientedDimensions(metadata);
    if (width * height > maxPixels) {
        throw fingerprintError(
            'IMAGE_PIXELS_TOO_LARGE',
            `Image has ${width * height} pixels; limit is ${maxPixels}.`
        );
    }

    const hash = crypto.createHash('sha256');
    hash.update(`${FINGERPRINT_VERSION}\0${width}\0${height}\0rgba\0`, 'utf8');

    const canonicalPixels = sharp(buffer, constructorOptions)
        .autoOrient()
        .toColourspace('srgb')
        .ensureAlpha()
        .raw();

    for await (const chunk of canonicalPixels) {
        hash.update(chunk);
    }

    const sha256 = hash.digest('hex');
    return {
        fingerprint: `${FINGERPRINT_VERSION}:${sha256}`,
        fingerprintVersion: FINGERPRINT_VERSION,
        sha256,
        width,
        height,
        pixels: width * height,
        inputBytes: buffer.length,
        format: metadata.format
    };
}

let fingerprintQueue = Promise.resolve();

function fingerprintImageQueued(buffer, options) {
    const result = fingerprintQueue.then(() => fingerprintImage(buffer, options));
    fingerprintQueue = result.catch(() => undefined);
    return result;
}

module.exports = {
    DEFAULT_MAX_INPUT_BYTES,
    DEFAULT_MAX_PIXELS,
    FINGERPRINT_VERSION,
    fingerprintImage,
    fingerprintImageQueued,
    orientedDimensions
};
