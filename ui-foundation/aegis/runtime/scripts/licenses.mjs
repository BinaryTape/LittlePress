import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const foundation = path.resolve(root, '../../surface');
const licenseDirectory = path.join(root, 'licenses');
// Start from an empty directory: a licence file left by another checkout of this package
// would otherwise be packed and change the tarball's bytes.
fs.rmSync(licenseDirectory, {recursive:true, force:true});
fs.mkdirSync(licenseDirectory, {recursive:true});
fs.copyFileSync(path.join(foundation, 'LICENSE'), path.join(root, 'LICENSE'));
const quickjsLicense = fs.readFileSync(path.join(root, 'node_modules/@jitl/quickjs-singlefile-browser-release-sync/LICENSE'), 'utf8');
fs.writeFileSync(path.join(licenseDirectory, 'quickjs-MIT.txt'), quickjsLicense);
const notice = `LittlePress optional program runtime\nCopyright 2026 The LittlePress Authors\n\nLicensed under the Apache License, Version 2.0.\nIts fixed runtime bundles quickjs-emscripten 0.32.0 and QuickJS through\n@jitl/quickjs-singlefile-browser-release-sync 0.32.0.\nTheir MIT notices are reproduced below.\nThe separately installed Foundation contracts retain their own notices.\n\n${quickjsLicense}`;
// Each registered runtime has its own NOTICE; the package NOTICE below covers both runtimes.
const preactLicense = fs.readFileSync(path.join(root, 'node_modules/preact/LICENSE'), 'utf8');
fs.writeFileSync(path.join(licenseDirectory, 'preact-MIT.txt'), preactLicense);
const threeLicense = fs.readFileSync(path.join(root, 'node_modules/three/LICENSE'), 'utf8');
fs.writeFileSync(path.join(licenseDirectory, 'three-MIT.txt'), threeLicense);
const uiNotice = `LittlePress optional program runtime (aegis-quickjs-ui)\nCopyright 2026 The LittlePress Authors\n\nLicensed under the Apache License, Version 2.0.\nIts fixed code bundles quickjs-emscripten 0.32.0 and QuickJS through\n@jitl/quickjs-singlefile-browser-release-sync 0.32.0, and Preact 11.2.0.\nIts on-demand scene modules (scene3d.js and three-stage.js) bundle three.js 0.187.0.\nTheir MIT notices are reproduced below.\n\n${quickjsLicense}\n${preactLicense}\n${threeLicense}`;
fs.writeFileSync(path.join(root, 'NOTICE'), `${notice}\nThe aegis-quickjs-ui runtime in this package also bundles Preact 11.2.0 and,\nin its on-demand scene module, three.js 0.187.0. Their MIT notices are\nreproduced below. This package also keeps the licence texts in\nlicenses/quickjs-MIT.txt, licenses/preact-MIT.txt and licenses/three-MIT.txt.\n\n${preactLicense}\n${threeLicense}`);
export { notice, uiNotice };
