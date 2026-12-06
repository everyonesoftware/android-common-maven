import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {lstat, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {validateRuntimePayload} from './runtime-metadata.mjs';

const repo = 'everyonesoftware/android-common-maven';
const group = 'net/everyonesoftware/android';
const baseModules = ['launcher-icons', 'updates-ui'];
const transferModule = 'apk-transfer';
const currentModules = [...baseModules, transferModule];
const readableInventories = [['updates-ui'], baseModules, currentModules];
const extensions = ['.aar', '.pom', '.module', '-sources.jar', '-javadoc.jar'];
const versionPattern = /^0\.1\.[1-9]\d*$/;
const shaPattern = /^[a-f0-9]{40}$/;
const hash = data => createHash('sha256').update(data).digest('hex');
const manifestName = 'maven-manifest.json';
const coordinatePath = (module, version) => `${group}/${module}/${version}`;
const filesFor = (version, modules) => modules.flatMap(module => extensions.map(extension => ({
    name: `${module}-${version}${extension}`, key: `${coordinatePath(module, version)}/${module}-${version}${extension}`,
})));

export function validateManifest(manifest, version) {
    if (!versionPattern.test(version) || manifest?.schema !== 1 || manifest.version !== version || !shaPattern.test(manifest.sourceSha)) {
        throw new Error('Invalid Android Common Maven manifest.');
    }
    const entries = Object.entries(manifest.files ?? {});
    const inventory = new Map(entries);
    for (const modules of readableInventories) {
        const files = filesFor(version, modules);
        if (inventory.size === files.length && files.every(({name}) => {
            const digest = inventory.get(name);
            return typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest);
        })) return files;
    }
    throw new Error(`Invalid Maven file inventory for ${version}.`);
}

export async function makePublication(root, version, sourceSha) {
    if (!versionPattern.test(version) || !shaPattern.test(sourceSha)) throw new Error('Invalid release version or source SHA.');
    const transfer = await lstat(join(root, coordinatePath(transferModule, version))).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
    });
    if (transfer && !transfer.isDirectory()) throw new Error(`Invalid Maven candidate directory: ${transferModule}`);
    const modules = transfer ? currentModules : baseModules;
    const payload = new Map(await Promise.all(filesFor(version, modules).map(async ({name, key}) => {
        const bytes = await readFile(join(root, key));
        if (!bytes.length) throw new Error(`Empty Maven candidate file: ${name}`);
        return [name, bytes];
    })));
    validateRuntimePayload(payload, version);
    const manifest = {schema: 1, version, sourceSha, files: Object.fromEntries([...payload].map(([name, bytes]) => [name, hash(bytes)]))};
    return payload.set(manifestName, Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
}

const rawApi = (...args) => execFileSync('gh', ['api', ...args], {timeout: 60000, windowsHide: true, maxBuffer: 64 * 1024 * 1024});
const api = (...args) => JSON.parse(rawApi(...args));
const list = path => api('--paginate', '--slurp', `${path}${path.includes('?') ? '&' : '?'}per_page=100`).flat();
const releases = () => list(`repos/${repo}/releases`);
const assetsFor = id => list(`repos/${repo}/releases/${id}/assets`);
async function assetBytes(asset) {
    const bytes = rawApi(`repos/${repo}/releases/assets/${asset.id}`, '-H', 'Accept: application/octet-stream');
    if (asset.digest !== `sha256:${hash(bytes)}`) throw new Error(`GitHub asset digest mismatch for ${asset.name}.`);
    return bytes;
}
function assetIndex(assets) {
    const index = new Map();
    for (const asset of assets) {
        if (index.has(asset.name) || !Number.isSafeInteger(asset.id) || asset.state !== 'uploaded') throw new Error(`Invalid GitHub release asset ${asset.name}.`);
        index.set(asset.name, asset);
    }
    return index;
}
export async function publishToRelease(root, version, sourceSha) {
    const payload = await makePublication(root, version, sourceSha);
    const tag = `maven-v${version}`;
    const matching = releases().filter(release => release.tag_name === tag);
    if (matching.length > 1) throw new Error(`Ambiguous GitHub release ${tag}.`);
    const release = matching[0] ?? api(`repos/${repo}/releases`, '-X', 'POST', '-f', `tag_name=${tag}`,
        '-f', `name=Android Common ${version}`, '-f', 'target_commitish=main', '-F', 'draft=true', '-F', 'prerelease=false');
    if (release.tag_name !== tag || release.prerelease) throw new Error(`Unexpected release identity for ${tag}.`);
    const existing = assetIndex(assetsFor(release.id));
    for (const [name, asset] of existing) {
        const expected = payload.get(name);
        if (!expected || !(await assetBytes(asset)).equals(expected)) throw new Error(`Conflicting existing asset: ${name}`);
    }
    const scratch = await mkdtemp(join(process.env.RUNNER_TEMP || tmpdir(), 'maven-publish-'));
    try {
        for (const [name, bytes] of payload) {
            if (existing.has(name)) continue;
            if (!release.draft) throw new Error(`Published release is missing ${name}; refusing to change it.`);
            const url = `https://uploads.github.com/repos/${repo}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`;
            const file = join(scratch, name);
            await writeFile(file, bytes, {flag: 'wx'});
            rawApi(url, '-X', 'POST', '-H', 'Content-Type: application/octet-stream', '--input', file);
        }
    } finally {
        await rm(scratch, {recursive: true, force: true});
    }
    const stored = assetIndex(assetsFor(release.id));
    if (stored.size !== payload.size) throw new Error(`Incomplete release asset inventory for ${tag}.`);
    for (const [name, bytes] of payload) {
        if (!stored.has(name) || !(await assetBytes(stored.get(name))).equals(bytes)) throw new Error(`Release readback mismatch: ${name}`);
    }
    if (release.draft) api(`repos/${repo}/releases/${release.id}`, '-X', 'PATCH', '-F', 'draft=false', '-f', 'make_latest=false');
    const result = api(`repos/${repo}/releases/${release.id}`);
    if (result.draft || result.tag_name !== tag) throw new Error(`Release ${tag} is not public.`);
    console.log(result.html_url);
}

export async function stageSite(output) {
    const selected = releases().filter(release => !release.draft && !release.prerelease && /^maven-v0\.1\.[1-9]\d*$/.test(release.tag_name));
    if (!selected.length) throw new Error('No Maven releases to deploy.');
    let size = 0;
    const verified = [];
    for (const release of selected) {
        const version = release.tag_name.slice('maven-v'.length);
        const index = assetIndex(assetsFor(release.id));
        const marker = index.get(manifestName);
        if (!marker) throw new Error(`Incomplete release ${version}.`);
        const manifest = JSON.parse(await assetBytes(marker));
        const list = validateManifest(manifest, version);
        if (index.size !== list.length + 1) throw new Error(`Incomplete release ${version}.`);
        const metadata = new Map();
        for (const {name} of list) {
            const asset = index.get(name);
            if (!asset || asset.digest !== `sha256:${manifest.files[name]}`) throw new Error(`Maven manifest mismatch: ${name}`);
            if (!Number.isSafeInteger(asset.size) || asset.size <= 0) throw new Error(`Empty or invalid Maven release asset: ${name}`);
            size += asset.size;
            if (size > 900 * 1024 * 1024) throw new Error('Maven mirror exceeds its 900 MiB Pages safety budget.');
            if (/\.(pom|module)$/.test(name)) metadata.set(name, await assetBytes(asset));
        }
        validateRuntimePayload(metadata, version);
        verified.push({manifest, list, index, metadata});
    }
    const versions = [];
    for (const {manifest, list, index, metadata} of verified) {
        for (const {name, key} of list) {
            const bytes = metadata.get(name) ?? await assetBytes(index.get(name));
            const file = join(output, 'maven2', key);
            await mkdir(dirname(file), {recursive: true});
            await writeFile(file, bytes, {flag: 'wx'});
        }
        versions.push({version: manifest.version, sourceSha: manifest.sourceSha, files: manifest.files});
    }
    await writeFile(join(output, 'versions.json'), JSON.stringify(versions, null, 2) + '\n', {flag: 'wx'});
    await writeFile(join(output, 'index.html'), '<!doctype html><title>Android Common Maven mirror</title><h1>Android Common Maven mirror</h1><p>Use the <code>maven2/</code> repository path and pin an exact version.</p><p><a href="versions.json">Verified versions</a></p>', {flag: 'wx'});
    console.log(`Prepared ${versions.length} Maven release(s); ${size} artifact bytes.`);
}

export async function verifySite(site) {
    const versions = JSON.parse(await readFile('site/versions.json'));
    for (const manifest of versions) {
        for (const {name, key} of validateManifest({schema: 1, ...manifest}, manifest.version)) {
            const url = new URL(`maven2/${key}`, site.endsWith('/') ? site : `${site}/`);
            let complete = false;
            for (let i = 0; i < 10; i++) {
                const response = await fetch(url, {redirect: 'error', signal: AbortSignal.timeout(15000)});
                if (response.ok && hash(Buffer.from(await response.arrayBuffer())) === manifest.files[name]) { complete = true; break; }
                if (i < 9) await new Promise(resolve => setTimeout(resolve, 3000));
            }
            if (!complete) throw new Error(`Public Pages readback did not match ${name}.`);
        }
        console.log(`Verified anonymous Pages readback for Android Common ${manifest.version}`);
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const [mode, ...args] = process.argv.slice(2);
        if (mode === 'publish') await publishToRelease(...args);
        else if (mode === 'stage') await stageSite(...args);
        else if (mode === 'verify') await verifySite(...args);
        else throw new Error('Expected publish, stage, or verify.');
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
