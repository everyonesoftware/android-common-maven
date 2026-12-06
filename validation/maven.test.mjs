import assert from 'node:assert/strict';
import {cp, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {makePublication, validateManifest} from '../scripts/maven.mjs';
import {metadata, transferAt} from './fixtures.mjs';

const version = '0.1.9';
const sha = '3'.repeat(40);
const suffixes = ['.aar', '.pom', '.module', '-sources.jar', '-javadoc.jar'];
const group = 'net/everyonesoftware/android';
const requiredModules = ['launcher-icons', 'updates-ui'];
async function candidateRoot(t, modules = requiredModules, transfer = modules.includes('apk-transfer') ? transferAt(version) : {}) {
    const root = await mkdtemp(join(process.env.RUNNER_TEMP || tmpdir(), 'pages-maven-'));
    t.after(() => rm(root, {recursive: true, force: true}));
    for (const module of modules) {
        const folder = join(root, group, module, version);
        await mkdir(folder, {recursive: true});
        const descriptors = metadata(module, version, module === 'updates-ui' ? transfer : {});
        for (const suffix of suffixes) {
            await writeFile(join(folder, `${module}-${version}${suffix}`), descriptors[suffix] ?? module + suffix);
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
        assert.equal(candidate.get(name).toString(), metadata('apk-transfer', version)[suffix] ?? `apk-transfer${suffix}`);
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

test('rejects a missing apk-transfer tree when both metadata formats require it', async t => {
    const root = await candidateRoot(t, requiredModules, transferAt(version));
    await assert.rejects(makePublication(root, version, sha), /Missing.*apk-transfer.*0\.1\.9/);
});

for (const [label, transfer] of [
    ['POM only', {pom: {version}}],
    ['Gradle only', {gradle: {version}}],
    ['wrong POM pin', {pom: {version: '0.1.8'}, gradle: {version}}],
    ['wrong Gradle pin', {pom: {version}, gradle: {version: '0.1.8'}}],
    ['matching wrong pins', transferAt('0.1.8')],
    ['wrong group', {pom: {version}, gradle: {version, group: 'other.group'}}],
    ['non-runtime Maven scope', {pom: {version, scope: 'test'}, gradle: {version}}],
    ['unreferenced transfer coordinate', {}],
]) {
    test(`rejects inconsistent transfer publication: ${label}`, async t => {
        const root = await candidateRoot(t, [...requiredModules, 'apk-transfer'], transfer);
        await assert.rejects(makePublication(root, version, sha), /updates-ui.*apk-transfer/);
    });
}

for (const suffix of ['.pom', '.module']) {
    test(`rejects wrong apk-transfer identity inside ${suffix}`, async t => {
        const root = await candidateRoot(t, [...requiredModules, 'apk-transfer']);
        await writeFile(join(root, group, 'apk-transfer', version, `apk-transfer-${version}${suffix}`),
            metadata('apk-transfer', '0.1.8')[suffix]);
        await assert.rejects(makePublication(root, version, sha), /Invalid.*apk-transfer/);
    });
}

const builtCandidate = process.env.MAVEN_TEST_CANDIDATE;
test('accepts the real producer candidate but rejects its truncated copy', {skip: !builtCandidate}, async t => {
    const actual = process.env.MAVEN_TEST_VERSION;
    const payload = await makePublication(builtCandidate, actual, sha);
    assert.equal(payload.size, 16);
    const root = await mkdtemp(join(process.env.RUNNER_TEMP || tmpdir(), 'real-maven-'));
    t.after(() => rm(root, {recursive: true, force: true}));
    for (const module of requiredModules) {
        await cp(join(builtCandidate, group, module, actual), join(root, group, module, actual), {recursive: true});
    }
    await assert.rejects(makePublication(root, actual, sha), /Missing.*apk-transfer/);
});
