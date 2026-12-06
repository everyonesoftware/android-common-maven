import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {makePublication, validateManifest} from '../scripts/maven.mjs';

const version = '0.1.9';
const sha = '3'.repeat(40);
const suffixes = ['.aar', '.pom', '.module', '-sources.jar', '-javadoc.jar'];
const group = 'net/everyonesoftware/android';
const requiredModules = ['launcher-icons', 'updates-ui'];
async function candidateRoot(t, modules = requiredModules) {
    const root = await mkdtemp(join(process.env.RUNNER_TEMP || tmpdir(), 'pages-maven-'));
    t.after(() => rm(root, {recursive: true, force: true}));
    for (const module of modules) {
        const folder = join(root, group, module, version);
        await mkdir(folder, {recursive: true});
        for (const suffix of suffixes) {
            await writeFile(join(folder, `${module}-${version}${suffix}`), module + suffix);
        }
        await writeFile(join(folder, 'private.txt'), 'Do not publish');
    }
    return root;
}
test('allows only the exact AAR, metadata, sources and docs for each package', async t => {
    const root = await candidateRoot(t);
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

test('includes all five apk-transfer files in the release payload and manifest', async t => {
    const root = await candidateRoot(t, [...requiredModules, 'apk-transfer']);
    const candidate = await makePublication(root, version, sha);
    const manifest = JSON.parse(candidate.get('maven-manifest.json'));
    assert.equal(candidate.size, 16);
    for (const suffix of suffixes) {
        const name = `apk-transfer-${version}${suffix}`;
        assert.equal(candidate.get(name).toString(), `apk-transfer${suffix}`);
        assert.match(manifest.files[name], /^[a-f0-9]{64}$/);
    }
});

test('rejects an incomplete apk-transfer coordinate rather than publishing two modules', async t => {
    const root = await candidateRoot(t, [...requiredModules, 'apk-transfer']);
    const file = join(root, group, 'apk-transfer', version, `apk-transfer-${version}-javadoc.jar`);
    await rm(file);
    await assert.rejects(makePublication(root, version, sha), /ENOENT.*apk-transfer/);
    await writeFile(file, '');
    await assert.rejects(makePublication(root, version, sha), /Empty Maven candidate file: apk-transfer/);
});
