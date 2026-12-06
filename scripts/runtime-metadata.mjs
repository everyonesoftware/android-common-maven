const groupId = 'net.everyonesoftware.android';
const consumer = 'updates-ui';
const transfer = 'apk-transfer';

// Read the generated Maven POM shape without adding a runtime/installation dependency
// to the standalone publisher. Reject unsupported XML rather than interpreting it as legacy.
function pomProject(bytes, invalid) {
    const xml = bytes.toString('utf8').replace(/^\uFEFF/, '').replace(/^<\?xml\s[^?]*\?>/, '');
    const tokens = /<!--[\s\S]*?-->|<(\/?)([A-Za-z][\w.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|[^<]+/gy;
    const root = {children: [], text: ''};
    const stack = [root];
    let offset = 0;
    while (offset < xml.length) {
        const token = tokens.exec(xml);
        if (!token) throw invalid();
        offset = tokens.lastIndex;
        const [text, close, name, attributes, empty] = token;
        if (text.startsWith('<!--')) continue;
        const parent = stack.at(-1);
        if (!name) parent.text += text;
        else if (close) {
            if (parent.name !== name || attributes || empty) throw invalid();
            stack.pop();
        } else {
            if (attributes && parent !== root) throw invalid();
            const node = {name, children: [], text: ''};
            parent.children.push(node);
            if (!empty) stack.push(node);
        }
    }
    const [project] = root.children;
    if (stack.length !== 1 || root.text.trim() || root.children.length !== 1 || project.name !== 'project') throw invalid();
    return project;
}

function readPom(bytes, module, version) {
    const invalid = () => new Error(`Invalid ${module} POM for ${version}.`);
    const project = pomProject(bytes, invalid);
    function child(node, name) {
        const children = node.children.filter(element => element.name === name);
        if (children.length > 1) throw invalid();
        return children[0];
    }
    function field(node, name) {
        const element = child(node, name);
        if (!element) return undefined;
        // Coordinate fields emitted by Gradle use literal values, not POM properties or XML entities.
        if (element.children.length || /[&$]/.test(element.text)) throw invalid();
        return element.text.trim();
    }
    if (field(project, 'groupId') !== groupId || field(project, 'artifactId') !== module ||
        field(project, 'version') !== version || child(project, 'parent') || child(project, 'profiles')) throw invalid();
    return (child(project, 'dependencies')?.children ?? []).filter(node => {
        if (node.name !== 'dependency') throw invalid();
        return field(node, 'artifactId') === transfer;
    }).map(node => ({group: field(node, 'groupId'), version: field(node, 'version'),
        runtime: ['compile', 'runtime'].includes(field(node, 'scope') ?? 'compile') &&
            [undefined, 'false'].includes(field(node, 'optional')) &&
            field(node, 'classifier') === undefined && [undefined, 'aar'].includes(field(node, 'type'))}));
}

function readModule(bytes, module, version) {
    const invalid = () => new Error(`Invalid ${module} Gradle module metadata for ${version}.`);
    let metadata;
    try { metadata = JSON.parse(bytes.toString('utf8')); } catch { throw invalid(); }
    const {component, variants} = metadata ?? {};
    if (component?.group !== groupId || component.module !== module || component.version !== version ||
        !Array.isArray(variants) || !variants.length) throw invalid();
    const parsed = variants.map(variant => {
        if (!variant || variant['available-at'] || (variant.dependencies !== undefined && !Array.isArray(variant.dependencies))) throw invalid();
        const dependencies = variant.dependencies ?? [];
        if (dependencies.some(dep => typeof dep?.module !== 'string')) throw invalid();
        const category = variant.attributes?.['org.gradle.category'];
        return {runtime: variant.attributes?.['org.gradle.usage'] === 'java-runtime' &&
                (category === undefined || category === 'library'),
            transfer: dependencies.filter(dep => dep.module === transfer)};
    });
    if (!parsed.some(variant => variant.runtime)) throw invalid();
    return parsed;
}

export function validateRuntimePayload(files, version) {
    const read = (module, suffix) => files.get(`${module}-${version}${suffix}`);
    const pom = readPom(read(consumer, '.pom'), consumer, version);
    const variants = readModule(read(consumer, '.module'), consumer, version);
    const hasTransfer = files.has(`${transfer}-${version}.pom`);
    const declared = pom.length > 0 || variants.some(variant => variant.transfer.length);
    if (!declared && !hasTransfer) return;

    if (pom.length !== 1 || !pom[0].runtime || pom[0].group !== groupId || pom[0].version !== version ||
        variants.some(variant => (variant.runtime && variant.transfer.length !== 1) || variant.transfer.length > 1 ||
            variant.transfer.some(dep => dep.group !== groupId || dep.version?.requires !== version ||
                Object.keys(dep.version).length !== 1 || dep.thirdPartyCompatibility || dep.requestedCapabilities))) {
        throw new Error(`Inconsistent ${consumer} POM/Gradle runtime dependency: expected ${groupId}:${transfer}:${version}.`);
    }
    if (!hasTransfer) throw new Error(`Missing Maven coordinate ${groupId}:${transfer}:${version}, required by ${consumer}.`);
    readPom(read(transfer, '.pom'), transfer, version);
    readModule(read(transfer, '.module'), transfer, version);
}
