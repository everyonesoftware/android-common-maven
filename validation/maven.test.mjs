import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {makePublication, validateManifest} from '../scripts/maven.mjs';

const version = '0.1.9';
const sha = '3'.repeat(40);
test('allows only the exact AAR, metadata, sources and docs for each package', async t => {
    const root = await mkdtemp(join(tmpdir(), 'pages-maven-'));
    t.after(() => rm(root, {recursive: true, force: true}));
    for (const module of ['launcher-icons', 'updates-ui']) {
        const folder = join(root, 'net/everyonesoftware/android', module, version);
        await mkdir(folder, {recursive: true});
        for (const suffix of ['.aar', '.pom', '.module', '-sources.jar', '-javadoc.jar']) {
            await writeFile(join(folder, `${module}-${version}${suffix}`), module + suffix);
        }
        await writeFile(join(folder, 'private.txt'), 'Do not publish');
    }
    const candidate = await makePublication(root, version, sha);
    assert.equal(candidate.size, 11);
    const manifest = JSON.parse(candidate.get('maven-manifest.json'));
    assert.equal(manifest.sourceSha, sha);
    assert.equal(validateManifest(manifest, version).length, 10);
    manifest.files['private.txt'] = '0'.repeat(64);
    assert.throws(() => validateManifest(manifest, version), /Invalid Maven file inventory/);
    assert.throws(() => validateManifest({...manifest, version: '../private'}, '../private'), /Invalid Android Common/);
    await assert.rejects(makePublication(root, '0.1.10', sha), /ENOENT/);
});
