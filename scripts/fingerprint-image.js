const fs = require('node:fs/promises');
const path = require('node:path');
const { fingerprintImageQueued } = require('../image-fingerprint');

async function main(files) {
    if (!files.length) {
        throw new Error('Usage: npm run fingerprint-image -- <image-file> [more-image-files]');
    }

    for (const file of files) {
        const buffer = await fs.readFile(file);
        const result = await fingerprintImageQueued(buffer);
        console.log(JSON.stringify({
            file: path.resolve(file),
            fingerprintVersion: result.fingerprintVersion,
            sha256: result.sha256,
            width: result.width,
            height: result.height,
            inputBytes: result.inputBytes,
            format: result.format
        }, null, 2));
    }
}

main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
