import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {lstat, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {publishToRelease, stageSite, validateManifest, verifySite} from '../scripts/maven.mjs';
import {metadata, transferAt} from './fixtures.mjs';

const repo = 'repos/everyonesoftware/android-common-maven';
const sourceSha = '3'.repeat(40);
const manifestName = 'maven-manifest.json';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const legacy = ['updates-ui'];
const base = ['launcher-icons', ...legacy];
const current = [...base, 'apk-transfer'];
const versions = ['0.1.4', '0.1.14', '0.1.15'];
const json = value => Buffer.from(JSON.stringify(value));

function releaseFixture(version, modules, transfer = modules.includes('apk-transfer') ? transferAt(version) : {}) {
    const files = new Map(modules.flatMap(module => {
        const descriptors = metadata(module, version, module === 'updates-ui' ? transfer : {});
        return ['.aar', '.pom', '.module', '-sources.jar', '-javadoc.jar'].map(suffix => {
            const name = `${module}-${version}${suffix}`;
            return [name, Buffer.from(descriptors[suffix] ?? name)];
        });
    }));
    const manifest = {schema: 1, version, sourceSha, files: Object.fromEntries([...files].map(([name, bytes]) => [name, hash(bytes)]))};
    return {version, files, manifest};
}

function mockGitHub(t, fixtures) {
    let id = 100;
    const bytesById = new Map();
    const releases = fixtures.map(({version, files, manifest}) => ({
        id: ++id, tag_name: `maven-v${version}`, draft: false, prerelease: false,
        assets: [...files, [manifestName, json(manifest)]].map(([name, bytes]) => {
            bytesById.set(++id, bytes);
            return {id, name, digest: `sha256:${hash(bytes)}`, size: bytes.length, state: 'uploaded'};
        }),
    }));
    t.mock.method(childProcess, 'execFileSync', (command, args) => {
        assert.equal(command, 'gh');
        assert.equal(args[0], 'api');
        if (args[1] === '--paginate') {
            assert.equal(args[2], '--slurp');
            if (args[3] === `${repo}/releases?per_page=100`) return json([releases]);
            const release = releases.find(release => args[3] === `${repo}/releases/${release.id}/assets?per_page=100`);
            if (release) return json([release.assets]);
        }
        const asset = [...bytesById].find(([id]) => args[1] === `${repo}/releases/assets/${id}`);
        if (asset) {
            assert.deepEqual(args.slice(2), ['-H', 'Accept: application/octet-stream']);
            return asset[1];
        }
        assert.fail(`Unexpected GitHub request: ${args.join(' ')}`);
    });
    syncBuiltinESMExports();
    t.after(() => {
        t.mock.restoreAll();
        syncBuiltinESMExports();
    });
}

async function scratch(t) {
    const root = await mkdtemp(join(process.env.RUNNER_TEMP || tmpdir(), 'maven-pages-'));
    t.after(() => rm(root, {recursive: true, force: true}));
    return root;
}

test('stages and verifies exact Maven paths for mixed legacy, base, and current releases', async t => {
    const fixtures = [legacy, base, current].map((modules, i) => releaseFixture(versions[i], modules));
    mockGitHub(t, fixtures);
    const root = await scratch(t);
    const site = join(root, 'site');
    await stageSite(site);
    const inventory = fixtures.map(({manifest: {version, sourceSha, files}}) => ({version, sourceSha, files}));
    assert.deepEqual(JSON.parse(await readFile(join(site, 'versions.json'))), inventory);
    assert.match(await readFile(join(site, 'index.html'), 'utf8'), /href="versions\.json"/);

    const expected = new Map();
    for (const {version, files} of fixtures) {
        for (const [name, bytes] of files) {
            const module = name.slice(0, name.indexOf(`-${version}`));
            const path = `maven2/net/everyonesoftware/android/${module}/${version}/${name}`;
            assert.deepEqual(await readFile(join(site, path)), bytes);
            expected.set(`/android-common-maven/${path}`, bytes);
        }
    }
    const requested = [];
    const server = createServer((req, res) => {
        requested.push(req.url);
        const bytes = expected.has(req.url) && readFileSync(join(site, req.url.slice('/android-common-maven/'.length)));
        res.writeHead(bytes ? 200 : 404).end(bytes || undefined);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const cwd = process.cwd();
    try {
        process.chdir(root);
        await verifySite(`http://127.0.0.1:${server.address().port}/android-common-maven`);
        assert.deepEqual(requested.toSorted(), [...expected.keys()].toSorted());
    } finally {
        process.chdir(cwd);
        await new Promise(resolve => server.close(resolve));
    }
});

test('rejects partial and unsupported coordinate sets regardless of file count', () => {
    const version = '0.1.15';
    const name = `apk-transfer-${version}.aar`;
    const added = releaseFixture(version, current).manifest.files[name];
    const partial = releaseFixture(version, base).manifest;
    partial.files[name] = added;
    const substitution = releaseFixture(version, base).manifest;
    delete substitution.files[`launcher-icons-${version}.aar`];
    substitution.files[name] = added;
    const badDigest = releaseFixture(version, current).manifest;
    badDigest.files[name] = 'invalid';
    for (const manifest of [partial, substitution, releaseFixture(version, ['updates-ui', 'apk-transfer']).manifest,
        releaseFixture(version, ['launcher-icons']).manifest, badDigest]) {
        assert.throws(() => validateManifest(manifest, version), /Invalid Maven file inventory/);
    }
});

test('rejects release assets not listed in a valid two-coordinate manifest', async t => {
    const fixture = releaseFixture('0.1.14', base);
    fixture.files.set('apk-transfer-0.1.14.aar', Buffer.from('undeclared'));
    mockGitHub(t, [fixture]);
    await assert.rejects(stageSite(await scratch(t)), /Incomplete release 0\.1\.14/);
});

test('rejects a missing third-coordinate asset even if an extra asset keeps the count unchanged', async t => {
    const fixture = releaseFixture('0.1.15', current);
    fixture.files.delete('apk-transfer-0.1.15.aar');
    fixture.files.set('extra.aar', Buffer.from('unexpected'));
    mockGitHub(t, [fixture]);
    await assert.rejects(stageSite(await scratch(t)), /Maven manifest mismatch: apk-transfer-0\.1\.15\.aar/);
});

test('never expands an already published two-coordinate release', async t => {
    const version = '0.1.14';
    mockGitHub(t, [releaseFixture(version, base)]);
    const root = await scratch(t);
    for (const [name, bytes] of releaseFixture(version, current).files) {
        const module = name.slice(0, name.indexOf(`-${version}`));
        const dir = join(root, 'net/everyonesoftware/android', module, version);
        await mkdir(dir, {recursive: true});
        await writeFile(join(dir, name), bytes);
    }
    // The mock accepts only read calls. Changing published metadata is a conflict, not an upload.
    await assert.rejects(publishToRelease(root, version, sourceSha), /Conflicting existing asset: updates-ui-0\.1\.14\.pom/);
});

test('rejects a truncated release before writing any Pages files', async t => {
    const version = '0.1.15';
    mockGitHub(t, [releaseFixture('0.1.14', base), releaseFixture(version, base, transferAt(version))]);
    const site = join(await scratch(t), 'site');
    await assert.rejects(stageSite(site), /Missing.*apk-transfer/);
    await assert.rejects(lstat(site), /ENOENT/);
});

test('rejects a truncated candidate before making any GitHub API calls', async t => {
    const version = '0.1.15';
    const {files} = releaseFixture(version, base, transferAt(version));
    const mock = t.mock.method(childProcess, 'execFileSync', () => assert.fail('GitHub must not be called'));
    syncBuiltinESMExports();
    t.after(() => {
        t.mock.restoreAll();
        syncBuiltinESMExports();
    });
    const root = await scratch(t);
    for (const [name, bytes] of files) {
        const module = name.slice(0, name.indexOf(`-${version}`));
        const dir = join(root, 'net/everyonesoftware/android', module, version);
        await mkdir(dir, {recursive: true});
        await writeFile(join(dir, name), bytes);
    }
    await assert.rejects(publishToRelease(root, version, sourceSha), /Missing.*apk-transfer/);
    assert.equal(mock.mock.callCount(), 0);
});

test('rejects an empty transfer asset even if its manifest and GitHub digests match', async t => {
    const fixture = releaseFixture('0.1.15', current);
    const name = 'apk-transfer-0.1.15.aar';
    fixture.files.set(name, Buffer.alloc(0));
    fixture.manifest.files[name] = hash(fixture.files.get(name));
    mockGitHub(t, [fixture]);
    await assert.rejects(stageSite(await scratch(t)), /Empty.*apk-transfer-0\.1\.15\.aar/);
});
